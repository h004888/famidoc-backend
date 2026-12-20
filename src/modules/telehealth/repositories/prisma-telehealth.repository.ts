import { Injectable } from '@nestjs/common';
import {
  EncounterParticipantAttendance,
  EncounterStatus,
  EncounterType,
  TelehealthMessage,
  TelehealthSession,
} from '@prisma/client';
import { PrismaService } from '../../../core/database/prisma.service';
import {
  CONSULT_NOTE_INCLUDE,
  ConsultNoteContent,
  ConsultNoteRecord,
  ITelehealthRepository,
  TELEHEALTH_ENCOUNTER_INCLUDE,
  TelehealthEncounterRecord,
} from './interfaces/telehealth.repository.interface';

@Injectable()
export class PrismaTelehealthRepository implements ITelehealthRepository {
  constructor(private readonly prisma: PrismaService) {}

  findEncounterForTelehealth(
    encounterId: string,
  ): Promise<TelehealthEncounterRecord | null> {
    return this.prisma.encounter.findUnique({
      where: { id: encounterId },
      include: TELEHEALTH_ENCOUNTER_INCLUDE,
    });
  }

  /**
   * Khởi tạo phiên theo kiểu atomic: INSERT ... ON CONFLICT DO NOTHING rồi chỉ điền
   * các mốc thời gian còn trống. Hai request đồng thời (bác sĩ + gia đình, hoặc
   * token + chat) không còn gây lỗi P2002 trên `encounter_id` / `room_sid`.
   */
  async upsertSessionAndStartEncounter(params: {
    encounterId: string;
    roomSid: string;
    startedAt?: Date | null;
    shouldStartEncounter: boolean;
    actorRole?: string;
    joinedAt?: Date;
  }): Promise<TelehealthSession> {
    const joinTimestamp = params.joinedAt ?? params.startedAt ?? new Date();

    return this.prisma.$transaction(async (tx) => {
      await tx.telehealthSession.createMany({
        data: [
          {
            encounterId: params.encounterId,
            roomSid: params.roomSid,
            startedAt: params.startedAt ?? null,
          },
        ],
        skipDuplicates: true,
      });

      if (params.startedAt) {
        await tx.telehealthSession.updateMany({
          where: { encounterId: params.encounterId, startedAt: null },
          data: { startedAt: params.startedAt },
        });
      }
      if (params.actorRole === 'DOCTOR') {
        await tx.telehealthSession.updateMany({
          where: { encounterId: params.encounterId, doctorJoinedAt: null },
          data: { doctorJoinedAt: joinTimestamp },
        });
      } else if (params.actorRole === 'FAMILY_REP') {
        await tx.telehealthSession.updateMany({
          where: { encounterId: params.encounterId, familyJoinedAt: null },
          data: { familyJoinedAt: joinTimestamp },
        });
      }

      if (params.shouldStartEncounter) {
        await tx.encounter.updateMany({
          where: {
            id: params.encounterId,
            encounterStatus: EncounterStatus.CONFIRMED,
          },
          data: {
            encounterStatus: EncounterStatus.IN_PROGRESS,
          },
        });
      }

      return tx.telehealthSession.findUniqueOrThrow({
        where: { encounterId: params.encounterId },
      });
    });
  }

  updateSessionTelemetry(params: {
    sessionId: string;
    networkQualityScore?: string;
    isFallbackChat?: boolean;
  }): Promise<TelehealthSession> {
    return this.prisma.telehealthSession.update({
      where: { id: params.sessionId },
      data: {
        ...(params.networkQualityScore !== undefined
          ? { networkQualityScore: params.networkQualityScore }
          : {}),
        ...(params.isFallbackChat !== undefined
          ? { isFallbackChat: params.isFallbackChat }
          : {}),
      },
    });
  }

  async findStaleInProgressTelehealthIds(
    startedBefore: Date,
  ): Promise<string[]> {
    const rows = await this.prisma.encounter.findMany({
      where: {
        encounterType: EncounterType.TELEHEALTH,
        encounterStatus: EncounterStatus.IN_PROGRESS,
        telehealthSession: { is: { startedAt: { lte: startedBefore } } },
      },
      select: { id: true },
      take: 100,
    });
    return rows.map((row) => row.id);
  }

