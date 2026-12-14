import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../../core/database/prisma.service';
import { serializable } from '../../../../core/database/prisma-transaction';
import {
  notifyContractParties,
  writeBusinessAudit,
} from '../../../../core/business/business-helpers';
import {
  isDayOffDate,
  mapTimeToSlotWindow,
  slotWindowToScheduledTime,
  type SlotWindow,
} from '../../../encounters/utils/two-slot-schedule.util';
import {
  computeMakeupGraceUntil,
  effectiveContractEnd,
} from '../../../contracts/pricing/contract-makeup-grace';
import { serializeEncounterScheduleMeta } from '../../../encounters/utils/encounter-schedule-meta.util';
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
        telehealthSession: {
          select: { doctorJoinedAt: true },
        },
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
    return this.applyQuotaRefundIfNeeded(refund);
  }
  async settlePlatformErrorEncounter(
    encounterId: string,
    refund: { contractId: string; encounterType: string } | null,
  ) {
    const updated = await this.tx.encounter.updateMany({
      where: {
        id: encounterId,
        encounterStatus: { in: ['CONFIRMED', 'IN_PROGRESS', 'DISPUTED'] },
      },
      data: { encounterStatus: 'NO_SHOW' },
    });
    if (updated.count === 0) return false;
    return this.applyQuotaRefundIfNeeded(refund);
  }
  private async applyQuotaRefundIfNeeded(
    refund: { contractId: string; encounterType: string } | null,
  ) {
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
  async grantMakeupGrace(
    contractId: string,
    days: number,
    options?: { complaintId?: string; complaintCode?: string },
  ) {
    const contract = await this.tx.medicalContract.findUnique({
      where: { id: contractId },
      select: {
        id: true,
        contractNumber: true,
        contractStatus: true,
        careGroupName: true,
        endDate: true,
        makeupGraceUntil: true,
        familyUnit: { select: { representativeUserId: true } },
        doctor: { select: { userId: true, doctorName: true } },
        facility: { select: { userId: true, facilityName: true } },
      },
    });
    if (!contract) return null;
    if (
      contract.contractStatus !== 'ACTIVE' &&
      contract.contractStatus !== 'EXPIRED'
    ) {
      return null;
    }
    const until = computeMakeupGraceUntil(
      contract.endDate,
      days,
      contract.makeupGraceUntil,
    );
    let reactivate = false;
    if (contract.contractStatus === 'EXPIRED') {
      // Hợp đồng đã hết hạn chỉ được mở lại để khám bù khi chưa có kỳ gia hạn thay thế và hạn đặc cách còn hiệu lực.
      const successor = await this.tx.medicalContract.findFirst({
        where: {
          upgradedFromId: contractId,
          contractStatus: { in: ['PENDING_ACTIVATION', 'ACTIVE'] },
        },
        select: { id: true },
      });
      if (successor || until.getTime() < Date.now()) return null;
      reactivate = true;
    }
    await this.tx.medicalContract.update({
      where: { id: contractId },
      data: {
        makeupGraceUntil: until,
        ...(reactivate ? { contractStatus: 'ACTIVE' } : {}),
      },
    });
    const code = contract.contractNumber?.trim() || contract.id.slice(0, 8);
    const refText = options?.complaintCode ? ` (${options.complaintCode})` : '';
    const refId = options?.complaintId ?? contract.id;
    // endDate là ngày kết thúc (không tính); hạn đặc cách cũng theo cùng quy ước.
    const lastDay = new Date(until.getTime() - 86400000);
    const content = `Hợp đồng #${code}${refText}: nền tảng cho phép xếp/đổi lịch khám bù đến hết ngày ${formatUtcDateVi(lastDay)}. Ngày kết thúc hợp đồng không thay đổi; chỉ buổi khám bù được thực hiện trong thời gian này.`;
    const repId = contract.familyUnit?.representativeUserId;
    const doctorUserId = contract.doctor?.userId;
    const notifications: Prisma.NotificationUncheckedCreateInput[] = [];
    if (repId) {
      notifications.push({
        userId: repId,
        title: 'Được gia hạn thời gian khám bù',
        content,
        type: 'COMPLAINT',
        referenceId: refId,
      });
    }
    if (doctorUserId && doctorUserId !== repId) {
      notifications.push({
        userId: doctorUserId,
        title: 'Được gia hạn thời gian khám bù',
        content: `${content} Gia đình: ${contract.careGroupName?.trim() || 'Hộ gia đình'}.`,
        type: 'COMPLAINT',
        referenceId: refId,
      });
    }
    const facilityUserId = contract.facility?.userId;
    if (
      facilityUserId &&
      facilityUserId !== repId &&
      facilityUserId !== doctorUserId
    ) {
      notifications.push({
        userId: facilityUserId,
        title: 'Được gia hạn thời gian khám bù',
        content: `${content} Gia đình: ${contract.careGroupName?.trim() || 'Hộ gia đình'}${contract.doctor?.doctorName ? `, bác sĩ phụ trách: ${contract.doctor.doctorName}` : ''}. Vui lòng phối hợp để bác sĩ và gia đình thống nhất lịch khám bù.`,
        type: 'COMPLAINT',
        referenceId: refId,
      });
    }
    if (notifications.length > 0) {
      await this.tx.notification.createMany({ data: notifications });
    }
    return until;
  }
  async scheduleMakeupEncounter(
    missedEncounterId: string,
    options?: { complaintId?: string; complaintCode?: string },
  ) {
    // Giải phóng slot cũ của ca NO_SHOW để tránh chặn lịch bác sĩ/hợp đồng.
    await this.tx.doctorSlotBooking.deleteMany({
      where: { encounterId: missedEncounterId },
    });

    const missed = await this.tx.encounter.findUnique({
      where: { id: missedEncounterId },
      select: {
        id: true,
        contractId: true,
        doctorId: true,
        encounterType: true,
        category: true,
        visitScope: true,
        participants: { select: { patientId: true } },
        contract: {
          select: {
            id: true,
            contractNumber: true,
            contractStatus: true,
            careGroupName: true,
            startDate: true,
            endDate: true,
            makeupGraceUntil: true,
            servicePackage: { select: { videoQuotaPolicy: true } },
            familyUnit: { select: { representativeUserId: true } },
            doctor: { select: { userId: true, doctorName: true } },
            facility: { select: { userId: true, facilityName: true } },
            members: {
              select: { patientId: true },
            },
          },
        },
      },
    });
    if (!missed || !missed.contract || !missed.doctorId) return null;

    if (typeof (this.tx as { $executeRaw?: unknown }).$executeRaw === 'function') {
      await this.tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${missed.doctorId}))`;
    }

    const contract = missed.contract;
    const isTelehealth = missed.encounterType === 'TELEHEALTH';
    // Hợp đồng đã hết hạn nhưng còn hạn đặc cách khám bù vẫn được xếp lịch bù.
    const canScheduleMakeup = contract.contractStatus === 'ACTIVE';
    const picked = canScheduleMakeup
      ? await this.findEarliestFreeMakeupSlot(
          missed.doctorId,
          missed.contractId,
          contract.startDate,
          effectiveContractEnd(contract),
          isTelehealth,
        )
      : null;

    if (!picked) {
      await this.notifyMakeupFallback(contract, isTelehealth, options);
      return null;
    }

    await this.consumeMakeupQuota(
      missed.contractId,
      missed.encounterType,
      contract.servicePackage?.videoQuotaPolicy,
    );

    const participantIds = resolveMakeupParticipantIds(
      missed.participants,
      contract.members,
    );
    const scheduledTime = isTelehealth
      ? telehealthDefaultTime(picked.slotWindow)
      : slotWindowToScheduledTime(picked.slotWindow);
    const complaintNote = options?.complaintCode
      ? `Lịch khám bù tự động sau giải quyết khiếu nại ${options.complaintCode}.`
      : 'Lịch khám bù tự động sau khi Admin phê duyệt bù lượt khám.';

    const makeup = await this.tx.encounter.create({
      data: {
        contractId: missed.contractId,
        doctorId: missed.doctorId,
        encounterType: missed.encounterType,
        category: missed.category,
        visitScope: missed.visitScope,
        scheduledDate: picked.slotDate,
        scheduledTime,
        slotWindow: picked.slotWindow,
        encounterStatus: 'CONFIRMED',
        confirmedAt: new Date(),
        cancelReason: serializeEncounterScheduleMeta(
          { stage: 'AUTO_CONFIRMED', slotWindow: picked.slotWindow },
          complaintNote,
        ),
        ...(participantIds.length > 0
          ? {
              participants: {
                create: participantIds.map((patientId) => ({
                  patientId,
                  attendanceStatus: 'PLANNED',
                })),
              },
            }
          : {}),
      },
      select: { id: true },
    });

    await this.tx.doctorSlotBooking.create({
      data: {
        doctorId: missed.doctorId,
        slotDate: picked.slotDate,
        slotWindow: picked.slotWindow,
        contractId: missed.contractId,
        encounterId: makeup.id,
        visitType: isTelehealth ? 'VIDEO' : 'HOME_VISIT',
        status: 'BOOKED',
      },
    });

    await this.notifyMakeupScheduled(
      contract,
      makeup.id,
      picked.slotDate,
      picked.slotWindow,
      isTelehealth,
      options,
    );

    return {
      makeupEncounterId: makeup.id,
      scheduledDate: picked.slotDate,
      slotWindow: picked.slotWindow,
    };
  }
  private async findEarliestFreeMakeupSlot(
    doctorId: string,
    contractId: string,
    contractStartDate: Date | null,
    contractEndDate: Date | null,
    isTelehealth: boolean,
    now = new Date(),
  ): Promise<{ slotDate: Date; slotWindow: SlotWindow } | null> {
    const startUtc = resolveMakeupSearchStartDate(contractStartDate, now);
    const endExclusive = resolveMakeupSearchEndExclusive(
      startUtc,
      contractEndDate,
    );
    if (startUtc >= endExclusive) return null;

    const [bookings, encounters] = await Promise.all([
      this.tx.doctorSlotBooking.findMany({
        where: {
          slotDate: { gte: startUtc, lt: endExclusive },
          OR: [{ doctorId }, { contractId }],
        },
        select: {
          doctorId: true,
          contractId: true,
          slotDate: true,
          slotWindow: true,
        },
      }),
      this.tx.encounter.findMany({
        where: {
          scheduledDate: { gte: startUtc, lt: endExclusive },
          encounterStatus: { notIn: ['CANCELLED', 'NO_SHOW'] },
          OR: [{ doctorId }, { contractId }],
        },
        select: {
          doctorId: true,
          contractId: true,
          scheduledDate: true,
          scheduledTime: true,
          slotWindow: true,
        },
      }),
    ]);

    const contractBusyDays = new Set<string>();
    const doctorBusySlots = new Set<string>();

    for (const row of bookings) {
      const iso = toUtcIsoDate(row.slotDate);
      if (row.contractId === contractId) contractBusyDays.add(iso);
      if (row.doctorId === doctorId && row.slotWindow) {
        doctorBusySlots.add(`${iso}:${row.slotWindow}`);
      }
    }
    for (const enc of encounters) {
      const iso = toUtcIsoDate(enc.scheduledDate);
      if (enc.contractId === contractId) contractBusyDays.add(iso);
      if (enc.doctorId === doctorId) {
        const win =
          enc.slotWindow === 'MORNING' ||
          enc.slotWindow === 'AFTERNOON' ||
          enc.slotWindow === 'EVENING'
            ? enc.slotWindow
            : mapTimeToSlotWindow(enc.scheduledTime);
        doctorBusySlots.add(`${iso}:${win}`);
      }
    }

    for (
      let cursor = new Date(startUtc);
      cursor < endExclusive;
      cursor = new Date(cursor.getTime() + 86400000)
    ) {
      if (isDayOffDate(cursor).isDayOff) continue;
      const iso = toUtcIsoDate(cursor);
      if (contractBusyDays.has(iso)) continue;
      const windows: readonly SlotWindow[] = isTelehealth
        ? ['MORNING', 'AFTERNOON', 'EVENING']
        : ['MORNING', 'AFTERNOON'];
      for (const slotWindow of windows) {
        if (!doctorBusySlots.has(`${iso}:${slotWindow}`)) {
          return { slotDate: cursor, slotWindow };
        }
      }
    }
    return null;
  }
  private async consumeMakeupQuota(
    contractId: string,
    encounterType: string,
    videoQuotaPolicy?: string | null,
  ) {
    if (encounterType === 'HOME_VISIT') {
      await this.tx.medicalContract.update({
        where: { id: contractId },
        data: { remainingHomeVisits: { decrement: 1 } },
      });
    } else if (
      encounterType === 'TELEHEALTH' &&
      (videoQuotaPolicy ?? 'FIXED') === 'FIXED'
    ) {
      await this.tx.medicalContract.update({
        where: { id: contractId },
        data: { remainingTelehealth: { decrement: 1 } },
      });
    }
  }
  private async notifyMakeupScheduled(
    contract: MakeupContractNotifyTarget,
    makeupEncounterId: string,
    slotDate: Date,
    slotWindow: SlotWindow,
    isTelehealth: boolean,
    options?: { complaintCode?: string },
  ) {
    const code = contract.contractNumber?.trim() || contract.id.slice(0, 8);
    const familyName = contract.careGroupName?.trim() || 'Gia đình';
    const doctorName = contract.doctor?.doctorName?.trim() || 'Bác sĩ phụ trách';
    const typeLabel = isTelehealth ? 'khám trực tuyến (Video)' : 'khám tại nhà';
    const slotLabel = isTelehealth
      ? slotWindow === 'MORNING'
        ? 'khung Sáng (09:00)'
        : slotWindow === 'EVENING'
          ? 'khung Tối (19:00)'
          : 'khung Chiều (14:00)'
      : slotWindow === 'MORNING'
        ? 'khung Sáng (08:00 - 11:30)'
        : slotWindow === 'EVENING'
          ? 'khung Tối (19:00 - 22:00)'
          : 'khung Chiều (13:30 - 17:30)';
    const dateLabel = formatUtcDateVi(slotDate);
    const refText = options?.complaintCode ? ` (${options.complaintCode})` : '';

    const notifications: Prisma.NotificationUncheckedCreateInput[] = [];
    const repId = contract.familyUnit?.representativeUserId;
    const doctorUserId = contract.doctor?.userId;

    if (repId) {
      notifications.push({
        userId: repId,
        title: 'Đã xếp lịch khám bù tự động',
        content: `Hợp đồng #${code}${refText}: Hệ thống đã tự động xếp lịch ${typeLabel} bù với ${doctorName} vào ${slotLabel} ngày ${dateLabel}.`,
        type: 'ENCOUNTER_CONFIRMED',
        referenceId: makeupEncounterId,
      });
    }
    if (doctorUserId && doctorUserId !== repId) {
      notifications.push({
        userId: doctorUserId,
        title: 'Lịch khám bù đã được tự động xếp',
        content: `Hợp đồng #${code} (${familyName})${refText}: Admin đã giải quyết khiếu nại và hệ thống đã xếp lịch ${typeLabel} bù vào ${slotLabel} ngày ${dateLabel}.`,
        type: 'ENCOUNTER_CONFIRMED',
        referenceId: makeupEncounterId,
      });
    }
    const facilityUserId = contract.facility?.userId;
    if (
      facilityUserId &&
      facilityUserId !== repId &&
      facilityUserId !== doctorUserId
    ) {
      notifications.push({
        userId: facilityUserId,
        title: 'Lịch khám bù đã được tự động xếp',
        content: `Hợp đồng #${code} (${familyName})${refText}: Hệ thống đã xếp lịch ${typeLabel} bù với ${doctorName} vào ${slotLabel} ngày ${dateLabel}.`,
        type: 'ENCOUNTER_CONFIRMED',
        referenceId: makeupEncounterId,
      });
    }
    if (notifications.length > 0) {
      await this.tx.notification.createMany({ data: notifications });
    }
  }
  private async notifyMakeupFallback(
    contract: MakeupContractNotifyTarget,
    isTelehealth: boolean,
    options?: { complaintId?: string; complaintCode?: string },
  ) {
    const code = contract.contractNumber?.trim() || contract.id.slice(0, 8);
    const familyName = contract.careGroupName?.trim() || 'Gia đình';
    const typeLabel = isTelehealth ? 'khám trực tuyến (Video)' : 'khám tại nhà';
    const refText = options?.complaintCode ? ` (${options.complaintCode})` : '';
    const refId = options?.complaintId ?? contract.id;

    const notifications: Prisma.NotificationUncheckedCreateInput[] = [];
    const repId = contract.familyUnit?.representativeUserId;
    const doctorUserId = contract.doctor?.userId;

    if (repId) {
      notifications.push({
        userId: repId,
        title: 'Đã hoàn +1 lượt khám (chưa xếp được lịch bù tự động)',
        content: `Hợp đồng #${code}${refText}: Hiện không còn khung giờ trống phù hợp trong thời hạn hợp đồng, hệ thống đã hoàn +1 lượt ${typeLabel} để gia đình hoặc bác sĩ đặt lại lịch mới.`,
        type: 'COMPLAINT',
        referenceId: refId,
      });
    }
    if (doctorUserId && doctorUserId !== repId) {
      notifications.push({
        userId: doctorUserId,
        title: 'Chưa xếp được lịch khám bù tự động — đã hoàn lượt',
        content: `Hợp đồng #${code} (${familyName})${refText}: Chưa có khung giờ trống phù hợp để hệ thống xếp lịch ${typeLabel} bù tự động. Lượt khám đã được hoàn lại vào hợp đồng.`,
        type: 'COMPLAINT',
        referenceId: refId,
      });
    }
    const facilityUserId = contract.facility?.userId;
    if (
      facilityUserId &&
      facilityUserId !== repId &&
      facilityUserId !== doctorUserId
    ) {
      notifications.push({
        userId: facilityUserId,
        title: 'Chưa xếp được lịch khám bù tự động — đã hoàn lượt',
        content: `Hợp đồng #${code} (${familyName})${refText}: Chưa có khung giờ trống để hệ thống xếp lịch ${typeLabel} bù tự động. Lượt khám đã được hoàn lại vào hợp đồng; vui lòng phối hợp bác sĩ và gia đình chọn lịch mới.`,
        type: 'COMPLAINT',
        referenceId: refId,
      });
    }
    if (notifications.length > 0) {
      await this.tx.notification.createMany({ data: notifications });
    }
  }
  async findComplaintCodesByPrefix(prefix: string) {
    const rows = await this.tx.complaint.findMany({
      where: { complaintCode: { startsWith: prefix } },
      select: { complaintCode: true },
    });
    return rows.map((row) => row.complaintCode);
  }
  async findInvestigatedAt(complaintId: string) {
    const row = await this.tx.auditLog.findFirst({
      where: {
        resourceName: 'complaints',
        resourceId: complaintId,
        action: 'INVESTIGATE_COMPLAINT',
      },
      orderBy: { timestamp: 'asc' },
      select: { timestamp: true },
    });
    return row?.timestamp ?? null;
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
    options?: { excludeFacilityAndDoctor?: boolean },
  ) {
    await writeBusinessAudit(
      this.tx,
      actorId,
      action,
      'complaints',
      complaintId,
    );
    const copy = buildComplaintNotificationCopy(action, contract);
    const excludeUserIds: string[] = [actorId];
    if (options?.excludeFacilityAndDoctor) {
      if (contract.facility?.userId) {
        excludeUserIds.push(contract.facility.userId);
      }
      if (contract.doctor?.userId) {
        excludeUserIds.push(contract.doctor.userId);
      }
    }
    const content =
      options?.excludeFacilityAndDoctor && action === 'INVESTIGATE_COMPLAINT'
        ? `Phản ánh lỗi nền tảng đã được Admin tiếp nhận và đang xử lý trực tiếp (HĐ #${contract.contractNumber}).`
        : copy.content;
    await notifyContractParties(
      this.tx,
      contract,
      copy.title,
      content,
      'COMPLAINT',
      {
        excludeUserIds,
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
          content,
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
  async listActiveAdminEmails(): Promise<string[]> {
    const admins = await this.tx.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE' },
      select: { email: true },
    });
    return admins
      .map((a) => a.email?.trim() || '')
      .filter(Boolean);
  }
}

