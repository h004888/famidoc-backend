import { ContractRemindersService } from '../services/contract-reminders.service';
import { Test, TestingModule } from '@nestjs/testing';
import { NotificationsController } from '../controllers/notifications.controller';
import { NotificationsRepositoryImpl } from '../repositories/impl/notifications.repository.impl';
import type { PrismaService } from '../../../core/database/prisma.service';
import {
  NOTIFICATIONS_SERVICE_TOKEN,
  INotificationsService,
} from '../services/interfaces/notifications.service.interface';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { RolesGuard } from '../../../core/auth/roles.guard';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';

describe('NotificationsController (/me/notifications alias)', () => {
  let controller: NotificationsController;
  let remindersService: ContractRemindersService;
  let service: jest.Mocked<INotificationsService>;

  const mockReq = {
    user: { id: 'user-uuid-1', role: 'FAMILY_REP' },
  } as unknown as AuthenticatedRequest;

  const mockNotification = {
    id: 'notif-uuid-1',
    userId: 'user-uuid-1',
    title: 'Thông báo mới',
    content: 'Nội dung thông báo',
    type: 'CONTRACT',
    referenceId: 'ref-1',
    isRead: false,
    createdAt: new Date(),
  };

  beforeEach(async () => {
    service = {
      getUserNotifications: jest.fn().mockResolvedValue({
        items: [mockNotification],
        total: 1,
      }),
      markNotificationAsRead: jest.fn().mockResolvedValue({
        ...mockNotification,
        isRead: true,
      }),
      markAllNotificationsAsRead: jest.fn().mockResolvedValue({
        updatedCount: 3,
        unreadCount: 0,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [NotificationsController],
      providers: [
        {
          provide: ContractRemindersService,
          useValue: {
            runExpiryReminders: jest.fn().mockResolvedValue({ created: 3 }),
          },
        },
        {
          provide: NOTIFICATIONS_SERVICE_TOKEN,
          useValue: service,
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get<NotificationsController>(NotificationsController);
    remindersService = module.get<ContractRemindersService>(
      ContractRemindersService,
    );
  });

  it('should support /me/notifications alias in controller path metadata', () => {
    const path = Reflect.getMetadata('path', NotificationsController);
    const paths = Array.isArray(path) ? path : [path];
    expect(paths).toContain('api/v1/me/notifications');
    expect(paths).toContain('api/v1/notifications');
  });

  it('should delegate getUserNotifications to service', async () => {
    const query = { page: 1, limit: 10 };
    const result = await controller.getUserNotifications(mockReq, query);
    expect(result.items).toHaveLength(1);
    expect(service.getUserNotifications).toHaveBeenCalledWith(
      'user-uuid-1',
      query,
    );
  });

  it('should delegate markNotificationAsRead to service', async () => {
    const result = await controller.markNotificationAsRead(
      mockReq,
      'notif-uuid-1',
    );
    expect(result.isRead).toBe(true);
    expect(service.markNotificationAsRead).toHaveBeenCalledWith(
      'user-uuid-1',
      'notif-uuid-1',
    );
  });

  it('should delegate markAllNotificationsAsRead to service (all unread)', async () => {
    const result = await controller.markAllNotificationsAsRead(mockReq, {}, {});
    expect(result).toEqual({ updatedCount: 3, unreadCount: 0 });
    expect(service.markAllNotificationsAsRead).toHaveBeenCalledWith(
      'user-uuid-1',
      undefined,
    );
  });

  it('should forward optional type filter from query or body to markAllNotificationsAsRead', async () => {
    await controller.markAllNotificationsAsRead(
      mockReq,
      { type: 'PRESCRIPTION_SHARED' },
      {},
    );
    expect(service.markAllNotificationsAsRead).toHaveBeenLastCalledWith(
      'user-uuid-1',
      'PRESCRIPTION_SHARED',
    );

    await controller.markAllNotificationsAsRead(
      mockReq,
      {},
      { type: 'COMPLAINT' },
    );
    expect(service.markAllNotificationsAsRead).toHaveBeenLastCalledWith(
      'user-uuid-1',
      'COMPLAINT',
    );
  });

  it('should delegate runExpiryReminders to reminders service', async () => {
    const result = await controller.runExpiryReminders();
    expect(result).toEqual({ created: 3 });
    expect(remindersService.runExpiryReminders).toHaveBeenCalled();
  });
});

describe('NotificationsRepositoryImpl.markAllNotificationsAsRead', () => {
  it('updates unread notifications in one updateMany and returns updatedCount & unreadCount', async () => {
    const tx = {
      notification: {
        updateMany: jest.fn().mockResolvedValue({ count: 4 }),
        count: jest.fn().mockResolvedValue(2),
      },
    };
    const prisma = {
      $transaction: jest.fn((cb: (client: typeof tx) => unknown) => cb(tx)),
    } as unknown as PrismaService;

    const repo = new NotificationsRepositoryImpl(prisma);
    const result = await repo.markAllNotificationsAsRead(
      'user-1',
      'PRESCRIPTION_SHARED',
    );

    expect(tx.notification.updateMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        isRead: false,
        type: 'PRESCRIPTION_SHARED',
      },
      data: { isRead: true },
    });
    expect(tx.notification.count).toHaveBeenCalledWith({
      where: { userId: 'user-1', isRead: false },
    });
    expect(result).toEqual({ updatedCount: 4, unreadCount: 2 });
  });

  it('marks all unread notifications when type is omitted', async () => {
    const tx = {
      notification: {
        updateMany: jest.fn().mockResolvedValue({ count: 5 }),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const prisma = {
      $transaction: jest.fn((cb: (client: typeof tx) => unknown) => cb(tx)),
    } as unknown as PrismaService;

    const repo = new NotificationsRepositoryImpl(prisma);
    const result = await repo.markAllNotificationsAsRead('user-1');

    expect(tx.notification.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', isRead: false },
      data: { isRead: true },
    });
    expect(result).toEqual({ updatedCount: 5, unreadCount: 0 });
  });
});

describe('NotificationsRepositoryImpl.getUserNotifications contractId', () => {
  const contractId = '33333333-3333-4333-8333-333333333333';

  function makePrisma(contract: unknown) {
    const findMany = jest.fn().mockReturnValue('findMany');
    const count = jest.fn().mockReturnValue('count');
    const prisma = {
      medicalContract: { findFirst: jest.fn().mockResolvedValue(contract) },
      notification: { findMany, count },
      $transaction: jest.fn().mockResolvedValue([[], 0, 0]),
    } as unknown as PrismaService;
    return { prisma, findMany };
  }

  it('limits notifications to reference ids of the representative-owned contract', async () => {
    const { prisma, findMany } = makePrisma({
      id: contractId,
      encounters: [{ id: 'enc-1' }],
      invoices: [{ id: 'inv-1' }],
      addenda: [{ id: 'add-1' }],
    });
    const repo = new NotificationsRepositoryImpl(prisma);

    await repo.getUserNotifications('user-1', {
      page: 1,
      limit: 10,
      contractId,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 'user-1',
          referenceId: { in: [contractId, 'enc-1', 'inv-1', 'add-1'] },
        },
      }),
    );
  });

  it('returns no matches when the contract is not owned by the user', async () => {
    const { prisma, findMany } = makePrisma(null);
    const repo = new NotificationsRepositoryImpl(prisma);

    await repo.getUserNotifications('user-1', {
      page: 1,
      limit: 10,
      contractId,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1', referenceId: { in: [] } },
      }),
    );
  });

  it('supports from/to date filters and type prefix matching', async () => {
    const { prisma, findMany } = makePrisma(null);
    const repo = new NotificationsRepositoryImpl(prisma);

    await repo.getUserNotifications('user-1', {
      page: 1,
      limit: 20,
      from: '2026-12-01',
      to: '2026-12-10',
      type: 'CONTRACT',
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 'user-1',
          type: { startsWith: 'CONTRACT' },
          createdAt: {
            gte: new Date('2026-12-01'),
            lte: new Date('2026-12-10T23:59:59.999Z'),
          },
        },
      }),
    );
  });

  it('handles full ISO timestamps for from/to without altering end time', async () => {
    const { prisma, findMany } = makePrisma(null);
    const repo = new NotificationsRepositoryImpl(prisma);

    await repo.getUserNotifications('user-1', {
      page: 1,
      limit: 20,
      from: '2026-12-01T08:00:00.000Z',
      to: '2026-12-10T15:30:00.000Z',
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 'user-1',
          createdAt: {
            gte: new Date('2026-12-01T08:00:00.000Z'),
            lte: new Date('2026-12-10T15:30:00.000Z'),
          },
        },
      }),
    );
  });
});
