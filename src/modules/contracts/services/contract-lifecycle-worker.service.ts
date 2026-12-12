import { isWithinMakeupGrace } from '../pricing/contract-makeup-grace';
import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../../core/database/prisma.service';
import {
  notifyContractParties,
  todayInVietnam,
} from '../../../core/business/business-helpers';
import { verifyContractMembersOnActivation } from '../activation/verify-contract-members';
import { AutoScheduleFirstVisitService } from '../../encounters/services/impl/auto-schedule-first-visit.service';

@Injectable()
export class ContractLifecycleWorkerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: NodeJS.Timeout;
  private readonly logger = new Logger(ContractLifecycleWorkerService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    private readonly autoScheduleFirstVisit?: AutoScheduleFirstVisitService,
  ) {}

  onApplicationBootstrap() {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.CONTRACT_LIFECYCLE_WORKER_ENABLED === 'false'
    ) {
      return;
    }
    const run = () => {
      void this.runDailyLifecycleTransitions().catch((err) =>
        this.logger.error(
          `Chuyển trạng thái hợp đồng hằng ngày thất bại: ${(err as Error)?.message ?? err}`,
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

  private async recomputeDoctorActivePanelCount(
    tx: any,
    doctorId: string,
  ): Promise<void> {
    await tx.$queryRaw`SELECT id FROM doctors WHERE id = ${doctorId}::uuid FOR UPDATE`;
    const count = await tx.medicalContract.count({
      where: { doctorId, contractStatus: 'ACTIVE' },
    });
    await tx.doctor.update({
      where: { id: doctorId },
      data: { activePanelCount: count },
    });
  }

  private async activatePendingRenewal(
    renewal: {
      id: string;
      contractNumber?: string | null;
      upgradedFromId: string | null;
      doctorId: string | null;
      startDate: Date;
      endDate: Date;
      familyUnit: { representativeUserId: string };
      facility: { userId: string };
      doctor: { userId: string } | null;
    },
    today: Date,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      if (renewal.doctorId && tx.doctor?.findUnique) {
        const renewalDoctor = await tx.doctor.findUnique({
          where: { id: renewal.doctorId },
          select: {
            onboardingStatus: true,
            user: { select: { status: true } },
          },
        });
        if (
          renewalDoctor &&
          (renewalDoctor.onboardingStatus !== 'ACTIVE' ||
            (renewalDoctor.user?.status &&
              renewalDoctor.user.status !== 'ACTIVE'))
        ) {
          this.logger.warn(
            `Bỏ qua tự động kích hoạt hợp đồng gia hạn ${renewal.id} vì bác sĩ ${renewal.doctorId} bị khóa tài khoản hoặc không còn ACTIVE`,
          );
          await this.notifyBlockedRenewalActivation(tx, renewal);
          return false;
        }
      }

      if (renewal.upgradedFromId) {
        const source = await tx.medicalContract.findUnique({
          where: { id: renewal.upgradedFromId },
          select: {
            id: true,
            contractStatus: true,
            doctorId: true,
            makeupGraceUntil: true,
          },
        });
        // Còn hạn đặc cách khám bù: giữ kỳ cũ ACTIVE, worker sẽ chuyển EXPIRED sau khi hết hạn đó.
        const sourceInMakeupGrace = Boolean(
          source && isWithinMakeupGrace(source, today),
        );
        if (
          source &&
          source.contractStatus === 'ACTIVE' &&
          !sourceInMakeupGrace
        ) {
          await tx.medicalContract.update({
            where: { id: source.id },
            data: { contractStatus: 'EXPIRED' },
          });
          await tx.doctorContinuityIncident?.updateMany?.({
            where: {
              contractId: source.id,
              status: {
                in: [
                  'OPEN',
                  'PENDING_DOCTOR_ACCEPT',
                  'PENDING_FAMILY_CONSENT',
                  'ESCALATED_NO_REPLACEMENT',
                ],
              },
            },
            data: {
              status: 'CANCELLED',
              resolvedAt: new Date(),
            },
          });
          await tx.encounter?.updateMany?.({
            where: {
              contractId: source.id,
              scheduledDate: { gte: today },
              encounterStatus: { in: ['REQUESTED', 'CONFIRMED'] },
            },
            data: {
              encounterStatus: 'CANCELLED',
              cancelReason:
                'Hợp đồng kỳ cũ đã hết hạn và chuyển sang kỳ gia hạn mới',
            },
          });
        }
      }

      await tx.medicalContract.update({
        where: { id: renewal.id },
        data: { contractStatus: 'ACTIVE' },
      });

      await verifyContractMembersOnActivation(tx, {
        contractId: renewal.id,
        doctorId: renewal.doctorId,
        doctorUserId: renewal.doctor?.userId ?? null,
      });

      if (renewal.doctorId) {
        await this.recomputeDoctorActivePanelCount(tx, renewal.doctorId);
      }

      await this.autoScheduleFirstVisit?.scheduleOnContractActivated(
        tx,
        renewal.id,
      );

      await notifyContractParties(
        tx,
        {
          id: renewal.id,
          familyId: '',
          contractNumber: renewal.contractNumber ?? null,
          familyUnit: renewal.familyUnit,
          facility: renewal.facility,
          doctor: renewal.doctor,
        },
        'Hợp đồng gia hạn đã có hiệu lực',
        `Hợp đồng gia hạn đã chính thức có hiệu lực từ ngày ${renewal.startDate.toISOString().slice(0, 10)} đến ${renewal.endDate.toISOString().slice(0, 10)}.`,
        'CONTRACT_RENEWED',
      );
      return true;
    });
  }

  private async notifyBlockedRenewalActivation(
    tx: any,
    renewal: {
      id: string;
      contractNumber?: string | null;
      doctorId: string | null;
      facility: { userId: string };
    },
  ): Promise<void> {
    if (!tx.notification?.create && !tx.notification?.createMany) return;
    if (tx.notification?.findFirst) {
      const existing = await tx.notification.findFirst({
        where: {
          referenceId: renewal.id,
          type: 'RENEWAL_ACTIVATION_BLOCKED',
        },
        select: { id: true },
      });
      if (existing) return;
    }

    const targets = new Set<string>();
    if (renewal.facility?.userId) {
      targets.add(renewal.facility.userId);
    }
    if (tx.user?.findMany) {
      const admins = await tx.user.findMany({
        where: { role: 'ADMIN', status: 'ACTIVE' },
        select: { id: true },
      });
      for (const admin of admins) {
        if (admin?.id) targets.add(admin.id);
      }
    }
    if (targets.size === 0) return;

    const renewalLabel = renewal.contractNumber?.trim()
      ? `Hợp đồng gia hạn ${renewal.contractNumber.trim()}`
      : 'Hợp đồng gia hạn';
    const rows = [...targets].map((userId) => ({
      userId,
      title: 'Cần điều phối hợp đồng gia hạn chưa thể kích hoạt',
      content: `${renewalLabel} đã đến ngày hiệu lực nhưng chưa thể tự động kích hoạt do bác sĩ phụ trách hiện tạm ngừng tiếp nhận hoặc không còn hoạt động. Vui lòng kiểm tra và điều phối thay thế bác sĩ.`,
      type: 'RENEWAL_ACTIVATION_BLOCKED',
      referenceId: renewal.id,
    }));

    if (tx.notification?.createMany) {
      await tx.notification.createMany({ data: rows });
    } else if (tx.notification?.create) {
      for (const row of rows) {
        await tx.notification.create({ data: row });
      }
    }
  }

  private async expireActiveContract(
    active: { id: string; doctorId: string | null },
    today: Date,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.medicalContract.update({
        where: { id: active.id },
        data: { contractStatus: 'EXPIRED' },
      });
      await tx.doctorContinuityIncident?.updateMany?.({
        where: {
          contractId: active.id,
          status: {
            in: [
              'OPEN',
              'PENDING_DOCTOR_ACCEPT',
              'PENDING_FAMILY_CONSENT',
              'ESCALATED_NO_REPLACEMENT',
            ],
          },
        },
        data: {
          status: 'CANCELLED',
          resolvedAt: new Date(),
        },
      });
      await tx.encounter?.updateMany?.({
        where: {
          contractId: active.id,
          scheduledDate: { gte: today },
          encounterStatus: { in: ['REQUESTED', 'CONFIRMED'] },
        },
        data: {
          encounterStatus: 'CANCELLED',
          cancelReason: 'Hợp đồng đã hết hạn sử dụng',
        },
      });
      if (active.doctorId) {
        await this.recomputeDoctorActivePanelCount(tx, active.doctorId);
      }
    });
  }

  async runDailyLifecycleTransitions(
    now = new Date(),
  ): Promise<{ activatedRenewals: number; expiredContracts: number }> {
    const today = todayInVietnam(now);
    let activatedRenewals = 0;
    let expiredContracts = 0;

    // Bước A: Kích hoạt các kỳ gia hạn PENDING_ACTIVATION đã tới startDate (R2).
    const pendingActivations = await this.prisma.medicalContract.findMany({
      where: {
        contractStatus: 'PENDING_ACTIVATION',
        startDate: { lte: today },
      },
      select: {
        id: true,
        contractNumber: true,
        upgradedFromId: true,
        doctorId: true,
        startDate: true,
        endDate: true,
        familyUnit: { select: { representativeUserId: true } },
        facility: { select: { userId: true } },
        doctor: { select: { userId: true } },
      },
      take: 100,
    });

    for (const renewal of pendingActivations) {
      const activated = await this.activatePendingRenewal(renewal, today);
      if (activated) {
        activatedRenewals += 1;
      }
    }

    // Bước B: Chuyển hợp đồng ACTIVE có endDate < today sang EXPIRED (R2: giữ nguyên nếu endDate === today).
    const expiredActive = await this.prisma.medicalContract.findMany({
      where: {
        contractStatus: 'ACTIVE',
        endDate: { lt: today },
        // Hợp đồng còn hạn đặc cách khám bù (makeupGraceUntil >= today) chưa bị hết hạn.
        OR: [{ makeupGraceUntil: null }, { makeupGraceUntil: { lt: today } }],
      },
      select: {
        id: true,
        doctorId: true,
        endDate: true,
      },
      take: 100,
    });

    for (const active of expiredActive) {
      await this.expireActiveContract(active, today);
      expiredContracts += 1;
    }

    return { activatedRenewals, expiredContracts };
  }
}