  async endSessionIdempotent(params: {
    sessionId: string;
    endedAt: Date;
    durationSeconds: number;
    closedByRole?: string;
    transitionToWrapUp?: boolean;
  }): Promise<TelehealthSession> {
    return this.prisma.$transaction(async (tx) => {
      await tx.telehealthSession.updateMany({
        where: {
          id: params.sessionId,
          endedAt: null,
        },
        data: {
          endedAt: params.endedAt,
          durationSeconds: params.durationSeconds,
          ...(params.closedByRole ? { closedByRole: params.closedByRole } : {}),
        },
      });

      const session = await tx.telehealthSession.findUniqueOrThrow({
        where: { id: params.sessionId },
      });

      if (params.transitionToWrapUp) {
        await tx.encounter.updateMany({
          where: {
            id: session.encounterId,
            encounterStatus: {
              in: [EncounterStatus.CONFIRMED, EncounterStatus.IN_PROGRESS],
            },
          },
          data: {
            encounterStatus: EncounterStatus.WRAP_UP,
          },
        });
      }

      return session;
    });
  }

  findSessionByRoomSid(roomSid: string): Promise<TelehealthSession | null> {
    return this.prisma.telehealthSession.findUnique({
      where: { roomSid },
    });
  }

  async ensureSessionStartedByRoomSid(
    roomSid: string,
    startedAt: Date,
  ): Promise<TelehealthSession | null> {
    await this.prisma.telehealthSession.updateMany({
      where: {
        roomSid,
        startedAt: null,
      },
      data: {
        startedAt,
      },
    });
    return this.findSessionByRoomSid(roomSid);
  }

  async listMessages(
    sessionId: string,
    afterMessageId?: string,
  ): Promise<TelehealthMessage[]> {
    if (afterMessageId) {
      const anchor = await this.prisma.telehealthMessage.findFirst({
        where: { id: afterMessageId, sessionId },
        select: { createdAt: true },
      });
      if (anchor) {
        return this.prisma.telehealthMessage.findMany({
          where: {
            sessionId,
            createdAt: { gt: anchor.createdAt },
          },
          orderBy: { createdAt: 'asc' },
        });
      }
    }

    return this.prisma.telehealthMessage.findMany({
      where: { sessionId },
      orderBy: { createdAt: 'asc' },
    });
  }

  createMessage(data: {
    sessionId: string;
    senderUserId: string;
    senderRole: string;
    senderName: string;
    content?: string | null;
    attachmentKey?: string | null;
    attachmentName?: string | null;
    attachmentMimeType?: string | null;
    attachmentSizeBytes?: number | null;
  }): Promise<TelehealthMessage> {
    return this.prisma.telehealthMessage.create({ data });
  }

  findMessageById(messageId: string): Promise<TelehealthMessage | null> {
    return this.prisma.telehealthMessage.findUnique({
      where: { id: messageId },
    });
  }

  listConsultNotes(encounterId: string): Promise<ConsultNoteRecord[]> {
    return this.prisma.telehealthConsultNote.findMany({
      where: { encounterId },
      include: CONSULT_NOTE_INCLUDE,
      orderBy: { createdAt: 'asc' },
    });
  }

  upsertConsultNote(params: {
    encounterId: string;
    patientId: string;
    authorUserId: string;
    content: ConsultNoteContent;
    share: boolean;
  }): Promise<ConsultNoteRecord> {
    const data = {
      ...params.content,
      authorUserId: params.authorUserId,
      ...(params.share ? { sharedAt: new Date() } : {}),
    };
    return this.prisma.telehealthConsultNote.upsert({
      where: {
        encounterId_patientId: {
          encounterId: params.encounterId,
          patientId: params.patientId,
        },
      },
      create: {
        encounterId: params.encounterId,
        patientId: params.patientId,
        ...data,
        conditionSummary: data.conditionSummary ?? '',
      },
      update: data,
      include: CONSULT_NOTE_INCLUDE,
    });
  }

  async shareConsultNotes(
    encounterId: string,
    sharedAt: Date,
  ): Promise<number> {
    const result = await this.prisma.telehealthConsultNote.updateMany({
      where: { encounterId, sharedAt: null },
      data: { sharedAt },
    });
    return result.count;
  }

