import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../../core/database/prisma.service';
import { serializable } from '../../../../core/database/prisma-transaction';
import {
  notifyContractParties,
  writeBusinessAudit,
} from '../../../../core/business/business-helpers';
import {
  COMPLAINT_CONTRACT_INCLUDE,
  COMPLAINT_INCLUDE,
  COMPLAINT_LIST_SELECT,
  type IComplaintsRepository,
  type ComplaintsSession,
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
class PrismaComplaintsSession implements ComplaintsSession {
  constructor(private readonly tx: Prisma.TransactionClient) {}
  findContract(id: string) {
    return this.tx.medicalContract.findUnique({
      where: { id },
      include: COMPLAINT_CONTRACT_INCLUDE,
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
    await this.tx.encounter.update({
      where: { id: encounterId },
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
    await notifyContractParties(
      this.tx,
      contract,
      'Cập nhật phản ánh dịch vụ',
      'Phản ánh dịch vụ có cập nhật mới. Mở chi tiết để xem phần được phân quyền.',
      'COMPLAINT',
    );
    const admins = await this.tx.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE' },
      select: { id: true },
    });
    await this.tx.notification.createMany({
      data: admins.map((a) => ({
        userId: a.id,
        title: 'Cập nhật phản ánh dịch vụ',
        content: 'Có phản ánh dịch vụ cần theo dõi.',
        type: 'COMPLAINT',
        referenceId: complaintId,
      })),
    });
  }
}
