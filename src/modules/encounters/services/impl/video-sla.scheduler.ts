import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { EncounterStatus, EncounterType } from '@prisma/client';
import { PrismaService } from '../../../../core/database/prisma.service';
import {
  dispatchNotificationEmailsSafely,
  type MailerSenderLike,
} from '../../../../core/mailer/notification-email.helper';
import { computeVideoSessionDeadlines } from '../../utils/encounter-session-window.util';
import { SlotLedgerService } from '../../../scheduling/slot-ledger.service';

@Injectable()
export class VideoSlaScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VideoSlaScheduler.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject('MAILER_SERVICE')
    private readonly mailer?: MailerSenderLike,
    @Optional()
    private readonly slotLedger?: SlotLedgerService,
  ) {}

  onModuleInit() {
    if (
      process.env.ENCOUNTER_REMINDERS_ENABLED === 'false' ||
      process.env.NODE_ENV === 'test'
    ) {
      return;
    }
    this.timer = setInterval(
      () => {
        void this.runVideoLifecycleSweep().catch((err) =>
          this.logger.warn(
            `Video SLA sweep failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      },
      5 * 60 * 1000,
    );
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async runVideoLifecycleSweep(now: Date = new Date()): Promise<{
    expiredRequests: number;
    noShows: number;
  }> {
    let expiredRequests = 0;
    let noShows = 0;

    // 1. Auto-expire REQUESTED encounters past SLA expiresAt
    const staleRequested = await this.prisma.encounter.findMany({
      where: {
        encounterType: EncounterType.TELEHEALTH,
        encounterStatus: EncounterStatus.REQUESTED,
        expiresAt: { lte: now },
      },
      include: {
        contract: { include: { servicePackage: true, familyUnit: true } },
      },
    });

    for (const enc of staleRequested) {
      const cancelled = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.encounter.updateMany({
          where: { id: enc.id, encounterStatus: EncounterStatus.REQUESTED },
          data: {
            encounterStatus: EncounterStatus.CANCELLED,
            cancelReason: 'Tự động hủy do quá hạn phản hồi SLA',
          },
        });
        if (updated.count === 0) return false;

        // Nhả ca khỏi sổ cái để không giữ slot "ma" của bác sĩ/hợp đồng.
        if (this.slotLedger) {
          await this.slotLedger.releaseEncounter(tx, enc.id);
        }

        const policy = enc.contract?.servicePackage?.videoQuotaPolicy ?? 'FIXED';
        if (policy === 'FIXED') {
          await tx.medicalContract.updateMany({
            where: { id: enc.contractId, heldTelehealth: { gt: 0 } },
            data: { heldTelehealth: { decrement: 1 } },
          });
        }
        return true;
      });
      if (!cancelled) continue;
      expiredRequests++;
    }

    // 2. Dọn ca Video CONFIRMED bỏ hoang (> 24h sau khi hết khung mở phòng, BS chưa mở và không có khiếu nại mở).
    // Không tự đóng NO_SHOW sau 15 phút để bác sĩ vào muộn vẫn mở được và gia đình có thể khiếu nại hết giờ.
    const confirmedTelehealth = await this.prisma.encounter.findMany({
      where: {
        encounterType: EncounterType.TELEHEALTH,
        encounterStatus: EncounterStatus.CONFIRMED,
      },
      include: {
        telehealthSession: true,
        contract: {
          include: {
            servicePackage: true,
            familyUnit: { include: { representativeUser: true } },
            facility: true,
          },
        },
        complaints: {
          where: {
            complaintCategory: 'DOCTOR_ABSENT',
            status: { in: ['SUBMITTED', 'INVESTIGATING'] },
          },
          select: { id: true },
        },
      },
    });

    for (const enc of confirmedTelehealth) {
      const doctorJoined = Boolean(enc.telehealthSession?.doctorJoinedAt);
      const hasOpenAbsenceComplaint = (enc.complaints?.length ?? 0) > 0;
      if (doctorJoined || hasOpenAbsenceComplaint) {
        continue;
      }

      const deadlines = computeVideoSessionDeadlines({
        scheduledDate: enc.scheduledDate,
        scheduledTime: enc.scheduledTime,
        slotWindow: (enc as { slotWindow?: string | null }).slotWindow ?? null,
      });
      if (now.getTime() < deadlines.staleCleanupAt.getTime()) {
        continue;
      }

      const updated = await this.prisma.encounter.updateMany({
        where: { id: enc.id, encounterStatus: EncounterStatus.CONFIRMED },
        data: { encounterStatus: EncounterStatus.NO_SHOW },
      });
      if (updated.count === 0) continue;
      noShows++;

      // Ca đã đóng thì nhả ca khỏi sổ cái (tránh giữ slot của ngày cũ).
      if (this.slotLedger) {
        await this.slotLedger.releaseEncounter(this.prisma, enc.id);
      }

      const policy = enc.contract?.servicePackage?.videoQuotaPolicy ?? 'FIXED';
      if (policy === 'FIXED') {
        await this.prisma.medicalContract.update({
          where: { id: enc.contractId },
          data: { remainingTelehealth: { increment: 1 } },
        });
      }

      const repUserId = enc.contract?.familyUnit?.representativeUserId;
      if (repUserId && typeof this.prisma.notification?.create === 'function') {
        const title = 'Đã đóng ca Tư vấn Video quá hạn & hoàn lượt';
        const content = `Ca Tư vấn Video ngày ${enc.scheduledDate.toISOString().slice(0, 10)} chưa được thực hiện quá 24 giờ sau khung giờ hẹn nên đã tự động đóng.${policy === 'FIXED' ? ' Hệ thống đã hoàn lại 1 lượt Tư vấn Video vào hợp đồng của gia đình.' : ''}`;
        await this.prisma.notification.create({
          data: {
            userId: repUserId,
            title,
            content,
            type: 'ENCOUNTER_CANCELLED',
            referenceId: enc.id,
          },
        });
        await dispatchNotificationEmailsSafely({
          mailer: this.mailer,
          prisma: this.prisma,
          logger: this.logger,
          items: [
            {
              userId: repUserId,
              email:
                (
                  enc.contract?.familyUnit as {
                    representativeUser?: { email?: string | null };
                  }
                )?.representativeUser?.email ?? null,
              title,
              content,
              type: 'ENCOUNTER_CANCELLED',
              referenceId: enc.id,
              actionPath: '/family/appointments',
            },
          ],
        });
      }
    }

    if (expiredRequests > 0 || noShows > 0) {
      this.logger.log(
        `Video SLA sweep: expired=${expiredRequests}, noShows=${noShows}`,
      );
    }

    return { expiredRequests, noShows };
  }
}
