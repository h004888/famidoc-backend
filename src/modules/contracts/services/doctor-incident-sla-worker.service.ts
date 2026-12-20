import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from '../../../core/database/prisma.service';
import {
  FACILITY_DEFAULT_SLA_HOURS,
  FAMILY_CHOICE_REMINDER_HOURS,
  SLA_TRACKED_STATUSES,
} from './doctor-continuity.service';

export const DOCTOR_INCIDENT_SLA_BREACHED = 'DOCTOR_INCIDENT_SLA_BREACHED';
export const DOCTOR_INCIDENT_FAMILY_CHOICE_REMINDER =
  'DOCTOR_INCIDENT_FAMILY_CHOICE_REMINDER';
export const DOCTOR_INCIDENT_CHOICE_TIMEOUT =
  'DOCTOR_INCIDENT_CHOICE_TIMEOUT';

/** Gửi đúng một thông báo quá hạn SLA cho mỗi hồ sơ sự cố bác sĩ. */
@Injectable()
export class DoctorIncidentSlaWorkerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: NodeJS.Timeout;
  private readonly logger = new Logger(DoctorIncidentSlaWorkerService.name);

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap() {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.DOCTOR_INCIDENT_SLA_WORKER_ENABLED === 'false'
    ) {
      return;
    }
    const run = () => {
      void this.runSweep().catch((err) =>
        this.logger.error(
          `Quét hồ sơ sự cố quá hạn SLA thất bại: ${(err as Error)?.message ?? err}`,
        ),
      );
    };
    run();
    this.timer = setInterval(run, 15 * 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async runSweep(now = new Date()) {
    const [reminded, timedOut, breached] = await Promise.all([
      this.processFamilyChoiceReminders(now),
      this.processFamilyChoiceTimeouts(now),
      this.notifySlaBreaches(now),
    ]);
    return { reminded, timedOut, breached };
  }

  /** Nhắc gia đình 1 lần khi còn <= 6 giờ trước hạn 24h chọn hướng xử lý. */
  async processFamilyChoiceReminders(now = new Date()): Promise<number> {
    const reminderCutoff = new Date(
      now.getTime() + FAMILY_CHOICE_REMINDER_HOURS * 3_600_000,
    );
    const candidates = await this.prisma.doctorContinuityIncident.findMany({
      where: {
        status: 'AWAITING_FAMILY_CHOICE',
        familyChoiceRemindedAt: null,
        familyChoiceDeadlineAt: { gt: now, lte: reminderCutoff },
      },
      select: { id: true },
    });
    let sent = 0;
    for (const { id } of candidates) {
      const didSend = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`remind:${id}`}))`;
        const incident = await tx.doctorContinuityIncident.findFirst({
          where: {
            id,
            status: 'AWAITING_FAMILY_CHOICE',
            familyChoiceRemindedAt: null,
            familyChoiceDeadlineAt: { gt: now, lte: reminderCutoff },
          },
          select: {
            incidentCode: true,
            familyChoiceDeadlineAt: true,
            contract: {
              select: {
                contractNumber: true,
                familyUnit: { select: { representativeUserId: true } },
              },
            },
          },
        });
        if (!incident) return false;
        await tx.doctorContinuityIncident.update({
          where: { id },
          data: { familyChoiceRemindedAt: now },
        });
        await tx.notification.createMany({
          data: [
            {
              userId: incident.contract.familyUnit.representativeUserId,
              title: 'Nhắc nhở: Vui lòng chọn hướng xử lý sự cố bác sĩ',
              content: `Hồ sơ ${incident.incidentCode} (hợp đồng ${incident.contract.contractNumber}) sắp hết hạn chọn sau ít giờ nữa. Nếu chưa chọn, hệ thống sẽ tự chuyển sang chờ Cơ sở y tế đề xuất bác sĩ thay thế.`,
              type: DOCTOR_INCIDENT_FAMILY_CHOICE_REMINDER,
              referenceId: id,
            },
          ],
        });
        return true;
      });
      if (didSend) sent += 1;
    }
    return sent;
  }

  /** Hết hạn 24h gia đình chưa chọn: tự chuyển sang OPEN và tính SLA 48h cho CSYT. */
  async processFamilyChoiceTimeouts(now = new Date()): Promise<number> {
    const expired = await this.prisma.doctorContinuityIncident.findMany({
      where: {
        status: 'AWAITING_FAMILY_CHOICE',
        familyChoiceDeadlineAt: { lte: now },
      },
      select: { id: true },
    });
    let transitioned = 0;
    for (const { id } of expired) {
      const didTransition = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`timeout:${id}`}))`;
        const incident = await tx.doctorContinuityIncident.findFirst({
          where: {
            id,
            status: 'AWAITING_FAMILY_CHOICE',
            familyChoiceDeadlineAt: { lte: now },
          },
          select: {
            incidentCode: true,
            proposalHistory: true,
            facility: { select: { userId: true } },
            contract: {
              select: {
                contractNumber: true,
                familyUnit: { select: { representativeUserId: true } },
              },
            },
          },
        });
        if (!incident) return false;
        const slaDeadlineAt = new Date(
          now.getTime() + FACILITY_DEFAULT_SLA_HOURS * 3_600_000,
        );
        const existingHistory = Array.isArray(incident.proposalHistory)
          ? incident.proposalHistory
          : [];
        await tx.doctorContinuityIncident.update({
          where: { id },
          data: {
            status: 'OPEN',
            familyChoice: 'AUTO_WAIT_TIMEOUT',
            familyChosenAt: now,
            slaDeadlineAt,
            proposalHistory: [
              ...existingHistory,
              {
                type: 'FAMILY_CHOICE_TIMEOUT_AUTO_WAIT',
                slaDeadlineAt: slaDeadlineAt.toISOString(),
                at: now.toISOString(),
              },
            ],
          },
        });
        const admins = await tx.user.findMany({
          where: { role: 'ADMIN', status: 'ACTIVE' },
          select: { id: true },
        });
        const recipients = new Set([
          incident.contract.familyUnit.representativeUserId,
          incident.facility.userId,
          ...admins.map((admin) => admin.id),
        ]);
        await tx.notification.createMany({
          data: [...recipients].map((userId) => ({
            userId,
            title: 'Đã tự động chuyển sang chờ CSYT đề xuất bác sĩ thay thế',
            content: `Hồ sơ ${incident.incidentCode} (hợp đồng ${incident.contract.contractNumber}) đã hết hạn 24 giờ lựa chọn của gia đình nên hệ thống tự chuyển sang chờ CSYT đề xuất bác sĩ thay thế trong vòng ${FACILITY_DEFAULT_SLA_HOURS} giờ.`,
            type: DOCTOR_INCIDENT_CHOICE_TIMEOUT,
            referenceId: id,
          })),
        });
        return true;
      });
      if (didTransition) transitioned += 1;
    }
    return transitioned;
  }

  /** Trả về số hồ sơ vừa được gửi thông báo. */
  async notifySlaBreaches(now = new Date()): Promise<number> {
    const overdue = await this.prisma.doctorContinuityIncident.findMany({
      where: {
        status: { in: [...SLA_TRACKED_STATUSES] },
        slaDeadlineAt: { lt: now },
      },
      select: { id: true },
    });
    if (overdue.length === 0) return 0;

    const notified = await this.prisma.notification.findMany({
      where: {
        type: DOCTOR_INCIDENT_SLA_BREACHED,
        referenceId: { in: overdue.map((item) => item.id) },
      },
      select: { referenceId: true },
    });
    const notifiedIds = new Set(notified.map((item) => item.referenceId));

    let sent = 0;
    for (const { id } of overdue) {
      if (notifiedIds.has(id)) continue;
      if (await this.notifyOne(id, now)) sent += 1;
    }
    return sent;
  }

  private notifyOne(incidentId: string, now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      // Khóa theo hồ sơ rồi kiểm tra lại để nhiều instance không gửi trùng.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${incidentId}))`;
      const already = await tx.notification.findFirst({
        where: {
          type: DOCTOR_INCIDENT_SLA_BREACHED,
          referenceId: incidentId,
        },
        select: { id: true },
      });
      if (already) return false;

      const incident = await tx.doctorContinuityIncident.findFirst({
        where: {
          id: incidentId,
          status: { in: [...SLA_TRACKED_STATUSES] },
          slaDeadlineAt: { lt: now },
        },
        select: {
          incidentCode: true,
          facility: { select: { userId: true } },
          contract: { select: { contractNumber: true } },
        },
      });
      if (!incident) return false;

      const admins = await tx.user.findMany({
        where: { role: 'ADMIN', status: 'ACTIVE' },
        select: { id: true },
      });
      const userIds = new Set([
        incident.facility.userId,
        ...admins.map((admin) => admin.id),
      ]);
      await tx.notification.createMany({
        data: [...userIds].map((userId) => ({
          userId,
          title: 'Hồ sơ sự cố bác sĩ đã quá hạn SLA',
          content: `Hồ sơ ${incident.incidentCode} (hợp đồng ${incident.contract.contractNumber}) đã quá hạn xử lý mà chưa hoàn tất thay thế bác sĩ.`,
          type: DOCTOR_INCIDENT_SLA_BREACHED,
          referenceId: incidentId,
        })),
      });
      return true;
    });
  }
}
