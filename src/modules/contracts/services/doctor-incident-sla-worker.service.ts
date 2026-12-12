import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from '../../../core/database/prisma.service';
import { SLA_TRACKED_STATUSES } from './doctor-continuity.service';

export const DOCTOR_INCIDENT_SLA_BREACHED = 'DOCTOR_INCIDENT_SLA_BREACHED';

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
      void this.notifySlaBreaches().catch((err) =>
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
