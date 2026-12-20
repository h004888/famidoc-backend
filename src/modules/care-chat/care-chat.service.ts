import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { StorageService } from '../../core/services/storage.service';
import { normalizeUploadedFilename } from '../../core/utils/filename-encoding.util';
import {
  CareChatRepository,
  CareContractContext,
  CareMessageRecord,
} from './care-chat.repository';
import { CareChatSseService } from './care-chat-sse.service';
import { ListCareConversationsQueryDto } from './dto/care-chat.dto';

export interface CareChatActor {
  id: string;
  role: string;
  fullName?: string | null;
}

const READABLE_CONTRACT_STATUSES = new Set([
  'ACTIVE',
  'EXPIRED',
  'TERMINATED',
  'CANCELLED',
]);
const HISTORICAL_READONLY_STATUSES = new Set([
  'EXPIRED',
  'TERMINATED',
  'CANCELLED',
]);
const ALLOWED_ATTACHMENT_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'application/pdf',
]);
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

@Injectable()
export class CareChatService {
  private readonly logger = new Logger(CareChatService.name);

  constructor(
    private readonly repository: CareChatRepository,
    private readonly sseService: CareChatSseService,
    private readonly storageService: StorageService,
  ) {}

  private normalizeActorRole(role: string): 'FAMILY_REP' | 'DOCTOR' {
    if (role === 'FAMILY_REP' || role === 'FAMILY' || role === 'PATIENT') {
      return 'FAMILY_REP';
    }
    if (role === 'DOCTOR') {
      return 'DOCTOR';
    }
    throw new ForbiddenException(
      'Vai trò hiện tại không có quyền truy cập kênh nhắn tin chăm sóc.',
    );
  }

  private assertActorContractAccess(
    contract: CareContractContext,
    actor: CareChatActor,
  ): 'FAMILY_REP' | 'DOCTOR' {
    const role = this.normalizeActorRole(actor.role);
    if (role === 'FAMILY_REP') {
      if (contract.representativeUserId !== actor.id) {
        throw new ForbiddenException(
          'Bạn không có quyền truy cập cuộc hội thoại của gói này.',
        );
      }
      return 'FAMILY_REP';
    }

    if (!contract.doctorUserId || contract.doctorUserId !== actor.id) {
      throw new ForbiddenException(
        'Bạn không phải bác sĩ phụ trách hiện tại của gói này.',
      );
    }
    return 'DOCTOR';
  }

  private computeCanSend(
    contract: CareContractContext,
    isConversationReadOnly = false,
  ): {
    canSend: boolean;
    readOnlyReason: string | null;
  } {
    if (isConversationReadOnly) {
      return { canSend: false, readOnlyReason: 'DOCTOR_REPLACED' };
    }
    if (contract.contractStatus === 'ACTIVE') {
      if (!contract.doctorId || !contract.doctorUserId) {
        return { canSend: false, readOnlyReason: 'AWAITING_DOCTOR' };
      }
      return { canSend: true, readOnlyReason: null };
    }
    if (HISTORICAL_READONLY_STATUSES.has(contract.contractStatus)) {
      return { canSend: false, readOnlyReason: 'CONTRACT_ENDED' };
    }
    return { canSend: false, readOnlyReason: 'CONTRACT_NOT_ACTIVE' };
  }

