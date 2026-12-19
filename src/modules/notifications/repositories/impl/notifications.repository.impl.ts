import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../../core/database/prisma.service';
import type { INotificationsRepository } from '../interfaces/notifications.repository.interface';
import type { ListNotificationsDto } from '../../dtos/list-notifications.dto';
@Injectable()
export class NotificationsRepositoryImpl implements INotificationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  // Notification.referenceId là polymorphic (hợp đồng, lịch khám, hóa đơn, phụ lục);
  // gom các id thuộc hợp đồng của chính đại diện hộ để lọc, không đổi schema.
  private async resolveContractReferenceIds(
    userId: string,
    contractId: string,
  ): Promise<string[]> {
    const contract = await this.prisma.medicalContract.findFirst({
      where: {
        id: contractId,
        familyUnit: { representativeUserId: userId },
      },
      select: {
        id: true,
        encounters: { select: { id: true } },
        invoices: { select: { id: true } },
        addenda: { select: { id: true } },
      },
    });
    if (!contract) return [];
    return [
      contract.id,
      ...contract.encounters.map((row) => row.id),
      ...contract.invoices.map((row) => row.id),
      ...contract.addenda.map((row) => row.id),
    ];
  }
  async getUserNotifications(userId: string, query: ListNotificationsDto) {
    const contractRefIds = query.contractId
      ? await this.resolveContractReferenceIds(userId, query.contractId)
      : null;
    const normalizedType = query.type?.trim() || undefined;
    const createdAtFilter: Prisma.DateTimeFilter = {};
    if (query.from) {
      createdAtFilter.gte = new Date(query.from);
    }
    if (query.to) {
      createdAtFilter.lte = /^\d{4}-\d{2}-\d{2}$/.test(query.to)
        ? new Date(`${query.to}T23:59:59.999Z`)
        : new Date(query.to);
    }
    const where: Prisma.NotificationWhereInput = {
      userId,
      ...(query.unreadOnly === 'true' ? { isRead: false } : {}),
      ...(normalizedType ? { type: { startsWith: normalizedType } } : {}),
      ...(Object.keys(createdAtFilter).length > 0
        ? { createdAt: createdAtFilter }
        : {}),
      ...(contractRefIds ? { referenceId: { in: contractRefIds } } : {}),
    };
    // Một snapshot DB cho danh sách và số lượng, tránh lệch trang khi có thông báo mới.
    const [items, total, unreadCount] = await this.prisma.$transaction(
      [
        this.prisma.notification.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (query.page - 1) * query.limit,
          take: query.limit,
        }),
        this.prisma.notification.count({ where }),
        this.prisma.notification.count({ where: { userId, isRead: false } }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return { items, total, unreadCount, page: query.page, limit: query.limit };
  }
  async markNotificationAsRead(userId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      // Gắn userId ngay trong UPDATE: không thể đánh dấu thông báo của người khác.
      const changed = await tx.notification.updateMany({
        where: { id, userId },
        data: { isRead: true },
      });
      return changed.count
        ? tx.notification.findUnique({ where: { id } })
        : null;
    });
  }
  async markAllNotificationsAsRead(userId: string, type?: string) {
    const normalizedType = type?.trim() || undefined;
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.notification.updateMany({
        where: {
          userId,
          isRead: false,
          ...(normalizedType ? { type: normalizedType } : {}),
        },
        data: { isRead: true },
      });
      const unreadCount = await tx.notification.count({
        where: { userId, isRead: false },
      });
      return {
        updatedCount: updated.count,
        unreadCount,
      };
    });
  }
}