type MakeupContractNotifyTarget = {
  id: string;
  contractNumber: string | null;
  careGroupName: string | null;
  familyUnit: { representativeUserId: string } | null;
  doctor: { userId: string; doctorName: string } | null;
  facility?: { userId: string; facilityName: string | null } | null;
};

function resolveMakeupParticipantIds(
  missedParticipants: Array<{ patientId: string }>,
  activeMembers: Array<{ patientId: string }>,
): string[] {
  const fromMissed = missedParticipants.map((p) => p.patientId);
  const raw =
    fromMissed.length > 0
      ? fromMissed
      : activeMembers.map((m) => m.patientId);
  return Array.from(new Set(raw));
}

function telehealthDefaultTime(slotWindow: SlotWindow): Date {
  const hour =
    slotWindow === 'MORNING' ? 9 : slotWindow === 'EVENING' ? 19 : 14;
  return new Date(Date.UTC(1970, 0, 1, hour, 0, 0, 0));
}

function resolveMakeupSearchStartDate(
  contractStartDate: Date | null,
  now = new Date(),
): Date {
  const vnNow = new Date(now.getTime() + 7 * 3600000);
  const vnToday = Date.UTC(
    vnNow.getUTCFullYear(),
    vnNow.getUTCMonth(),
    vnNow.getUTCDate(),
  );
  const offsetDays = vnNow.getUTCHours() >= 20 ? 2 : 1;
  const earliest = new Date(vnToday + offsetDays * 86400000);
  if (!contractStartDate) return earliest;
  const contractStartUtc = new Date(
    Date.UTC(
      contractStartDate.getUTCFullYear(),
      contractStartDate.getUTCMonth(),
      contractStartDate.getUTCDate(),
    ),
  );
  return earliest >= contractStartUtc ? earliest : contractStartUtc;
}

function resolveMakeupSearchEndExclusive(
  startUtc: Date,
  contractEndDate: Date | null,
): Date {
  const horizonEnd = new Date(startUtc.getTime() + 30 * 86400000);
  if (!contractEndDate) return horizonEnd;
  const contractEndUtc = new Date(
    Date.UTC(
      contractEndDate.getUTCFullYear(),
      contractEndDate.getUTCMonth(),
      contractEndDate.getUTCDate(),
    ),
  );
  return contractEndUtc < horizonEnd ? contractEndUtc : horizonEnd;
}

function toUtcIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function formatUtcDateVi(date: Date): string {
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = date.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}