  private async resolveTargetConversation(
    contract: CareContractContext,
    actor: CareChatActor,
    conversationId?: string,
  ): Promise<{
    role: 'FAMILY_REP' | 'DOCTOR';
    conversation: {
      id: string;
      contractId: string;
      doctorId?: string | null;
      isReadOnly?: boolean;
      closedAt?: Date | null;
      lastMessageAt: Date | null;
      lastMessagePreview: string | null;
      doctor?: {
        id: string;
        userId: string;
        doctorName?: string | null;
        specialty?: string | null;
        user?: { fullName?: string | null } | null;
      } | null;
    } | null;
  }> {
    const role = this.normalizeActorRole(actor.role);
    if (conversationId && typeof this.repository.findConversationById === 'function') {
      const conv = await this.repository.findConversationById(conversationId);
      if (!conv || conv.contractId !== contract.id) {
        throw new NotFoundException('Không tìm thấy cuộc hội thoại.');
      }
      if (role === 'FAMILY_REP') {
        if (contract.representativeUserId !== actor.id) {
          throw new ForbiddenException(
            'Bạn không có quyền truy cập cuộc hội thoại của gói này.',
          );
        }
        return { role, conversation: conv };
      }
      const isCurrentDoctor =
        Boolean(contract.doctorUserId) && contract.doctorUserId === actor.id;
      const isConvDoctor = conv.doctor?.userId === actor.id;
      if (isConvDoctor && isCurrentDoctor) {
        return { role, conversation: conv };
      }
      if (isConvDoctor && conv.isReadOnly && contract.contractStatus === 'ACTIVE') {
        return { role, conversation: conv };
      }
      throw new ForbiddenException(
        'Bạn không có quyền truy cập cuộc hội thoại này.',
      );
    }

    this.assertActorContractAccess(contract, actor);
    const conversation =
      typeof this.repository.findConversationByContractAndDoctor === 'function' &&
      contract.doctorId
        ? await this.repository.findConversationByContractAndDoctor(
            contract.id,
            contract.doctorId,
          )
        : await this.repository.findConversationByContractId(contract.id);
    return { role, conversation: conversation ?? null };
  }

  private serializeMessage(msg: CareMessageRecord) {
    return {
      id: msg.id,
      conversationId: msg.conversationId,
      senderUserId: msg.senderUserId,
      senderRole: msg.senderRole,
      senderName: msg.senderName,
      content: msg.content,
      attachmentName: msg.attachmentName,
      attachmentMimeType: msg.attachmentMimeType,
      attachmentSizeBytes: msg.attachmentSizeBytes,
      hasAttachment: Boolean(msg.attachmentKey),
      createdAt: msg.createdAt.toISOString(),
    };
  }

  private mapConversationSummary(
    contract: CareContractContext,
    meta?: {
      conversationId: string;
      doctorId?: string | null;
      doctorName?: string | null;
      doctorSpecialty?: string | null;
      isReadOnly?: boolean;
      closedAt?: Date | null;
      lastMessageAt: Date | null;
      lastMessagePreview: string | null;
      unreadCount: number;
    },
  ) {
    const isReadOnly = Boolean(meta?.isReadOnly);
    const { canSend, readOnlyReason } = this.computeCanSend(
      contract,
      isReadOnly,
    );
    return {
      contractId: contract.id,
      conversationId: meta?.conversationId ?? null,
      contractNumber: contract.contractNumber,
      contractStatus: contract.contractStatus,
      careGroupName: contract.careGroupName,
      packageName: contract.packageName,
      startDate: contract.startDate.toISOString(),
      endDate: contract.endDate.toISOString(),
      representativeName: contract.representativeName,
      representativePhone: contract.representativePhone,
      doctorId: meta?.doctorId ?? contract.doctorId,
      doctorName: meta?.doctorName ?? contract.doctorFullName,
      doctorSpecialty: meta?.doctorSpecialty ?? contract.doctorSpecialty,
      isReadOnly,
      closedAt: meta?.closedAt ? meta.closedAt.toISOString() : null,
      members: contract.members.map((m) => ({
        id: m.id,
        fullName: m.fullName,
        relationshipToHead: m.relationshipToHead,
        dateOfBirth: m.dateOfBirth ? m.dateOfBirth.toISOString() : null,
      })),
      lastMessageAt: meta?.lastMessageAt ? meta.lastMessageAt.toISOString() : null,
      lastMessagePreview: meta?.lastMessagePreview ?? null,
      unreadCount: meta?.unreadCount ?? 0,
      canSend,
      readOnlyReason,
    };
  }

