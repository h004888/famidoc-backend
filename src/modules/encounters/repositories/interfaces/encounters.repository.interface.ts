import {
  Encounter,
  EncounterRescheduleRequest,
  EncounterStatus,
  EncounterType,
  Prisma,
} from '@prisma/client';

// Chỉ chọn các trường công khai an toàn của User, tránh lộ passwordHash/failedLoginAttempts/lockedUntil.
export const SAFE_ENCOUNTER_USER_SELECT = {
  id: true,
  fullName: true,
  phone: true,
  email: true,
  avatarUrl: true,
  role: true,
  status: true,
} as const;

export const ENCOUNTER_INCLUDE = {
  contract: {
    include: {
      familyUnit: {
        include: { representativeUser: { select: SAFE_ENCOUNTER_USER_SELECT } },
      },
      facility: {
        include: { user: { select: SAFE_ENCOUNTER_USER_SELECT } },
      },
      doctor: {
        include: { user: { select: SAFE_ENCOUNTER_USER_SELECT } },
      },
      members: {
        include: { patient: true },
      },
      servicePackage: true,
    },
  },
  participants: {
    include: { patient: true },
  },
  rescheduleRequests: {
    orderBy: { createdAt: 'desc' },
    take: 25,
  },
  clinicalEmrs: {
    select: {
      id: true,
      patientId: true,
      isFinalized: true,
      icd10Code: true,
      icd10Diagnosis: true,
      prescriptions: {
        select: {
          id: true,
          prescriptionCode: true,
          status: true,
        },
      },
    },
  },
  doctor: {
    include: {
      user: { select: SAFE_ENCOUNTER_USER_SELECT },
      facility: true,
    },
  },
  telehealthSession: true,
} as const;

export const FAMILY_ENCOUNTER_INCLUDE = {
  ...ENCOUNTER_INCLUDE,
  doctorReview: {
    select: {
      id: true,
      ratingStars: true,
      reviewComment: true,
      createdAt: true,
    },
  },
  // Chỉ trả về lời dặn đã chia sẻ — gia đình không thấy bản nháp của bác sĩ.
  consultNotes: {
    where: { sharedAt: { not: null } },
    select: { patientId: true, sharedAt: true },
  },
} as const;

