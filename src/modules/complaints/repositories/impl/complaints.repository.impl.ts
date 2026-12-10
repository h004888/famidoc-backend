import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../../core/database/prisma.service';
import { serializable } from '../../../../core/database/prisma-transaction';
import {
  notifyContractParties,
  writeBusinessAudit,
} from '../../../../core/business/business-helpers';
import {
  COMPLAINT_B2B_CONTRACT_INCLUDE,
  COMPLAINT_CONTRACT_INCLUDE,
  COMPLAINT_INCLUDE,
  COMPLAINT_LIST_SELECT,
  type IComplaintsRepository,
  type ComplaintsSession,
  type ComplaintB2bContract,
  type ComplaintContract,
} from '../interfaces/complaints.repository.interface';
@Injectable()
export class ComplaintsRepositoryImpl implements IComplaintsRepository {
  constructor(private readonly prisma: PrismaService) {}
  transaction<T>(work: (session: ComplaintsSession) => Promise<T>) {
    return serializable(this.prisma, (tx) =>
      work(new PrismaComplaintsSession(tx)),
    );
  }
}
function buildComplaintNotificationCopy(
  action: string,
  contract: ComplaintContract,
): { title: string; content: string } {
  const familyName =
    contract.familyUnit?.representativeUser?.fullName?.trim() ||
    contract.careGroupName?.trim() ||
    'Hộ gia đình';
  const doctorName = contract.doctor?.doctorName?.trim() || 'Bác sĩ phụ trách';
  const facilityName =
    contract.facility?.facilityName?.trim() || 'Cơ sở y tế phụ trách';
  const parties = `Gia đình: ${familyName} • Bác sĩ: ${doctorName} (${facilityName}) • HĐ #${contract.contractNumber}.`;

  switch (action) {
    case 'SUBMIT_INCIDENT_COMPLAINT':
      return {
        title: 'Có khiếu nại / phản ánh dịch vụ mới',
        content: `Hồ sơ mới chờ Admin xác nhận khiếu nại. ${parties}`,
      };
    case 'COMPLAINT_DOCTOR_RESPONSE':
      return {
        title: 'Bác sĩ đã gửi giải trình khiếu nại',
        content: `Bác sĩ ${doctorName} đã bổ sung giải trình đối chất. ${parties}`,
      };
    case 'COMPLAINT_FAMILY_RESPONSE':
      return {
        title: 'Hộ gia đình đã gửi giải trình phản ánh',
        content: `Đại diện ${familyName} đã gửi giải trình đối chất. ${parties}`,
      };
    case 'COMPLAINT_FACILITY_RESPONSE':
      return {
        title: 'Cơ sở y tế đã hoàn tất xác minh khiếu nại',
        content: `${facilityName} đã gửi biên bản xác minh, sẵn sàng để Admin giải quyết. ${parties}`,
      };
    case 'INVESTIGATE_COMPLAINT':
      return {
        title: 'Admin đã xác nhận khiếu nại',
        content: `Hồ sơ đã được Admin xác nhận và chuyển sang bước xác minh / giải quyết. ${parties}`,
      };
    case 'RESOLVE_COMPLAINT':
      return {
        title: 'Admin đã gửi kết quả giải quyết khiếu nại',
        content: `Đã có kết quả giải quyết khiếu nại, chờ xác nhận đóng hồ sơ. ${parties}`,
      };
    case 'FAMILY_CONFIRM_CLOSE_COMPLAINT':
      return {
        title: 'Gia đình đã xác nhận đồng ý & đóng hồ sơ khiếu nại',
        content: `Đại diện ${familyName} đã xác nhận hoàn tất kết quả giải quyết. ${parties}`,
      };
    case 'DOCTOR_CONFIRM_CLOSE_COMPLAINT':
      return {
        title: 'Bác sĩ đã xác nhận đồng ý & đóng hồ sơ phản ánh',
        content: `Bác sĩ ${doctorName} đã xác nhận hoàn tất kết quả giải quyết. ${parties}`,
      };
    case 'CLOSE_COMPLAINT':
      return {
        title: 'Hồ sơ khiếu nại đã được đóng',
        content: `Hồ sơ khiếu nại đã hoàn tất và chuyển sang lưu trữ kiểm toán. ${parties}`,
      };
    default:
      return {
        title: 'Cập nhật phản ánh dịch vụ',
        content: `Phản ánh dịch vụ có cập nhật mới. ${parties}`,
      };
  }
}