  async listConversations(
    actor: CareChatActor,
    query: ListCareConversationsQueryDto,
  ) {
    const role = this.normalizeActorRole(actor.role);
    const contracts = await this.repository.listAccessibleContracts({
      role,
      userId: actor.id,
    });

    const visibleContracts = contracts.filter((c) =>
      READABLE_CONTRACT_STATUSES.has(c.contractStatus) ||
      c.contractStatus === 'PENDING_PAYMENT' ||
      c.contractStatus === 'PENDING_APPROVAL' ||
      c.contractStatus === 'WAITING_SIGNATURES',
    );

    const visibleIds = visibleContracts.map((c) => c.id);
    let items: Array<ReturnType<CareChatService['mapConversationSummary']>> = [];
    if (typeof this.repository.listConversationRecordsForContracts === 'function') {
      const records = await this.repository.listConversationRecordsForContracts(
        visibleIds,
        actor.id,
        role,
      );
      const byContractId = new Map<string, typeof records>();
      for (const rec of records) {
        const list = byContractId.get(rec.contractId) ?? [];
        list.push(rec);
        byContractId.set(rec.contractId, list);
      }
      for (const contract of visibleContracts) {
        const convList = byContractId.get(contract.id) ?? [];
        if (convList.length === 0) {
          if (role === 'DOCTOR' && contract.doctorUserId !== actor.id) continue;
          items.push(this.mapConversationSummary(contract));
          continue;
        }
        for (const rec of convList) {
          items.push(
            this.mapConversationSummary(contract, {
              conversationId: rec.id,
              doctorId: rec.doctorId,
              doctorName: rec.doctor?.user?.fullName ?? rec.doctor?.doctorName ?? null,
              doctorSpecialty: rec.doctor?.specialty ?? null,
              isReadOnly: Boolean(rec.isReadOnly),
              closedAt: rec.closedAt ?? null,
              lastMessageAt: rec.lastMessageAt,
              lastMessagePreview: rec.lastMessagePreview,
              unreadCount: rec.unreadCount,
            }),
          );
        }
      }
    } else {
      const metaMap = await this.repository.getConversationsAndUnreadCounts(
        visibleIds,
        actor.id,
      );
      items = visibleContracts.map((contract) =>
        this.mapConversationSummary(contract, metaMap.get(contract.id)),
      );
    }

    if (query.filter === 'UNREAD') {
      items = items.filter((item) => item.unreadCount > 0);
    } else if (query.filter === 'ACTIVE') {
      items = items.filter((item) => item.contractStatus === 'ACTIVE');
    } else if (query.filter === 'EXPIRED') {
      items = items.filter((item) =>
        HISTORICAL_READONLY_STATUSES.has(item.contractStatus),
      );
    }

    const search = query.search?.trim().toLowerCase();
    if (search) {
      items = items.filter((item) =>
        [
          item.careGroupName,
          item.representativeName,
          item.packageName,
          item.contractNumber,
          item.doctorName,
        ]
          .filter(Boolean)
          .some((field) => String(field).toLowerCase().includes(search)),
      );
    }

    items.sort((a, b) => {
      const aUnread = a.unreadCount > 0 ? 1 : 0;
      const bUnread = b.unreadCount > 0 ? 1 : 0;
      if (aUnread !== bUnread) return bUnread - aUnread;

      const aActive = a.contractStatus === 'ACTIVE' ? 1 : 0;
      const bActive = b.contractStatus === 'ACTIVE' ? 1 : 0;
      if (aActive !== bActive) return bActive - aActive;

      const aTime = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : 0;
      const bTime = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : 0;
      if (aTime !== bTime) return bTime - aTime;

      return new Date(b.startDate).getTime() - new Date(a.startDate).getTime();
    });

    return { items };
  }