export const ADMIN_ENCOUNTER_DETAIL_INCLUDE =
  Prisma.validator<Prisma.EncounterInclude>()({
    contract: {
      include: {
        familyUnit: {
          include: { representativeUser: { select: SAFE_ENCOUNTER_USER_SELECT } },
        },
        facility: {
          select: {
            id: true,
            facilityName: true,
            address: true,
            hotline: true,
            facilityTier: true,
            contactEmail: true,
            user: { select: SAFE_ENCOUNTER_USER_SELECT },
          },
        },
        doctor: {
          include: { user: { select: SAFE_ENCOUNTER_USER_SELECT } },
        },
        members: {
          where: { patient: { status: 'ACTIVE' } },
          include: {
            patient: {
              select: {
                id: true,
                fullName: true,
                dateOfBirth: true,
                gender: true,
                relationshipToHead: true,
              },
            },
          },
        },
        servicePackage: true,
      },
    },
    participants: {
      include: {
        patient: {
          select: {
            id: true,
            fullName: true,
            dateOfBirth: true,
            gender: true,
            relationshipToHead: true,
          },
        },
      },
    },
    rescheduleRequests: {
      orderBy: { createdAt: 'desc' },
      take: 25,
    },
    telehealthSession: {
      include: {
        _count: {
          select: { messages: true },
        },
      },
    },
    consultNotes: {
      include: {
        patient: {
          select: {
            id: true,
            fullName: true,
            dateOfBirth: true,
            gender: true,
            relationshipToHead: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    },
    clinicalEmrs: {
      include: {
        patient: {
          select: {
            id: true,
            fullName: true,
            dateOfBirth: true,
            gender: true,
            relationshipToHead: true,
          },
        },
        diagnoses: {
          orderBy: [{ isPrimary: 'desc' }, { lineNumber: 'asc' }],
        },
        vitalSigns: {
          orderBy: { recordedAt: 'desc' },
        },
        homeMedications: {
          orderBy: { lineNumber: 'asc' },
        },
        referralOrder: true,
        prescriptions: {
          orderBy: { createdAt: 'desc' },
          include: {
            details: {
              orderBy: { lineNumber: 'asc' },
            },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    },
    doctor: {
      include: {
        user: { select: SAFE_ENCOUNTER_USER_SELECT },
        facility: {
          select: {
            id: true,
            facilityName: true,
            address: true,
            hotline: true,
            facilityTier: true,
            contactEmail: true,
          },
        },
        credentials: {
          select: {
            credentialType: true,
            certificateNumber: true,
            platformApproved: true,
            facilityVerified: true,
          },
        },
      },
    },
    doctorReview: {
      select: {
        id: true,
        ratingStars: true,
        reviewComment: true,
        createdAt: true,
      },
    },
  });

export type AdminEncounterDetailRecord = Prisma.EncounterGetPayload<{
  include: typeof ADMIN_ENCOUNTER_DETAIL_INCLUDE;
}>;

export type EncounterQueryOptions = {
  includeDoctorReview?: boolean;
};

export type EncounterDetail = Prisma.EncounterGetPayload<{
  include: typeof ENCOUNTER_INCLUDE;
}> & {
  doctorReview?: {
    id: string;
    ratingStars: number;
    reviewComment: string | null;
    createdAt: Date;
  } | null;
};

export const ENCOUNTERS_REPOSITORY_TOKEN = Symbol('IEncountersRepository');

export interface EncountersSession {
  findContract(id: string): Promise<Prisma.MedicalContractGetPayload<{
    include: {
      familyUnit: { include: { representativeUser: true } };
      facility: { include: { user: true } };
      doctor: { include: { user: true } };
      members: { include: { patient: true } };
      servicePackage: true;
    };
  }> | null>;

  isPatientInContract(patientId: string, contractId: string): Promise<boolean>;
  findFirstPatientOfFamily(
    familyId: string,
  ): Promise<{ id: string; fullName: string } | null>;
  findDoctorByUserId(
    userId: string,
  ): Promise<Prisma.DoctorGetPayload<{ include: { facility: true } }> | null>;
  findDoctorById(
    id: string,
  ): Promise<Prisma.DoctorGetPayload<{ include: { facility: true } }> | null>;
  findFacilityByUserId(
    userId: string,
  ): Promise<Prisma.HealthcareFacilityGetPayload<Record<string, never>> | null>;
  hasOperationalStaffingContract(facilityId: string): Promise<boolean>;

  createEncounter(
    data: Prisma.EncounterUncheckedCreateInput,
  ): Promise<Encounter>;
  findEncounter(
    id: string,
    options?: EncounterQueryOptions,
  ): Promise<EncounterDetail | null>;
  findAdminEncounterDetail?(
    id: string,
  ): Promise<AdminEncounterDetailRecord | null>;
  updateEncounter(
    id: string,
    data: Prisma.EncounterUncheckedUpdateInput,
  ): Promise<Encounter>;
  upsertParticipantAttendance?(
    encounterId: string,
    patientId: string,
    attendanceStatus: 'PLANNED' | 'PRESENT' | 'EXAMINED' | 'ABSENT',
    absenceReason?: string | null,
  ): Promise<unknown>;
  decrementContractQuota(
    contractId: string,
    type: EncounterType,
  ): Promise<void>;
  holdTelehealthQuota(contractId: string): Promise<void>;
  releaseTelehealthQuota(contractId: string): Promise<void>;
  commitHeldTelehealthQuota(contractId: string): Promise<void>;
  refundTelehealthQuota(contractId: string): Promise<void>;

  findDoctorOverlappingEncounters(
    doctorId: string,
    scheduledDate: Date,
    excludeEncounterId?: string,
    statuses?: EncounterStatus[],
  ): Promise<Encounter[]>;

  findPendingRescheduleRequestByEncounter(
    encounterId: string,
  ): Promise<EncounterRescheduleRequest | null>;
  findRescheduleRequestById(
    requestId: string,
  ): Promise<EncounterRescheduleRequest | null>;
  createRescheduleRequest(
    data: Prisma.EncounterRescheduleRequestUncheckedCreateInput,
  ): Promise<EncounterRescheduleRequest>;
  updateRescheduleRequest(
    id: string,
    data: Prisma.EncounterRescheduleRequestUncheckedUpdateInput,
  ): Promise<EncounterRescheduleRequest>;
  findPendingRescheduleRequests(
    where: Prisma.EncounterRescheduleRequestWhereInput,
  ): Promise<EncounterRescheduleRequest[]>;

  findEncounters(
    where: Prisma.EncounterWhereInput,
    skip?: number,
    take?: number,
    options?: EncounterQueryOptions,
  ): Promise<[EncounterDetail[], number]>;

  createNotification(
    data: Prisma.NotificationUncheckedCreateInput,
  ): Promise<void>;
  createNotifications(
    data: Prisma.NotificationUncheckedCreateInput[],
  ): Promise<void>;
  createAuditLog(
    actorId: string,
    action: string,
    resourceId: string,
  ): Promise<void>;
}

export interface IEncountersRepository {
  transaction<T>(work: (session: EncountersSession) => Promise<T>): Promise<T>;
}
