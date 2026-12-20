import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../core/database/prisma.service';

export interface CareContractContext {
  id: string;
  contractNumber: string;
  familyId: string;
  doctorId: string | null;
  contractStatus: string;
  careGroupName: string | null;
  packageName: string;
  startDate: Date;
  endDate: Date;
  representativeUserId: string;
  representativeName: string;
  representativePhone: string | null;
  doctorUserId: string | null;
  doctorFullName: string | null;
  doctorSpecialty: string | null;
  members: Array<{
    id: string;
    fullName: string;
    relationshipToHead: string;
    dateOfBirth: Date | null;
  }>;
}

export interface CareMessageRecord {
  id: string;
  conversationId: string;
  senderUserId: string | null;
  senderRole: string;
  senderName: string;
  content: string | null;
  attachmentKey: string | null;
  attachmentName: string | null;
  attachmentMimeType: string | null;
  attachmentSizeBytes: number | null;
  createdAt: Date;
}

const CONTRACT_INCLUDE = {
  familyUnit: {
    select: {
      id: true,
      representativeUserId: true,
      representativeUser: {
        select: { fullName: true, phone: true },
      },
    },
  },
  doctor: {
    select: {
      id: true,
      userId: true,
      specialty: true,
      user: { select: { fullName: true } },
    },
  },
  servicePackage: {
    select: { packageName: true },
  },
  members: {
    select: {
      patient: {
        select: {
          id: true,
          fullName: true,
          relationshipToHead: true,
          dateOfBirth: true,
        },
      },
    },
  },
} as const;

@Injectable()
export class CareChatRepository {
  constructor(private readonly prisma: PrismaService) {}

  private mapContractContext(row: {
    id: string;
    contractNumber: string;
    familyId: string;
    doctorId: string | null;
    contractStatus: string;
    careGroupName: string | null;
    startDate: Date;
    endDate: Date;
    familyUnit: {
      representativeUserId: string;
      representativeUser: { fullName: string; phone: string | null };
    };
    doctor: {
      userId: string;
      specialty: string | null;
      user: { fullName: string };
    } | null;
    servicePackage: { packageName: string };
    members: Array<{
      patient: {
        id: string;
        fullName: string;
        relationshipToHead: string;
        dateOfBirth: Date | null;
      };
    }>;
  }): CareContractContext {
    return {
      id: row.id,
      contractNumber: row.contractNumber,
      familyId: row.familyId,
      doctorId: row.doctorId,
      contractStatus: row.contractStatus,
      careGroupName: row.careGroupName,
      packageName: row.servicePackage.packageName,
      startDate: row.startDate,
      endDate: row.endDate,
      representativeUserId: row.familyUnit.representativeUserId,
      representativeName: row.familyUnit.representativeUser.fullName,
      representativePhone: row.familyUnit.representativeUser.phone,
      doctorUserId: row.doctor?.userId ?? null,
      doctorFullName: row.doctor?.user.fullName ?? null,
      doctorSpecialty: row.doctor?.specialty ?? null,
      members: row.members.map((m) => m.patient),
    };
  }

  async findContractContextById(
    contractId: string,
  ): Promise<CareContractContext | null> {
    const row = await this.prisma.medicalContract.findUnique({
      where: { id: contractId },
      include: CONTRACT_INCLUDE,
    });
    return row ? this.mapContractContext(row) : null;
  }

  async listAccessibleContracts(params: {
    role: 'FAMILY_REP' | 'DOCTOR';
    userId: string;
  }): Promise<CareContractContext[]> {
    const where =
      params.role === 'FAMILY_REP'
        ? { familyUnit: { representativeUserId: params.userId } }
        : {
            OR: [
              { doctor: { userId: params.userId } },
              {
                contractStatus: 'ACTIVE' as const,
                careConversations: {
                  some: {
                    isReadOnly: true,
                    doctor: { userId: params.userId },
                  },
                },
              },
            ],
          };

    const rows = await this.prisma.medicalContract.findMany({
      where,
      include: CONTRACT_INCLUDE,
      orderBy: [{ createdAt: 'desc' }],
    });
    return rows.map((row) => this.mapContractContext(row));
  }

  async findConversationById(conversationId: string) {
    return this.prisma.careConversation.findUnique({
      where: { id: conversationId },
      include: {
        doctor: {
          select: {
            id: true,
            userId: true,
            doctorName: true,
            specialty: true,
            user: { select: { fullName: true } },
          },
        },
      },
    });
  }