  async getUnreadSummary(actor: CareChatActor) {
    const role = this.normalizeActorRole(actor.role);
    const contracts = await this.repository.listAccessibleContracts({
      role,
      userId: actor.id,
    });
    const metaMap = await this.repository.getConversationsAndUnreadCounts(
      contracts.map((c) => c.id),
      actor.id,
    );

    const unreadByContractId: Record<string, number> = {};
    let totalUnread = 0;
    for (const [contractId, meta] of metaMap.entries()) {
      if (meta.unreadCount > 0) {
        unreadByContractId[contractId] = meta.unreadCount;
        totalUnread += meta.unreadCount;
      }
    }

    return { totalUnread, unreadByContractId };
  }

  async listMessages(
    contractId: string,
    actor: CareChatActor,
    cursor?: string,
    limit = 30,
    conversationId?: string,
  ) {
    const contract = await this.repository.findContractContextById(contractId);
    if (!contract) {
      throw new NotFoundException('Không tìm thấy hợp đồng chăm sóc.');
    }
    const { conversation } = await this.resolveTargetConversation(
      contract,
      actor,
      conversationId,
    );
    const summary = this.mapConversationSummary(
      contract,
      conversation
        ? {
            conversationId: conversation.id,
            doctorId: conversation.doctorId ?? contract.doctorId,
            doctorName:
              conversation.doctor?.user?.fullName ??
              conversation.doctor?.doctorName ??
              contract.doctorFullName,
            doctorSpecialty:
              conversation.doctor?.specialty ?? contract.doctorSpecialty,
            isReadOnly: Boolean(conversation.isReadOnly),
            closedAt: conversation.closedAt ?? null,
            lastMessageAt: conversation.lastMessageAt,
            lastMessagePreview: conversation.lastMessagePreview,
            unreadCount: 0,
          }
        : undefined,
    );

    if (!conversation) {
      return {
        conversation: summary,
        items: [],
        nextCursor: null,
        hasMore: false,
      };
    }

    const page = await this.repository.listMessagesPaginated({
      conversationId: conversation.id,
      cursor,
      limit,
    });

    return {
      conversation: summary,
      items: page.items.map((m) => this.serializeMessage(m)),
      nextCursor: page.nextCursor,
      hasMore: page.hasMore,
    };
  }

  async sendMessage(
    contractId: string,
    actor: CareChatActor,
    rawContent: string,
    conversationId?: string,
  ) {
    const content = rawContent.trim();
    if (!content) {
      throw new BadRequestException('Nội dung tin nhắn không được để trống.');
    }

    const contract = await this.repository.findContractContextById(contractId);
    if (!contract) {
      throw new NotFoundException('Không tìm thấy hợp đồng chăm sóc.');
    }
    const { role: senderRole, conversation: targetConv } =
      await this.resolveTargetConversation(contract, actor, conversationId);
    const { canSend, readOnlyReason } = this.computeCanSend(
      contract,
      Boolean(targetConv?.isReadOnly),
    );
    if (!canSend) {
      throw new BadRequestException(
        readOnlyReason === 'DOCTOR_REPLACED'
          ? 'Cuộc hội thoại với bác sĩ cũ chỉ ở chế độ xem lại, không thể gửi tin nhắn mới.'
          : readOnlyReason === 'AWAITING_DOCTOR'
            ? 'Gói chăm sóc chưa có bác sĩ phụ trách.'
            : 'Gói chăm sóc không còn hiệu lực để gửi tin nhắn mới.',
      );
    }

    const conversation =
      targetConv ??
      (await this.repository.upsertConversation(
        contract.id,
        contract.familyId,
        contract.doctorId,
      ));
    const senderName =
      actor.fullName?.trim() ||
      (senderRole === 'DOCTOR' ? contract.doctorFullName || 'Bác sĩ' : 'Gia đình');

    const message = await this.repository.createMessageAndTouchConversation({
      conversationId: conversation.id,
      senderUserId: actor.id,
      senderRole,
      senderName,
      content,
      previewText: content,
    });

    await this.repository.upsertReadCursor({
      conversationId: conversation.id,
      userId: actor.id,
      lastReadMessageId: message.id,
      lastReadAt: message.createdAt,
    });

    const serialized = this.serializeMessage(message);
    await this.deliverRealtimeAndFallbackNotification(
      contract,
      senderRole,
      actor.id,
      serialized,
    );

    return serialized;
  }

