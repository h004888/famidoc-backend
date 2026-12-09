import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { PrismaService } from '../../../core/database/prisma.service';
import { todayInVietnam } from '../../../core/business/business-helpers';

@Injectable()
export class ContractRemindersService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: NodeJS.Timeout;
  private readonly logger = new Logger(ContractRemindersService.name);
  constructor(private readonly prisma: PrismaService) {}
  onApplicationBootstrap() {
    if (process.env.CONTRACT_REMINDERS_ENABLED !== 'true') return;
    // Kiểm tra khi bật server và mỗi giờ; unique index ngăn nhắc trùng khi nhiều server cùng chạy.
    const run = () => {
      void this.runExpiryReminders().catch(() =>
        this.logger.error(
          'Không tạo được nhắc hết hạn; cần kiểm tra kết nối DB.',
        ),
      );
    };
    run();
    this.timer = setInterval(run, 3_600_000);
    this.timer.unref();
  }
  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
  async runExpiryReminders() {
    const today = todayInVietnam(),
      deadline = new Date(today.getTime() + 7 * 86_400_000);
    const contracts = await this.prisma.medicalContract.findMany({
      where: {
        contractStatus: 'ACTIVE',
        isDemo: false,
        endDate: { gt: today, lte: deadline },
        upgrades: {
          none: {
            contractStatus: { in: ['PENDING_ACTIVATION', 'ACTIVE'] },
          },
        },
      },
      select: {
        id: true,
        contractNumber: true,
        careGroupName: true,
        endDate: true,
        familyUnit: { select: { representativeUserId: true } },
      },
    });
    let created = 0;
    if (contracts.length) {
      const result = await this.prisma.notification.createMany({
        data: contracts.map((c) => {
          const groupName = c.careGroupName?.trim() || '';
          const contractCode = c.contractNumber?.trim() || '';
          const label =
            groupName && contractCode
              ? `${groupName} (${contractCode})`
              : groupName || contractCode;
          return {
            userId: c.familyUnit.representativeUserId,
            title: label
              ? `Hợp đồng sắp hết hạn (${label}) – Gia hạn ngay`
              : 'Hợp đồng sắp hết hạn – Gia hạn ngay',
            content: label
              ? `[${label}] Hợp đồng hết hạn ngày ${c.endDate.toISOString().slice(0, 10)}. Vui lòng gia hạn để duy trì dịch vụ không gián đoạn.`
              : `Hợp đồng hết hạn ngày ${c.endDate.toISOString().slice(0, 10)}. Vui lòng gia hạn để duy trì dịch vụ không gián đoạn.`,
            type: 'CONTRACT_EXPIRY_7D',
            referenceId: c.id,
          };
        }),
        skipDuplicates: true,
      });
      created += result.count;
    }

    const b2bCreated = await this.runB2bExpiryReminders(today);
    return { created: created + b2bCreated };
  }

  private async runB2bExpiryReminders(today: Date): Promise<number> {
    if (!this.prisma.b2bStaffingContract?.findMany) {
      return 0;
    }
    const deadline30d = new Date(today.getTime() + 30 * 86_400_000);
    const b2bContracts = await this.prisma.b2bStaffingContract.findMany({
      where: {
        status: 'ACTIVE',
        endDate: { gt: today, lte: deadline30d },
      },
      select: {
        id: true,
        contractCode: true,
        endDate: true,
        facility: { select: { facilityName: true, userId: true } },
      },
    });
    if (!b2bContracts.length) {
      return 0;
    }

    const admins =
      (await this.prisma.user?.findMany?.({
        where: { role: 'ADMIN', status: 'ACTIVE' },
        select: { id: true },
      })) ?? [];

    const existing =
      (await this.prisma.notification?.findMany?.({
        where: {
          type: 'B2B_CONTRACT_EXPIRING_30D',
          referenceId: { in: b2bContracts.map((c) => c.id) },
        },
        select: { userId: true, referenceId: true },
      })) ?? [];
    const sentKeys = new Set(
      existing.map((item) => `${item.userId}:${item.referenceId}`),
    );

    const rows: Array<{
      userId: string;
      title: string;
      content: string;
      type: string;
      referenceId: string;
    }> = [];

    for (const c of b2bContracts) {
      const endDateStr = c.endDate.toISOString().slice(0, 10);
      const facilityName = c.facility?.facilityName?.trim() || 'Cơ sở y tế';
      const title = `Hợp đồng B2B ${c.contractCode} sắp hết hạn`;
      const recipients = new Set<string>();
      if (c.facility?.userId) recipients.add(c.facility.userId);
      for (const admin of admins) recipients.add(admin.id);

      for (const userId of recipients) {
        if (sentKeys.has(`${userId}:${c.id}`)) continue;
        const isFacility = userId === c.facility?.userId;
        rows.push({
          userId,
          title,
          content: isFacility
            ? `Hợp đồng B2B ${c.contractCode} sẽ hết hạn vào ngày ${endDateStr}. Vui lòng liên hệ Quản trị viên để ký hợp đồng mới trước khi hết hạn.`
            : `Hợp đồng B2B ${c.contractCode} của ${facilityName} sẽ hết hạn vào ngày ${endDateStr}. Vui lòng rà soát và chuẩn bị ký hợp đồng B2B mới.`,
          type: 'B2B_CONTRACT_EXPIRING_30D',
          referenceId: c.id,
        });
      }
    }

    if (!rows.length) return 0;
    const res = await this.prisma.notification.createMany({
      data: rows,
      skipDuplicates: true,
    });
    return res.count;
  }
}
