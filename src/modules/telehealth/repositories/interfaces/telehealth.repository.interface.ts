import {
  Prisma,
  TelehealthConsultNote,
  TelehealthMessage,
  TelehealthSession,
} from '@prisma/client';

export const TELEHEALTH_ENCOUNTER_INCLUDE = {
  contract: {
    include: {
      familyUnit: {
        include: {
          representativeUser: { select: { id: true, fullName: true, email: true } },
        },
      },
    },
  },
  doctor: {
    include: {
      user: true,
    },
  },
  participants: {
    include: {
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
  },
  telehealthSession: true,
} as const;

export type TelehealthEncounterRecord = Prisma.EncounterGetPayload<{
  include: typeof TELEHEALTH_ENCOUNTER_INCLUDE;
}>;

export const CONSULT_NOTE_INCLUDE = {
  patient: { select: { id: true, fullName: true, relationshipToHead: true } },
  encounter: {
    select: {
      id: true,
      encounterType: true,
      encounterStatus: true,
      scheduledDate: true,
      scheduledTime: true,
      doctor: {
        select: {
          id: true,
          user: { select: { fullName: true } },
        },
      },
    },
  },
} as const;

export type ConsultNoteRecord = Prisma.TelehealthConsultNoteGetPayload<{
  include: typeof CONSULT_NOTE_INCLUDE;
}>;

export interface ConsultNoteContent {
  conditionSummary?: string;
  medicationAdvice?: string | null;
  dietAdvice?: string | null;
  exerciseAdvice?: string | null;
  warningSigns?: string | null;
  followUpAdvice?: string | null;
}

export const TELEHEALTH_REPOSITORY_TOKEN = Symbol('ITelehealthRepository');

export interface ITelehealthRepository {
  findEncounterForTelehealth(
    encounterId: string,
  ): Promise<TelehealthEncounterRecord | null>;
  upsertSessionAndStartEncounter(params: {
    encounterId: string;
    roomSid: string;
    startedAt?: Date | null;
    shouldStartEncounter: boolean;
    actorRole?: string;
    joinedAt?: Date;
  }): Promise<TelehealthSession>;
  updateSessionTelemetry(params: {
    sessionId: string;
    networkQualityScore?: string;
    isFallbackChat?: boolean;
  }): Promise<TelehealthSession>;
  endSessionIdempotent(params: {
    sessionId: string;
    endedAt: Date;
    durationSeconds: number;
    closedByRole?: string;
    transitionToWrapUp?: boolean;
  }): Promise<TelehealthSession>;
  findSessionByRoomSid(roomSid: string): Promise<TelehealthSession | null>;
  /** Ca Video vẫn IN_PROGRESS dù phiên đã bắt đầu trước `startedBefore` (ứng viên tự đóng). */
  findStaleInProgressTelehealthIds(startedBefore: Date): Promise<string[]>;
  ensureSessionStartedByRoomSid(
    roomSid: string,
    startedAt: Date,
  ): Promise<TelehealthSession | null>;
  listMessages(
    sessionId: string,
    afterMessageId?: string,
  ): Promise<TelehealthMessage[]>;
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
  }): Promise<TelehealthMessage>;
  findMessageById(messageId: string): Promise<TelehealthMessage | null>;

  // --- Ghi chú tư vấn của bác sĩ ---
  listConsultNotes(encounterId: string): Promise<ConsultNoteRecord[]>;
  upsertConsultNote(params: {
    encounterId: string;
    patientId: string;
    authorUserId: string;
    content: ConsultNoteContent;
    share: boolean;
  }): Promise<ConsultNoteRecord>;
  shareConsultNotes(encounterId: string, sharedAt: Date): Promise<number>;
  listSharedConsultNotesForFamily(params: {
    familyId: string;
    patientId?: string;
    encounterId?: string;
    contractId?: string;
    take: number;
  }): Promise<ConsultNoteRecord[]>;

  // --- Hoàn tất ca Video & snapshot ---
  findContractMemberPatients(contractId: string): Promise<
    Array<{
      id: string;
      fullName: string;
      familyId: string;
      dateOfBirth: Date | null;
      gender: string | null;
      relationshipToHead: string;
    }>
  >;
  completeTelehealthEncounter(params: {
    encounterId: string;
    completedAt: Date;
    attendedPatientIds: string[];
    notifyUserId: string;
    notificationContent: string;
  }): Promise<{ id: string; encounterStatus: string }>;
  getClinicalSnapshotForPatients(patientIds: string[]): Promise<
    Array<{
      id: string;
      fullName: string;
      dateOfBirth: Date | null;
      gender: string | null;
      relationshipToHead: string;
      bloodType: string | null;
      heightCm: Prisma.Decimal | null;
      weightKg: Prisma.Decimal | null;
      allergies: Array<{
        allergenName: string;
        allergenType: string;
        severity: string;
      }>;
      chronicConditions: Array<{
        conditionName: string;
        icd10Code: string | null;
        clinicalStatus: string;
      }>;
      vitalSigns: Array<{
        systolicBp: number | null;
        diastolicBp: number | null;
        heartRate: number | null;
        spo2: number | null;
        temperature: Prisma.Decimal | null;
        bloodGlucose: Prisma.Decimal | null;
        recordedAt: Date;
      }>;
    }>
  >;
  createNotification(data: {
    userId: string;
    title: string;
    content: string;
    type: string;
    referenceId?: string;
  }): Promise<void>;
}

export type { TelehealthConsultNote };