  async uploadAttachment(
    contractId: string,
    actor: CareChatActor,
    file?: Express.Multer.File,
    caption?: string,
    conversationId?: string,
  ) {
    if (!file) {
      throw new BadRequestException('Vui lòng chọn tệp đính kèm.');
    }
    if (!ALLOWED_ATTACHMENT_MIMES.has(file.mimetype)) {
      throw new BadRequestException(
        'Chỉ hỗ trợ tệp ảnh (JPEG, PNG) hoặc tài liệu PDF.',
      );
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      throw new BadRequestException('Dung lượng tệp tối đa là 10 MB.');
    }

    const contract = await this.repository.findContractContextById(contractId);
    if (!contract) {
      throw new NotFoundException('Không tìm thấy hợp đồng chăm sóc.');
    }
    const { role: senderRole, conversation: targetConv } =
      await this.resolveTargetConversation(contract, actor, conversationId);
    const { canSend, readOnlyReason } = this.computeCanSend(
      contract,
      Boolean(targetConv?.isReadOnly),
    );
    if (!canSend) {
      throw new BadRequestException(
        readOnlyReason === 'DOCTOR_REPLACED'
          ? 'Cuộc hội thoại với bác sĩ cũ chỉ ở chế độ xem lại, không thể gửi tệp đính kèm.'
          : readOnlyReason === 'AWAITING_DOCTOR'
            ? 'Gói chăm sóc chưa có bác sĩ phụ trách.'
            : 'Gói chăm sóc không còn hiệu lực để gửi tệp đính kèm.',
      );
    }

    const conversation =
      targetConv ??
      (await this.repository.upsertConversation(
        contract.id,
        contract.familyId,
        contract.doctorId,
      ));
    const attachmentKey = await this.storageService.uploadFile(
      file,
      `care-chat-attachments/${contract.id}`,
    );
    const trimmedCaption = caption?.trim() || null;
    const senderName =
      actor.fullName?.trim() ||
      (senderRole === 'DOCTOR' ? contract.doctorFullName || 'Bác sĩ' : 'Gia đình');
    const attachmentName =
      normalizeUploadedFilename(file.originalname) || 'attachment';
    const previewText = trimmedCaption || `[Tệp đính kèm] ${attachmentName}`;

    const message = await this.repository.createMessageAndTouchConversation({
      conversationId: conversation.id,
      senderUserId: actor.id,
      senderRole,
      senderName,
      content: trimmedCaption,
      previewText,
      attachmentKey,
      attachmentName,
      attachmentMimeType: file.mimetype,
      attachmentSizeBytes: file.size,
    });

    await this.repository.upsertReadCursor({
      conversationId: conversation.id,
      userId: actor.id,
      lastReadMessageId: message.id,
      lastReadAt: message.createdAt,
    });

    const serialized = this.serializeMessage(message);
    await this.deliverRealtimeAndFallbackNotification(
      contract,
      senderRole,
      actor.id,
      serialized,
    );

    return serialized;
  }

  async downloadAttachment(
    contractId: string,
    messageId: string,
    actor: CareChatActor,
    conversationId?: string,
  ) {
    const contract = await this.repository.findContractContextById(contractId);
    if (!contract) {
      throw new NotFoundException('Không tìm thấy hợp đồng chăm sóc.');
    }
    const { conversation } = await this.resolveTargetConversation(
      contract,
      actor,
      conversationId,
    );
    if (!conversation) {
      throw new NotFoundException('Không tìm thấy cuộc hội thoại.');
    }

    const message = await this.repository.findMessageById(
      conversation.id,
      messageId,
    );
    if (!message || !message.attachmentKey) {
      throw new NotFoundException('Không tìm thấy tệp đính kèm.');
    }

    const { bytes, contentType } = await this.storageService.downloadFile(
      message.attachmentKey,
    );

    return {
      buffer: bytes,
      mimeType: message.attachmentMimeType || contentType,
      fileName: message.attachmentName || 'attachment',
    };
  }

