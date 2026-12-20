import { CareChatRepository } from '../care-chat.repository';
import type { PrismaService } from '../../../core/database/prisma.service';

describe('CareChatRepository', () => {
  let repository: CareChatRepository;
  let prisma: {
    careMessage: {
      findFirst: jest.Mock;
      findMany: jest.Mock;
      count: jest.Mock;
      create: jest.Mock;
    };
    careConversation: {
      findMany: jest.Mock;
      update: jest.Mock;
    };
    $transaction: jest.Mock;
  };

  beforeEach(() => {
    prisma = {
      careMessage: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
      },
      careConversation: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        upsert: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      } as any,
      $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(prisma)),
    };
    repository = new CareChatRepository(prisma as unknown as PrismaService);
  });

  it('paginates messages deterministically by (createdAt, id) cursor and reverses to chronological order', async () => {
    const anchorTime = new Date('2026-12-11T10:05:00Z');
    prisma.careMessage.findFirst.mockResolvedValue({
      id: 'msg-anchor',
      createdAt: anchorTime,
    });

    prisma.careMessage.findMany.mockResolvedValue([
      { id: 'msg-3', createdAt: new Date('2026-12-11T10:04:00Z') },
      { id: 'msg-2', createdAt: new Date('2026-12-11T10:03:00Z') },
      { id: 'msg-1', createdAt: new Date('2026-12-11T10:02:00Z') },
    ]);

    const page = await repository.listMessagesPaginated({
      conversationId: 'conv-1',
      cursor: 'msg-anchor',
      limit: 2,
    });

    expect(prisma.careMessage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 3,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );
    expect(page.hasMore).toBe(true);
    expect(page.items.map((m) => m.id)).toEqual(['msg-2', 'msg-3']);
    expect(page.nextCursor).toBe('msg-2');
  });

  it('computes per-contract unread counts using CareReadCursor', async () => {
    prisma.careConversation.findMany.mockResolvedValue([
      {
        id: 'conv-a',
        contractId: 'contract-a',
        lastMessageAt: new Date('2026-12-11T10:00:00Z'),
        lastMessagePreview: 'Tin A',
        readCursors: [
          {
            lastReadAt: new Date('2026-12-11T09:00:00Z'),
            lastReadMessageId: 'msg-old',
          },
        ],
      },
    ]);
    prisma.careMessage.count.mockResolvedValue(4);

    const map = await repository.getConversationsAndUnreadCounts(
      ['contract-a'],
      'user-1',
    );

    expect(map.get('contract-a')?.unreadCount).toBe(4);
    expect(prisma.careMessage.count).toHaveBeenCalledTimes(1);
  });

  it('uses composite unique contractId_doctorId on upsertConversation and never findUnique({ where: { contractId } })', async () => {
    const convApi = prisma.careConversation as any;
    convApi.upsert.mockResolvedValue({
      id: 'conv-new',
      contractId: 'c-1',
      doctorId: 'doc-new',
    });

    await (repository as any).upsertConversation('c-1', 'fam-1', 'doc-new');
    expect(convApi.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { contractId_doctorId: { contractId: 'c-1', doctorId: 'doc-new' } },
        create: expect.objectContaining({
          contractId: 'c-1',
          familyId: 'fam-1',
          doctorId: 'doc-new',
          isReadOnly: false,
        }),
      }),
    );

    convApi.findFirst.mockResolvedValue({ id: 'conv-new', contractId: 'c-1' });
    await repository.findConversationByContractId('c-1');
    expect(convApi.findUnique).not.toHaveBeenCalledWith({
      where: { contractId: 'c-1' },
    });
  });
});
