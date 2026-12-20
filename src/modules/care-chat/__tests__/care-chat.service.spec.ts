import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { CareChatService } from '../care-chat.service';
import type { CareChatRepository, CareContractContext } from '../care-chat.repository';
import type { CareChatSseService } from '../care-chat-sse.service';
import type { StorageService } from '../../../core/services/storage.service';

function makeContract(overrides: Partial<CareContractContext> = {}): CareContractContext {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    contractNumber: 'MC-2026-01',
    familyId: 'fam-1',
    doctorId: 'doc-1',
    contractStatus: 'ACTIVE',
    careGroupName: 'Nha Be Bi',
    packageName: 'Goi Cham soc Tre em',
    startDate: new Date('2026-01-01T00:00:00Z'),
    endDate: new Date('2026-12-31T00:00:00Z'),
    representativeUserId: 'user-fam-1',
    representativeName: 'Nguyen Van A',
    representativePhone: '0900000001',
    doctorUserId: 'user-doc-1',
    doctorFullName: 'BS. Minh',
    doctorSpecialty: 'Nhi khoa',
    members: [
      {
        id: 'pat-1',
        fullName: 'Be Bi',
        relationshipToHead: 'Con',
        dateOfBirth: new Date('2021-05-01T00:00:00Z'),
      },
    ],
    ...overrides,
  };
}