function buildB2bComplaintNotificationCopy(
  action: string,
  b2bContract: ComplaintB2bContract,
): { title: string; content: string } {
  const facilityName =
    b2bContract.facility?.facilityName?.trim() || 'Cơ sở y tế';
  const suffix = `Cơ sở y tế: ${facilityName} • HĐ 2 bên #${b2bContract.contractCode}.`;

  switch (action) {
    case 'SUBMIT_B2B_COMPLAINT':
      return {
        title: 'CSYT gửi khiếu nại / đề nghị thương lượng HĐ 2 bên',
        content: `${facilityName} vừa gửi khiếu nại cần Admin xác nhận và trao đổi thống nhất. ${suffix}`,
      };
    case 'B2B_COMPLAINT_MESSAGE':
      return {
        title: 'Có phản hồi trao đổi mới về khiếu nại HĐ 2 bên',
        content: `Có tin nhắn trao đổi mới trong hồ sơ thương lượng hợp đồng 2 bên. ${suffix}`,
      };
    case 'INVESTIGATE_COMPLAINT':
      return {
        title: 'Admin đã xác nhận khiếu nại HĐ 2 bên',
        content: `Hồ sơ đã được Admin xác nhận và mở trao đổi 2 chiều. ${suffix}`,
      };
    case 'RESOLVE_COMPLAINT':
      return {
        title: 'Admin đã gửi kết quả giải quyết & thống nhất HĐ 2 bên',
        content: `Admin đã gửi kết quả giải quyết chính thức, chờ CSYT xác nhận đóng hồ sơ. ${suffix}`,
      };
    case 'FACILITY_CONFIRM_CLOSE_COMPLAINT':
      return {
        title: 'CSYT đã xác nhận đồng ý & đóng hồ sơ khiếu nại HĐ 2 bên',
        content: `${facilityName} đã xác nhận thống nhất và đóng hồ sơ khiếu nại. ${suffix}`,
      };
    case 'CLOSE_COMPLAINT':
      return {
        title: 'Hồ sơ khiếu nại HĐ 2 bên đã được đóng',
        content: `Hồ sơ khiếu nại giữa CSYT và nền tảng đã hoàn tất lưu trữ. ${suffix}`,
      };
    default:
      return {
        title: 'Cập nhật khiếu nại hợp đồng 2 bên',
        content: `Hồ sơ khiếu nại hợp đồng 2 bên có cập nhật mới. ${suffix}`,
      };
  }
}