  async markAsRead(
    contractId: string,
    actor: CareChatActor,
    lastReadMessageId?: string,
    conversationId?: string,
  ) {
    const contract = await this.repository.findContractContextById(contractId);
    if (!contract) {
      throw new NotFoundException('Không tìm thấy hợp đồng chăm sóc.');
    }
    const { conversation } = await this.resolveTargetConversation(
      contract,
      actor,
      conversationId,
    );
    if (!conversation) {
      return { contractId, lastReadAt: new Date().toISOString() };
    }

    let targetMessage = lastReadMessageId
      ? await this.repository.findMessageById(conversation.id, lastReadMessageId)
      : null;
    if (!targetMessage) {
      targetMessage = await this.repository.findLatestMessage(conversation.id);
    }

    const lastReadAt = targetMessage ? targetMessage.createdAt : new Date();
    await this.repository.upsertReadCursor({
      conversationId: conversation.id,
      userId: actor.id,
      lastReadMessageId: targetMessage?.id ?? null,
      lastReadAt,
    });

    this.sseService.emitToUser(actor.id, 'care_conversation_read', {
      contractId,
      userId: actor.id,
      lastReadAt: lastReadAt.toISOString(),
    });

    return {
      contractId,
      lastReadMessageId: targetMessage?.id ?? null,
      lastReadAt: lastReadAt.toISOString(),
    };
  }

  async appendSystemMessage(
    contractId: string,
    content: string,
    doctorId?: string | null,
  ) {
    const contract = await this.repository.findContractContextById(contractId);
    if (!contract) return null;

    const conversation = await this.repository.upsertConversation(
      contract.id,
      contract.familyId,
      doctorId ?? contract.doctorId,
    );
    const message = await this.repository.createMessageAndTouchConversation({
      conversationId: conversation.id,
      senderUserId: null,
      senderRole: 'SYSTEM',
      senderName: 'Hệ thống FamiDoc',
      content,
      previewText: content,
    });

    const serialized = this.serializeMessage(message);
    const payload = { contractId: contract.id, message: serialized };
    this.sseService.emitToUser(
      contract.representativeUserId,
      'care_system_event',
      payload,
    );
    if (contract.doctorUserId) {
      this.sseService.emitToUser(
        contract.doctorUserId,
        'care_system_event',
        payload,
      );
    }
    return serialized;
  }

  private async deliverRealtimeAndFallbackNotification(
    contract: CareContractContext,
    senderRole: 'FAMILY_REP' | 'DOCTOR',
    senderUserId: string,
    serializedMessage: ReturnType<CareChatService['serializeMessage']>,
  ) {
    const payload = {
      contractId: contract.id,
      message: serializedMessage,
    };

    // Fan-out to sender's other tabs as well
    this.sseService.emitToUser(senderUserId, 'care_message_created', payload);

    const recipientUserId =
      senderRole === 'FAMILY_REP'
        ? contract.doctorUserId
        : contract.representativeUserId;

    if (!recipientUserId) return;

    if (this.sseService.hasActiveConnections(recipientUserId)) {
      this.sseService.emitToUser(
        recipientUserId,
        'care_message_created',
        payload,
      );
      return;
    }

    try {
      const packageLabel = contract.careGroupName?.trim() || contract.packageName;
      await this.repository.createOfflineNotification({
        userId: recipientUserId,
        title: `Tin nhắn mới (${packageLabel})`,
        content: `${serializedMessage.senderName}: ${
          serializedMessage.content ||
          serializedMessage.attachmentName ||
          'Đã gửi một tệp đính kèm'
        }`,
        contractId: contract.id,
      });
    } catch (error) {
      this.logger.warn(
        `Không thể tạo notification fallback cho contract ${contract.id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