describe('CareChatService', () => {
  let service: CareChatService;
  let repository: jest.Mocked<CareChatRepository>;
  let sseService: jest.Mocked<CareChatSseService>;
  let storageService: jest.Mocked<StorageService>;

  beforeEach(() => {
    repository = {
      findContractContextById: jest.fn(),
      listAccessibleContracts: jest.fn(),
      findConversationByContractId: jest.fn(),
      upsertConversation: jest.fn(),
      createMessageAndTouchConversation: jest.fn(),
      listMessagesPaginated: jest.fn(),
      findMessageById: jest.fn(),
      findLatestMessage: jest.fn(),
      upsertReadCursor: jest.fn(),
      getConversationsAndUnreadCounts: jest.fn(),
      createOfflineNotification: jest.fn(),
    } as unknown as jest.Mocked<CareChatRepository>;

    sseService = {
      subscribe: jest.fn(),
      hasActiveConnections: jest.fn(),
      emitToUser: jest.fn(),
    } as unknown as jest.Mocked<CareChatSseService>;

    storageService = {
      uploadFile: jest.fn(),
      downloadFile: jest.fn(),
    } as unknown as jest.Mocked<StorageService>;

    service = new CareChatService(repository, sseService, storageService);
  });

  it('isolates conversations per contractId even when family has 2 packages with the same doctor', async () => {
    const contractA = makeContract({
      id: 'aaaa1111-1111-4111-8111-111111111111',
      contractNumber: 'MC-2026-A',
      careGroupName: 'Nha Be Bi',
    });
    const contractB = makeContract({
      id: 'bbbb1111-1111-4111-8111-111111111111',
      contractNumber: 'MC-2026-B',
      careGroupName: 'Nha Ong Noi',
    });

    repository.listAccessibleContracts.mockResolvedValue([contractA, contractB]);
    repository.getConversationsAndUnreadCounts.mockResolvedValue(
      new Map([
        [
          contractA.id,
          {
            conversationId: 'conv-a',
            lastMessageAt: new Date('2026-12-11T10:00:00Z'),
            lastMessagePreview: 'Tin A',
            unreadCount: 2,
          },
        ],
        [
          contractB.id,
          {
            conversationId: 'conv-b',
            lastMessageAt: new Date('2026-12-11T09:00:00Z'),
            lastMessagePreview: 'Tin B',
            unreadCount: 1,
          },
        ],
      ]),
    );

    const result = await service.listConversations(
      { id: 'user-doc-1', role: 'DOCTOR' },
      {},
    );

    expect(result.items).toHaveLength(2);
    expect(result.items[0].contractId).toBe(contractA.id);
    expect(result.items[0].unreadCount).toBe(2);
    expect(result.items[1].contractId).toBe(contractB.id);
    expect(result.items[1].unreadCount).toBe(1);
  });

  it('rejects sending messages on EXPIRED contracts while allowing read-only history', async () => {
    const expired = makeContract({ contractStatus: 'EXPIRED' });
    repository.findContractContextById.mockResolvedValue(expired);
    repository.findConversationByContractId.mockResolvedValue(null);

    const history = await service.listMessages(expired.id, {
      id: 'user-fam-1',
      role: 'FAMILY_REP',
    });
    expect(history.conversation.canSend).toBe(false);
    expect(history.conversation.readOnlyReason).toBe('CONTRACT_ENDED');

    await expect(
      service.sendMessage(
        expired.id,
        { id: 'user-fam-1', role: 'FAMILY_REP' },
        'Xin chao',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('blocks unauthorized doctor after handover and allows replacement doctor', async () => {
    const handedOver = makeContract({ doctorUserId: 'user-doc-new' });
    repository.findContractContextById.mockResolvedValue(handedOver);
    repository.findConversationByContractId.mockResolvedValue(null);

    await expect(
      service.listMessages(handedOver.id, {
        id: 'user-doc-old',
        role: 'DOCTOR',
      }),
    ).rejects.toThrow(ForbiddenException);

    const allowed = await service.listMessages(handedOver.id, {
      id: 'user-doc-new',
      role: 'DOCTOR',
    });
    expect(allowed.conversation.contractId).toBe(handedOver.id);
  });

  it('emits SSE when recipient is online and creates offline notification when offline', async () => {
    const active = makeContract();
    repository.findContractContextById.mockResolvedValue(active);
    repository.upsertConversation.mockResolvedValue({
      id: 'conv-1',
      contractId: active.id,
      familyId: active.familyId,
      lastMessageAt: null,
      lastMessagePreview: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    repository.createMessageAndTouchConversation.mockResolvedValue({
      id: 'msg-1',
      conversationId: 'conv-1',
      senderUserId: 'user-fam-1',
      senderRole: 'FAMILY_REP',
      senderName: 'Nguyen Van A',
      content: 'Be do sot chua bac si',
      attachmentKey: null,
      attachmentName: null,
      attachmentMimeType: null,
      attachmentSizeBytes: null,
      createdAt: new Date('2026-12-11T10:00:00Z'),
    });

    sseService.hasActiveConnections.mockReturnValue(false);

    await service.sendMessage(
      active.id,
      { id: 'user-fam-1', role: 'FAMILY_REP', fullName: 'Nguyen Van A' },
      'Be do sot chua bac si',
    );

    expect(repository.createOfflineNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-doc-1',
        contractId: active.id,
      }),
    );

    sseService.hasActiveConnections.mockReturnValue(true);
    await service.sendMessage(
      active.id,
      { id: 'user-fam-1', role: 'FAMILY_REP', fullName: 'Nguyen Van A' },
      'Tin thu hai',
    );
    expect(sseService.emitToUser).toHaveBeenCalledWith(
      'user-doc-1',
      'care_message_created',
      expect.objectContaining({ contractId: active.id }),
    );
  });

  it('tách hội thoại sau thay thế BS: BS cũ chỉ đọc khi HĐ ACTIVE và mất quyền khi ENDED; BS mới không xem hội thoại cũ; Gia đình xem cả 2', async () => {
    const active = makeContract({
      doctorId: 'doc-new',
      doctorUserId: 'user-doc-new',
      doctorFullName: 'BS. Mới',
    });
    const oldConv = {
      id: 'conv-old',
      contractId: active.id,
      familyId: active.familyId,
      doctorId: 'doc-old',
      isReadOnly: true,
      closedAt: new Date('2026-12-20T00:00:00Z'),
      lastMessageAt: new Date('2026-12-19T10:00:00Z'),
      lastMessagePreview: 'Tin với BS cũ',
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-19T10:00:00Z'),
      doctor: {
        id: 'doc-old',
        userId: 'user-doc-old',
        doctorName: 'BS. Cũ',
        specialty: 'Nội',
        user: { fullName: 'BS. Cũ' },
      },
    };
    (repository as any).findConversationById = jest
      .fn()
      .mockResolvedValue(oldConv);
    repository.findContractContextById.mockResolvedValue(active);
    repository.listMessagesPaginated.mockResolvedValue({
      items: [],
      nextCursor: null,
      hasMore: false,
    });

    // BS cũ đọc được khi HĐ còn ACTIVE nhưng bị chặn gửi tin
    const oldRead = await (service as any).listMessages(
      active.id,
      { id: 'user-doc-old', role: 'DOCTOR' },
      undefined,
      30,
      'conv-old',
    );
    expect(oldRead.conversation.canSend).toBe(false);
    expect(oldRead.conversation.readOnlyReason).toBe('DOCTOR_REPLACED');
    await expect(
      (service as any).sendMessage(
        active.id,
        { id: 'user-doc-old', role: 'DOCTOR' },
        'Nhắn lại',
        'conv-old',
      ),
    ).rejects.toThrow(BadRequestException);

    // BS mới KHÔNG được đọc hội thoại cũ
    await expect(
      (service as any).listMessages(
        active.id,
        { id: 'user-doc-new', role: 'DOCTOR' },
        undefined,
        30,
        'conv-old',
      ),
    ).rejects.toThrow(ForbiddenException);

    // Gia đình đọc được hội thoại cũ (chỉ đọc)
    const famOldRead = await (service as any).listMessages(
      active.id,
      { id: 'user-fam-1', role: 'FAMILY_REP' },
      undefined,
      30,
      'conv-old',
    );
    expect(famOldRead.conversation.conversationId).toBe('conv-old');
    expect(famOldRead.conversation.canSend).toBe(false);

    // Khi hợp đồng EXPIRED, BS cũ mất quyền xem cả hội thoại cũ
    repository.findContractContextById.mockResolvedValue(
      makeContract({
        contractStatus: 'EXPIRED',
        doctorId: 'doc-new',
        doctorUserId: 'user-doc-new',
      }),
    );
    await expect(
      (service as any).listMessages(
        active.id,
        { id: 'user-doc-old', role: 'DOCTOR' },
        undefined,
        30,
        'conv-old',
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