  async findConversationByContractId(contractId: string) {
    return this.prisma.careConversation.findFirst({
      where: { contractId },
      orderBy: [{ isReadOnly: 'asc' }, { createdAt: 'desc' }],
      include: {
        doctor: {
          select: {
            id: true,
            userId: true,
            doctorName: true,
            specialty: true,
            user: { select: { fullName: true } },
          },
        },
      },
    });
  }

  async findConversationByContractAndDoctor(
    contractId: string,
    doctorId: string | null,
  ) {
    return this.prisma.careConversation.findFirst({
      where: { contractId, doctorId },
      orderBy: [{ isReadOnly: 'asc' }, { createdAt: 'desc' }],
      include: {
        doctor: {
          select: {
            id: true,
            userId: true,
            doctorName: true,
            specialty: true,
            user: { select: { fullName: true } },
          },
        },
      },
    });
  }

  async upsertConversation(
    contractId: string,
    familyId: string,
    doctorId?: string | null,
  ) {
    if (doctorId) {
      return this.prisma.careConversation.upsert({
        where: {
          contractId_doctorId: { contractId, doctorId },
        },
        create: { contractId, familyId, doctorId, isReadOnly: false },
        update: {},
      });
    }
    const existing = await this.prisma.careConversation.findFirst({
      where: { contractId, doctorId: null },
    });
    if (existing) return existing;
    return this.prisma.careConversation.create({
      data: { contractId, familyId, doctorId: null, isReadOnly: false },
    });
  }

  async listConversationRecordsForContracts(
    contractIds: string[],
    userId: string,
    role: 'FAMILY_REP' | 'DOCTOR',
  ) {
    if (contractIds.length === 0) return [];
    const conversations = await this.prisma.careConversation.findMany({
      where: {
        contractId: { in: contractIds },
        ...(role === 'DOCTOR' ? { doctor: { userId } } : {}),
      },
      include: {
        doctor: {
          select: {
            id: true,
            userId: true,
            doctorName: true,
            specialty: true,
            user: { select: { fullName: true } },
          },
        },
        readCursors: {
          where: { userId },
          take: 1,
        },
      },
      orderBy: [{ isReadOnly: 'asc' }, { createdAt: 'desc' }],
    });

    return Promise.all(
      conversations.map(async (conv) => {
        const cursor = conv.readCursors[0];
        const unreadCount = await this.prisma.careMessage.count({
          where: {
            conversationId: conv.id,
            OR: [{ senderUserId: null }, { senderUserId: { not: userId } }],
            ...(cursor
              ? {
                  OR: [
                    { createdAt: { gt: cursor.lastReadAt } },
                    ...(cursor.lastReadMessageId
                      ? [
                          {
                            createdAt: cursor.lastReadAt,
                            id: { gt: cursor.lastReadMessageId },
                          },
                        ]
                      : []),
                  ],
                }
              : {}),
          },
        });
        return {
          ...conv,
          unreadCount,
        };
      }),
    );
  }

  async createMessageAndTouchConversation(params: {
    conversationId: string;
    senderUserId: string | null;
    senderRole: 'FAMILY_REP' | 'DOCTOR' | 'SYSTEM';
    senderName: string;
    content: string | null;
    previewText: string;
    attachmentKey?: string | null;
    attachmentName?: string | null;
    attachmentMimeType?: string | null;
    attachmentSizeBytes?: number | null;
  }): Promise<CareMessageRecord> {
    return this.prisma.$transaction(async (tx) => {
      const message = await tx.careMessage.create({
        data: {
          conversationId: params.conversationId,
          senderUserId: params.senderUserId,
          senderRole: params.senderRole,
          senderName: params.senderName,
          content: params.content,
          attachmentKey: params.attachmentKey ?? null,
          attachmentName: params.attachmentName ?? null,
          attachmentMimeType: params.attachmentMimeType ?? null,
          attachmentSizeBytes: params.attachmentSizeBytes ?? null,
        },
      });

      await tx.careConversation.update({
        where: { id: params.conversationId },
        data: {
          lastMessageAt: message.createdAt,
          lastMessagePreview: params.previewText.slice(0, 255),
        },
      });

      return message;
    });
  }