  listSharedConsultNotesForFamily(params: {
    familyId: string;
    patientId?: string;
    encounterId?: string;
    contractId?: string;
    take: number;
  }): Promise<ConsultNoteRecord[]> {
    return this.prisma.telehealthConsultNote.findMany({
      where: {
        sharedAt: { not: null },
        patient: { familyId: params.familyId },
        ...(params.patientId ? { patientId: params.patientId } : {}),
        ...(params.encounterId ? { encounterId: params.encounterId } : {}),
        ...(params.contractId
          ? { encounter: { contractId: params.contractId } }
          : {}),
      },
      include: CONSULT_NOTE_INCLUDE,
      orderBy: { sharedAt: 'desc' },
      take: params.take,
    });
  }

  async findContractMemberPatients(contractId: string) {
    const members = await this.prisma.contractMember.findMany({
      where: { contractId, patient: { status: 'ACTIVE' } },
      select: {
        patient: {
          select: {
            id: true,
            fullName: true,
            familyId: true,
            dateOfBirth: true,
            gender: true,
            relationshipToHead: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    return members.map((m) => m.patient);
  }

  async completeTelehealthEncounter(params: {
    encounterId: string;
    completedAt: Date;
    attendedPatientIds: string[];
    notifyUserId: string;
    notificationContent: string;
  }): Promise<{ id: string; encounterStatus: string }> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.encounter.updateMany({
        where: {
          id: params.encounterId,
          encounterStatus: {
            in: [
              EncounterStatus.CONFIRMED,
              EncounterStatus.IN_PROGRESS,
              EncounterStatus.WRAP_UP,
            ],
          },
        },
        data: {
          encounterStatus: EncounterStatus.COMPLETED,
          doctorCompletedAt: params.completedAt,
        },
      });

      if (updated.count > 0) {
        for (const patientId of params.attendedPatientIds) {
          await tx.encounterParticipant.upsert({
            where: {
              encounterId_patientId: {
                encounterId: params.encounterId,
                patientId,
              },
            },
            create: {
              encounterId: params.encounterId,
              patientId,
              attendanceStatus: EncounterParticipantAttendance.EXAMINED,
            },
            update: {
              attendanceStatus: EncounterParticipantAttendance.EXAMINED,
            },
          });
        }

        await tx.telehealthConsultNote.updateMany({
          where: { encounterId: params.encounterId, sharedAt: null },
          data: { sharedAt: params.completedAt },
        });

        await tx.notification.create({
          data: {
            userId: params.notifyUserId,
            title: 'Buổi Tư vấn Video đã hoàn tất',
            content: params.notificationContent,
            // Loại riêng cho ca Video → frontend dẫn thẳng tới "Lời dặn của bác sĩ".
            type: 'TELEHEALTH_ENCOUNTER_COMPLETED',
            referenceId: params.encounterId,
          },
        });
      }

      return tx.encounter.findUniqueOrThrow({
        where: { id: params.encounterId },
        select: { id: true, encounterStatus: true },
      });
    });
  }

  getClinicalSnapshotForPatients(patientIds: string[]) {
    return this.prisma.patient.findMany({
      where: { id: { in: patientIds } },
      select: {
        id: true,
        fullName: true,
        dateOfBirth: true,
        gender: true,
        relationshipToHead: true,
        bloodType: true,
        heightCm: true,
        weightKg: true,
        allergies: {
          select: { allergenName: true, allergenType: true, severity: true },
        },
        chronicConditions: {
          select: {
            conditionName: true,
            icd10Code: true,
            clinicalStatus: true,
          },
        },
        vitalSigns: {
          select: {
            systolicBp: true,
            diastolicBp: true,
            heartRate: true,
            spo2: true,
            temperature: true,
            bloodGlucose: true,
            recordedAt: true,
          },
          orderBy: { recordedAt: 'desc' },
          take: 1,
        },
      },
    });
  }

  async createNotification(data: {
    userId: string;
    title: string;
    content: string;
    type: string;
    referenceId?: string;
  }): Promise<void> {
    await this.prisma.notification.create({ data });
  }
}
