import { Prisma } from '@prisma/client';

export const FACILITY_OVERSIGHT_REPOSITORY = Symbol('FACILITY_OVERSIGHT_REPOSITORY');

/**
 * TẦNG A – VẬN HÀNH: chỉ các trường lịch/trạng thái/đếm.
 * KHÔNG chọn bất kỳ trường lâm sàng nào (chẩn đoán, nội dung đơn thuốc, ghi chú, đánh giá chữ).
 */
export const OPERATIONAL_ENCOUNTER_SELECT = {
  id: true,
  encounterType: true,
  category: true,
  encounterStatus: true,
  scheduledDate: true,
  scheduledTime: true,
  slotWindow: true,
  doctorCompletedAt: true,
  recordOverdueAt: true,
  lateCompletionReason: true,
  cancelReason: true,
  doctor: { select: { id: true, doctorName: true, academicTitle: true, facilityId: true } },
  contract: {
    select: {
      id: true,
      contractNumber: true,
      facilityId: true,
      familyUnit: { select: { representativeUser: { select: { fullName: true } } } },
    },
  },
  participants: { select: { patient: { select: { id: true, fullName: true } } } },
  doctorReview: { select: { ratingStars: true } },
  complaints: { select: { id: true, complaintCode: true, status: true } },
  clinicalEmrs: { select: { _count: { select: { prescriptions: true } } } },
  _count: { select: { consultNotes: true } },
} satisfies Prisma.EncounterSelect;

export type OperationalEncounterRecord = Prisma.EncounterGetPayload<{
  select: typeof OPERATIONAL_ENCOUNTER_SELECT;
}>;

/**
 * TẦNG B – CHUYÊN MÔN: tối thiểu cần cho kiểm tra chất lượng.
 * Không lấy tiền sử cá nhân/gia đình, môi trường sống, ghi chú nháp chưa chia sẻ.
 */
export const CLINICAL_ENCOUNTER_SELECT = {
  clinicalEmrs: {
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      patient: { select: { id: true, fullName: true } },
      chiefComplaint: true,
      clinicalFindings: true,
      icd10Code: true,
      icd10Diagnosis: true,
      treatmentPlan: true,
      selfCareNotes: true,
      followUpDate: true,
      isFinalized: true,
      finalizedAt: true,
      diagnoses: {
        orderBy: { lineNumber: 'asc' },
        select: { icd10Code: true, nameSnapshot: true, isPrimary: true },
      },
      vitalSigns: {
        select: {
          systolicBp: true,
          diastolicBp: true,
          heartRate: true,
          temperature: true,
          spo2: true,
          respiratoryRate: true,
          bloodGlucose: true,
          isAbnormalAlert: true,
          recordedAt: true,
        },
      },
      prescriptions: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          prescriptionCode: true,
          prescribedDate: true,
          status: true,
          instructions: true,
          details: {
            orderBy: { lineNumber: 'asc' },
            select: {
              medicationName: true,
              activeIngredient: true,
              strength: true,
              administrationRoute: true,
              dosage: true,
              quantity: true,
              unit: true,
              frequency: true,
              durationDays: true,
            },
          },
        },
      },
    },
  },
  consultNotes: {
    where: { sharedAt: { not: null } },
    orderBy: { sharedAt: 'asc' },
    select: {
      patient: { select: { id: true, fullName: true } },
      conditionSummary: true,
      medicationAdvice: true,
      dietAdvice: true,
      exerciseAdvice: true,
      warningSigns: true,
      followUpAdvice: true,
      sharedAt: true,
    },
  },
} satisfies Prisma.EncounterSelect;

export type ClinicalEncounterRecord = Prisma.EncounterGetPayload<{
  select: typeof CLINICAL_ENCOUNTER_SELECT;
}>;

/**
 * CHI TIẾT ĐẦY ĐỦ CA KHÁM CHO CSYT: vận hành + diễn biến + bối cảnh + bệnh án SOAP + đánh giá.
 */