export class PrismaComplaintsSession implements ComplaintsSession {
  constructor(private readonly tx: Prisma.TransactionClient) {}
  findContract(id: string) {
    return this.tx.medicalContract.findUnique({
      where: { id },
      include: COMPLAINT_CONTRACT_INCLUDE,
    });
  }
  findB2bContract(id: string) {
    return this.tx.b2bStaffingContract.findUnique({
      where: { id },
      include: COMPLAINT_B2B_CONTRACT_INCLUDE,
    });
  }
  createComplaintMessage(data: Prisma.ComplaintMessageUncheckedCreateInput) {
    return this.tx.complaintMessage.create({
      data,
      include: {
        senderUser: { select: { id: true, fullName: true, role: true } },
      },
    });
  }
  async encounterBelongsToContract(encounterId: string, contractId: string) {
    return !!(await this.tx.encounter.findFirst({
      where: { id: encounterId, contractId },
      select: { id: true },
    }));
  }
  findEncounterForNoShowCheck(encounterId: string) {
    return this.tx.encounter.findUnique({
      where: { id: encounterId },
      select: {
        id: true,
        encounterType: true,
        encounterStatus: true,
        scheduledDate: true,
        scheduledTime: true,
        slotWindow: true,
        familyConfirmedArrivalAt: true,
      },
    });
  }
  async markEncounterDisputed(encounterId: string) {
    // Chỉ đưa vào DISPUTED khi ca đang ở trạng thái hợp lệ, tránh ghi đè ca đã hủy/hoàn tất/vắng mặt gây hoàn lượt sai.
    await this.tx.encounter.updateMany({
      where: {
        id: encounterId,
        encounterStatus: { in: ['CONFIRMED', 'IN_PROGRESS'] },
      },
      data: { encounterStatus: 'DISPUTED' },
    });
  }
  findDisputedEncounter(encounterId: string) {
    return this.tx.encounter.findUnique({
      where: { id: encounterId },
      select: {
        id: true,
        contractId: true,
        encounterType: true,
        encounterStatus: true,
        doctorCompletedAt: true,
      },
    });
  }
  async settleDisputedEncounter(
    encounterId: string,
    status: 'NO_SHOW' | 'COMPLETED' | 'PENDING_RECORD',
    refund: { contractId: string; encounterType: string } | null,
  ) {
    const updated = await this.tx.encounter.updateMany({
      where: { id: encounterId, encounterStatus: 'DISPUTED' },
      data: { encounterStatus: status },
    });
    if (updated.count === 0) return false;
    if (!refund) return true;
    // Hoàn đúng lượt đã trừ khi xác nhận ca, theo cùng quy tắc với luồng hủy/không đến của video.
    if (refund.encounterType === 'HOME_VISIT') {
      await this.tx.medicalContract.update({
        where: { id: refund.contractId },
        data: { remainingHomeVisits: { increment: 1 } },
      });
    } else if (refund.encounterType === 'TELEHEALTH') {
      const contract = await this.tx.medicalContract.findUnique({
        where: { id: refund.contractId },
        select: { servicePackage: { select: { videoQuotaPolicy: true } } },
      });
      if ((contract?.servicePackage?.videoQuotaPolicy ?? 'FIXED') === 'FIXED')
        await this.tx.medicalContract.update({
          where: { id: refund.contractId },
          data: { remainingTelehealth: { increment: 1 } },
        });
    }
    return true;
  }
  async findComplaintCodesByPrefix(prefix: string) {
    const rows = await this.tx.complaint.findMany({
      where: { complaintCode: { startsWith: prefix } },
      select: { complaintCode: true },
    });
    return rows.map((row) => row.complaintCode);
  }
  createComplaint(data: Prisma.ComplaintUncheckedCreateInput) {
    return this.tx.complaint.create({ data });
  }
  findComplaint(id: string) {
    return this.tx.complaint.findUnique({
      where: { id },
      include: COMPLAINT_INCLUDE,
    });
  }
  async listComplaints(
    where: Prisma.ComplaintWhereInput,
    skip: number,
    take: number,
  ) {
    const [total, items] = await Promise.all([
      this.tx.complaint.count({ where }),
      this.tx.complaint.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        select: COMPLAINT_LIST_SELECT,
      }),
    ]);
    return { items, total };
  }
  updateComplaint(id: string, data: Prisma.ComplaintUncheckedUpdateInput) {
    return this.tx.complaint.update({ where: { id }, data });
  }
  async recordComplaintEvent(
    actorId: string,
    complaintId: string,
    action: string,
    contract: ComplaintContract,
  ) {
    await writeBusinessAudit(
      this.tx,
      actorId,
      action,
      'complaints',
      complaintId,
    );
    const copy = buildComplaintNotificationCopy(action, contract);
    await notifyContractParties(
      this.tx,
      contract,
      copy.title,
      copy.content,
      'COMPLAINT',
      {
        excludeUserIds: [actorId],
        referenceId: complaintId,
      },
    );
    const admins = await this.tx.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE', id: { not: actorId } },
      select: { id: true },
    });
    if (admins.length > 0) {
      await this.tx.notification.createMany({
        data: admins.map((a) => ({
          userId: a.id,
          title: copy.title,
          content: copy.content,
          type: 'COMPLAINT',
          referenceId: complaintId,
        })),
      });
    }
  }
  async recordB2bComplaintEvent(
    actorId: string,
    complaintId: string,
    action: string,
    b2bContract: ComplaintB2bContract,
  ) {
    await writeBusinessAudit(
      this.tx,
      actorId,
      action,
      'complaints',
      complaintId,
    );
    const copy = buildB2bComplaintNotificationCopy(action, b2bContract);
    const recipientIds = new Set<string>();
    const facilityUserId = b2bContract.facility?.userId;
    if (facilityUserId && facilityUserId !== actorId) {
      recipientIds.add(facilityUserId);
    }
    const admins = await this.tx.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE', id: { not: actorId } },
      select: { id: true },
    });
    for (const admin of admins) {
      recipientIds.add(admin.id);
    }
    if (recipientIds.size > 0) {
      await this.tx.notification.createMany({
        data: [...recipientIds].map((userId) => ({
          userId,
          title: copy.title,
          content: copy.content,
          type: 'COMPLAINT',
          referenceId: complaintId,
        })),
      });
    }
  }
}