  async listMessagesPaginated(params: {
    conversationId: string;
    cursor?: string;
    limit: number;
  }): Promise<{
    items: CareMessageRecord[];
    nextCursor: string | null;
    hasMore: boolean;
  }> {
    let cursorCondition: Record<string, unknown> | undefined;
    if (params.cursor) {
      const anchor = await this.prisma.careMessage.findFirst({
        where: { id: params.cursor, conversationId: params.conversationId },
        select: { id: true, createdAt: true },
      });
      if (anchor) {
        cursorCondition = {
          OR: [
            { createdAt: { lt: anchor.createdAt } },
            { createdAt: anchor.createdAt, id: { lt: anchor.id } },
          ],
        };
      }
    }

    const rows = await this.prisma.careMessage.findMany({
      where: {
        conversationId: params.conversationId,
        ...(cursorCondition ?? {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: params.limit + 1,
    });

    const hasMore = rows.length > params.limit;
    const sliced = hasMore ? rows.slice(0, params.limit) : rows;
    const chronological = [...sliced].reverse();
    const nextCursor = hasMore && chronological.length > 0 ? chronological[0].id : null;

    return {
      items: chronological,
      nextCursor,
      hasMore,
    };
  }

  async findMessageById(conversationId: string, messageId: string) {
    return this.prisma.careMessage.findFirst({
      where: { id: messageId, conversationId },
    });
  }

  async findLatestMessage(conversationId: string) {
    return this.prisma.careMessage.findFirst({
      where: { conversationId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async upsertReadCursor(params: {
    conversationId: string;
    userId: string;
    lastReadMessageId: string | null;
    lastReadAt: Date;
  }) {
    return this.prisma.careReadCursor.upsert({
      where: {
        conversationId_userId: {
          conversationId: params.conversationId,
          userId: params.userId,
        },
      },
      create: {
        conversationId: params.conversationId,
        userId: params.userId,
        lastReadMessageId: params.lastReadMessageId,
        lastReadAt: params.lastReadAt,
      },
      update: {
        lastReadMessageId: params.lastReadMessageId,
        lastReadAt: params.lastReadAt,
      },
    });
  }

  async getConversationsAndUnreadCounts(
    contractIds: string[],
    userId: string,
  ): Promise<
    Map<
      string,
      {
        conversationId: string;
        lastMessageAt: Date | null;
        lastMessagePreview: string | null;
        unreadCount: number;
      }
    >
  > {
    const result = new Map<
      string,
      {
        conversationId: string;
        lastMessageAt: Date | null;
        lastMessagePreview: string | null;
        unreadCount: number;
      }
    >();
    if (contractIds.length === 0) return result;

    const conversations = await this.prisma.careConversation.findMany({
      where: { contractId: { in: contractIds } },
      include: {
        readCursors: {
          where: { userId },
          take: 1,
        },
      },
    });

    await Promise.all(
      conversations.map(async (conv) => {
        const cursor = conv.readCursors[0];
        const unreadCount = await this.prisma.careMessage.count({
          where: {
            conversationId: conv.id,
            OR: [{ senderUserId: null }, { senderUserId: { not: userId } }],
            ...(cursor
              ? {
                  OR: [
                    { createdAt: { gt: cursor.lastReadAt } },
                    ...(cursor.lastReadMessageId
                      ? [
                          {
                            createdAt: cursor.lastReadAt,
                            id: { gt: cursor.lastReadMessageId },
                          },
                        ]
                      : []),
                  ],
                }
              : {}),
          },
        });

        result.set(conv.contractId, {
          conversationId: conv.id,
          lastMessageAt: conv.lastMessageAt,
          lastMessagePreview: conv.lastMessagePreview,
          unreadCount,
        });
      }),
    );

    return result;
  }

  async createOfflineNotification(params: {
    userId: string;
    title: string;
    content: string;
    contractId: string;
  }) {
    const existing = await this.prisma.notification.findFirst({
      where: {
        userId: params.userId,
        type: 'CARE_MESSAGE_RECEIVED',
        referenceId: params.contractId,
        isRead: false,
      },
      select: { id: true },
    });

    if (existing) {
      return this.prisma.notification.update({
        where: { id: existing.id },
        data: {
          title: params.title,
          content: params.content,
          createdAt: new Date(),
        },
      });
    }

    return this.prisma.notification.create({
      data: {
        userId: params.userId,
        title: params.title,
        content: params.content,
        type: 'CARE_MESSAGE_RECEIVED',
        referenceId: params.contractId,
      },
    });
  }
}