export const ENCOUNTER_DETAIL_SELECT = {
  id: true,
  encounterType: true,
  category: true,
  visitScope: true,
  encounterStatus: true,
  scheduledDate: true,
  scheduledTime: true,
  slotWindow: true,
  rescheduleCount: true,
  confirmedAt: true,
  onTheWayAt: true,
  arrivedAt: true,
  familyConfirmedArrivalAt: true,
  doctorCompletedAt: true,
  recordOverdueAt: true,
  lateCompletionReason: true,
  cancelReason: true,
  quickTags: true,
  doctor: { select: { id: true, doctorName: true, academicTitle: true, facilityId: true } },
  contract: {
    select: {
      id: true,
      contractNumber: true,
      facilityId: true,
      familyUnit: { select: { representativeUser: { select: { fullName: true } } } },
    },
  },
  participants: {
    select: {
      attendanceStatus: true,
      absenceReason: true,
      patient: { select: { id: true, fullName: true } },
    },
  },
  telehealthSession: {
    select: {
      startedAt: true,
      endedAt: true,
      durationSeconds: true,
      networkQualityScore: true,
      isFallbackChat: true,
      doctorJoinedAt: true,
      familyJoinedAt: true,
    },
  },
  homeEnvironment: {
    select: {
      visitAddress: true,
      primaryInformantName: true,
      housingNotes: true,
      fallRisk: true,
      waterSource: true,
      smokingInHouse: true,
      pets: true,
      notes: true,
    },
  },
  doctorReview: {
    select: {
      ratingStars: true,
      reviewComment: true,
      createdAt: true,
    },
  },
  complaints: { select: { id: true, complaintCode: true, status: true } },
  clinicalEmrs: {
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      patient: { select: { id: true, fullName: true } },
      chiefComplaint: true,
      anamnesis: true,
      informantName: true,
      informantRelation: true,
      generalExam: true,
      clinicalFindings: true,
      icd10Code: true,
      icd10Diagnosis: true,
      treatmentPlan: true,
      selfCareNotes: true,
      progression: true,
      patientAdherenceStatus: true,
      patientAdherenceNote: true,
      followUpDate: true,
      isFinalized: true,
      finalizedAt: true,
      diagnoses: {
        orderBy: { lineNumber: 'asc' },
        select: { icd10Code: true, nameSnapshot: true, isPrimary: true },
      },
      vitalSigns: {
        select: {
          systolicBp: true,
          diastolicBp: true,
          heartRate: true,
          temperature: true,
          spo2: true,
          respiratoryRate: true,
          weightKg: true,
          heightCm: true,
          bloodGlucose: true,
          glucoseContext: true,
          isAbnormalAlert: true,
          recordedAt: true,
        },
      },
      homeMedications: {
        orderBy: { lineNumber: 'asc' },
        select: {
          id: true,
          medicationName: true,
          source: true,
          assessment: true,
          notes: true,
        },
      },
      referralOrder: {
        select: {
          id: true,
          referralCode: true,
          targetFacilityName: true,
          reasonForReferral: true,
          clinicalSummary: true,
          transportationMethod: true,
          status: true,
          patientProgress: true,
          issuedAt: true,
        },
      },
      prescriptions: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          prescriptionCode: true,
          prescribedDate: true,
          status: true,
          instructions: true,
          details: {
            orderBy: { lineNumber: 'asc' },
            select: {
              medicationName: true,
              activeIngredient: true,
              strength: true,
              administrationRoute: true,
              dosage: true,
              quantity: true,
              unit: true,
              frequency: true,
              durationDays: true,
            },
          },
        },
      },
    },
  },
  consultNotes: {
    where: { sharedAt: { not: null } },
    orderBy: { sharedAt: 'asc' },
    select: {
      patient: { select: { id: true, fullName: true } },
      conditionSummary: true,
      medicationAdvice: true,
      dietAdvice: true,
      exerciseAdvice: true,
      warningSigns: true,
      followUpAdvice: true,
      sharedAt: true,
    },
  },
} satisfies Prisma.EncounterSelect;

export type EncounterDetailRecord = Prisma.EncounterGetPayload<{
  select: typeof ENCOUNTER_DETAIL_SELECT;
}>;

export interface EncounterFilter {
  facilityId: string;
  doctorId?: string;
  type?: Prisma.EncounterWhereInput['encounterType'];
  status?: Prisma.EncounterWhereInput['encounterStatus'];
  from?: Date;
  to?: Date;
}

export interface DoctorActivityCounts {
  byStatus: Array<{ encounterType: string; encounterStatus: string; count: number }>;
  lateRecords: number;
  overdueRecords: number;
  ratingAverage: number | null;
  ratingCount: number;
  complaintsTotal: number;
  complaintsOpen: number;
  prescriptions: number;
}

export interface ClinicalAuditEntry {
  actorUserId: string;
  encounterId: string;
  clientIp: string;
  userAgent?: string;
  details: Prisma.InputJsonValue;
}

export interface IFacilityOversightRepository {
  findFacilityIdByUserId(userId: string): Promise<string | null>;
  hasOperationalStaffingContract(facilityId: string): Promise<boolean>;
  listDoctors(facilityId: string): Promise<Array<{ id: string; doctorName: string; academicTitle: string | null }>>;
  findDoctorInFacility(
    doctorId: string,
    facilityId: string,
  ): Promise<{ id: string; doctorName: string; academicTitle: string | null } | null>;
  listEncounters(
    filter: EncounterFilter,
    skip: number,
    take: number,
  ): Promise<[OperationalEncounterRecord[], number]>;
  doctorActivityCounts(filter: EncounterFilter & { doctorId: string }): Promise<DoctorActivityCounts>;
  findOperationalEncounter(encounterId: string): Promise<OperationalEncounterRecord | null>;
  findEncounterDetail(encounterId: string): Promise<EncounterDetailRecord | null>;
  findClinicalRecord(encounterId: string): Promise<ClinicalEncounterRecord | null>;
  writeClinicalAudit(entry: ClinicalAuditEntry): Promise<void>;
  listClinicalAccessLog(
    encounterId: string,
    facilityUserId: string,
  ): Promise<Array<{ timestamp: Date; details: Prisma.JsonValue }>>;
}
