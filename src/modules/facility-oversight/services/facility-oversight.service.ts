import {
  BadRequestException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EncounterStatus, EncounterType } from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import { AuthErrorCode } from '../../../core/constants/error-codes.constant';
import { stripScheduleMetaPrefix } from '../../encounters/utils/encounter-schedule-meta.util';
import type {
  ClinicalAccessDto,
  DoctorActivityQuery,
  FacilityEncountersQuery,
} from '../dto/facility-oversight.dto';
import {
  FACILITY_OVERSIGHT_REPOSITORY,
  type ClinicalEncounterRecord,
  type EncounterDetailRecord,
  type EncounterFilter,
  type IFacilityOversightRepository,
  type OperationalEncounterRecord,
} from '../repositories/facility-oversight.repository.interface';

/** Lý do kiểm tra chất lượng tối thiểu khi ca không có khiếu nại đang mở. */
export const MIN_AUDIT_REASON_LENGTH = 20;

const OPEN_COMPLAINT = new Set(['SUBMITTED', 'INVESTIGATING']);
const ENDED_CONTRACT_STATUSES = new Set<string>(['EXPIRED', 'CANCELLED', 'TERMINATED']);
const UPCOMING_STATUSES = new Set<string>([
  EncounterStatus.REQUESTED,
  EncounterStatus.CONFIRMED,
  EncounterStatus.ON_THE_WAY,
  EncounterStatus.ARRIVED,
  EncounterStatus.IN_PROGRESS,
  EncounterStatus.PENDING_RECORD,
  EncounterStatus.WRAP_UP,
]);

export type RecordState = 'ON_TIME' | 'LATE' | 'OVERDUE' | null;
export type ClinicalAccessBasis = 'OPEN_COMPLAINT' | 'QUALITY_AUDIT' | 'AUTO_FACILITY_OVERSIGHT';

export interface RequestMeta {
  clientIp: string;
  userAgent?: string;
}

function parseDate(value?: string): Date | undefined {
  if (!value) return undefined;
  const [y, m, d] = value.slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) throw new BadRequestException('Ngày không hợp lệ (YYYY-MM-DD).');
  return new Date(Date.UTC(y, m - 1, d));
}

function dateOnly(value: Date) {
  return value.toISOString().slice(0, 10);
}

function timeOnly(value: Date) {
  return value.toISOString().slice(11, 16);
}

/** Hồ sơ hoàn tất đúng hạn / nộp trễ / quá hạn chưa nộp. */
export function getRecordState(
  enc: Pick<OperationalEncounterRecord, 'doctorCompletedAt' | 'recordOverdueAt'>,
): RecordState {
  if (enc.recordOverdueAt) return enc.doctorCompletedAt ? 'LATE' : 'OVERDUE';
  return enc.doctorCompletedAt ? 'ON_TIME' : null;
}

/** Ánh xạ tầng A – chỉ thông tin vận hành, không có nội dung lâm sàng. */
export function toOperationalItem(enc: OperationalEncounterRecord) {
  const complaints = enc.complaints.map((c) => ({
    id: c.id,
    complaintCode: c.complaintCode,
    status: c.status,
  }));
  return {
    id: enc.id,
    encounterType: enc.encounterType,
    category: enc.category,
    encounterStatus: enc.encounterStatus,
    scheduledDate: dateOnly(enc.scheduledDate),
    scheduledTime: timeOnly(enc.scheduledTime),
    slotWindow: enc.slotWindow,
    doctor: {
      id: enc.doctor.id,
      doctorName: enc.doctor.doctorName,
      academicTitle: enc.doctor.academicTitle,
    },
    contract: { id: enc.contract.id, contractNumber: enc.contract.contractNumber },
    familyId: enc.contract.familyUnit?.id,
    familyRepresentative: enc.contract.familyUnit.representativeUser.fullName,
    patients: enc.participants.map((p) => ({ id: p.patient.id, fullName: p.patient.fullName })),
    doctorCompletedAt: enc.doctorCompletedAt?.toISOString() ?? null,
    recordState: getRecordState(enc),
    lateCompletionReason: enc.lateCompletionReason,
    cancelReason: stripScheduleMetaPrefix(enc.cancelReason),
    prescriptionCount: enc.clinicalEmrs.reduce((sum, emr) => sum + emr._count.prescriptions, 0),
    medicalRecordCount: enc.clinicalEmrs.length,
    consultNoteCount: enc._count.consultNotes,
    ratingStars: enc.doctorReview?.ratingStars ?? null,
    complaints,
    hasOpenComplaint: complaints.some((c) => OPEN_COMPLAINT.has(c.status)),
  };
}

function toClinical(record: ClinicalEncounterRecord) {
  return {
    medicalRecords: record.clinicalEmrs.map((emr) => ({
      id: emr.id,
      patient: emr.patient,
      chiefComplaint: emr.chiefComplaint,
      clinicalFindings: emr.clinicalFindings,
      primaryDiagnosis: { icd10Code: emr.icd10Code, name: emr.icd10Diagnosis },
      diagnoses: emr.diagnoses.map((d) => ({
        icd10Code: d.icd10Code,
        name: d.nameSnapshot,
        isPrimary: d.isPrimary,
      })),
      treatmentPlan: emr.treatmentPlan,
      selfCareNotes: emr.selfCareNotes,
      followUpDate: emr.followUpDate ? dateOnly(emr.followUpDate) : null,
      isFinalized: emr.isFinalized,
      finalizedAt: emr.finalizedAt?.toISOString() ?? null,
      vitalSigns: emr.vitalSigns.map((v) => ({
        systolicBp: v.systolicBp,
        diastolicBp: v.diastolicBp,
        heartRate: v.heartRate,
        temperature: v.temperature === null ? null : Number(v.temperature),
        spo2: v.spo2,
        respiratoryRate: v.respiratoryRate,
        bloodGlucose: v.bloodGlucose === null ? null : Number(v.bloodGlucose),
        isAbnormalAlert: v.isAbnormalAlert,
        recordedAt: v.recordedAt.toISOString(),
      })),
      prescriptions: emr.prescriptions.map((p) => ({
        id: p.id,
        prescriptionCode: p.prescriptionCode,
        prescribedDate: dateOnly(p.prescribedDate),
        status: p.status,
        instructions: p.instructions,
        items: p.details,
      })),
    })),
    consultNotes: record.consultNotes.map((n) => ({
      ...n,
      sharedAt: n.sharedAt?.toISOString() ?? null,
    })),
  };
}

function toDetailedClinicalRecords(record: EncounterDetailRecord) {
  return record.clinicalEmrs.map((emr) => ({
    id: emr.id,
    patient: emr.patient,
    chiefComplaint: emr.chiefComplaint,
    anamnesis: emr.anamnesis,
    informantName: emr.informantName,
    informantRelation: emr.informantRelation,
    generalExam: emr.generalExam,
    clinicalFindings: emr.clinicalFindings,
    primaryDiagnosis: { icd10Code: emr.icd10Code, name: emr.icd10Diagnosis },
    diagnoses: emr.diagnoses.map((d) => ({
      icd10Code: d.icd10Code,
      name: d.nameSnapshot,
      isPrimary: d.isPrimary,
    })),
    treatmentPlan: emr.treatmentPlan,
    selfCareNotes: emr.selfCareNotes,
    progression: emr.progression,
    patientAdherenceStatus: emr.patientAdherenceStatus,
    patientAdherenceNote: emr.patientAdherenceNote,
    followUpDate: emr.followUpDate ? dateOnly(emr.followUpDate) : null,
    isFinalized: emr.isFinalized,
    finalizedAt: emr.finalizedAt?.toISOString() ?? null,
    vitalSigns: emr.vitalSigns.map((v) => ({
      systolicBp: v.systolicBp,
      diastolicBp: v.diastolicBp,
      heartRate: v.heartRate,
      temperature: v.temperature === null ? null : Number(v.temperature),
      spo2: v.spo2,
      respiratoryRate: v.respiratoryRate,
      weightKg: v.weightKg === null ? null : Number(v.weightKg),
      heightCm: v.heightCm === null ? null : Number(v.heightCm),
      bloodGlucose: v.bloodGlucose === null ? null : Number(v.bloodGlucose),
      glucoseContext: v.glucoseContext,
      isAbnormalAlert: v.isAbnormalAlert,
      recordedAt: v.recordedAt.toISOString(),
    })),
    homeMedications: emr.homeMedications,
    referralOrder: emr.referralOrder
      ? {
          ...emr.referralOrder,
          issuedAt: emr.referralOrder.issuedAt.toISOString(),
        }
      : null,
    prescriptions: emr.prescriptions.map((p) => ({
      id: p.id,
      prescriptionCode: p.prescriptionCode,
      prescribedDate: dateOnly(p.prescribedDate),
      status: p.status,
      instructions: p.instructions,
      items: p.details,
    })),
  }));
}

@Injectable()
export class FacilityOversightService {
  constructor(
    @Inject(FACILITY_OVERSIGHT_REPOSITORY)
    private readonly repository: IFacilityOversightRepository,
  ) {}

  private async facilityIdOf(actor: AuthenticatedUser) {
    if (actor.role !== 'HEALTHCARE_FACILITY') {
      throw new ForbiddenException('Chỉ Cơ sở y tế được xem lịch sử khám của bác sĩ.');
    }
    const facilityId = await this.repository.findFacilityIdByUserId(actor.id);
    if (!facilityId) throw new NotFoundException('Không tìm thấy hồ sơ Cơ sở y tế.');
    const hasContract = await this.repository.hasOperationalStaffingContract(facilityId);
    if (!hasContract) {
      throw new BaseApiException({
        errorCode: AuthErrorCode.AUTH_FORBIDDEN,
        status: HttpStatus.FORBIDDEN,
        message: 'Cơ sở y tế chưa có hợp đồng B2B hiệu lực để truy cập phân hệ giám sát.',
      });
    }
    return facilityId;
  }

  /** Ca phải do bác sĩ của CSYT khám (hoặc thuộc hợp đồng của CSYT). */
  private async ownedEncounter(actor: AuthenticatedUser, encounterId: string) {
    const facilityId = await this.facilityIdOf(actor);
    const encounter = await this.repository.findOperationalEncounter(encounterId);
    if (!encounter) throw new NotFoundException('Không tìm thấy ca khám.');
    if (encounter.doctor.facilityId !== facilityId && encounter.contract.facilityId !== facilityId) {
      throw new ForbiddenException('Ca khám không thuộc Cơ sở y tế của bạn.');
    }
    if (
      encounter.contract?.contractStatus &&
      ENDED_CONTRACT_STATUSES.has(encounter.contract.contractStatus)
    ) {
      throw new ForbiddenException(
        'Hợp đồng y tế đã kết thúc, Cơ sở y tế không còn quyền truy cập hồ sơ bệnh án của ca khám này.',
      );
    }
    return encounter;
  }

  async filters(actor: AuthenticatedUser) {
    const facilityId = await this.facilityIdOf(actor);
    return { doctors: await this.repository.listDoctors(facilityId) };
  }

  async listEncounters(actor: AuthenticatedUser, query: FacilityEncountersQuery) {
    const facilityId = await this.facilityIdOf(actor);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const filter: EncounterFilter = {
      facilityId,
      doctorId: query.doctorId,
      type: query.type,
      status: query.status,
      from: parseDate(query.from),
      to: parseDate(query.to),
    };
    if (filter.from && filter.to && filter.from > filter.to) {
      throw new BadRequestException('Ngày bắt đầu phải trước ngày kết thúc.');
    }
    const [rows, total] = await this.repository.listEncounters(filter, (page - 1) * limit, limit);
    return { items: rows.map(toOperationalItem), total, page, limit };
  }

  async doctorActivity(actor: AuthenticatedUser, doctorId: string, query: DoctorActivityQuery) {
    const facilityId = await this.facilityIdOf(actor);
    const doctor = await this.repository.findDoctorInFacility(doctorId, facilityId);
    if (!doctor) throw new NotFoundException('Bác sĩ không thuộc Cơ sở y tế của bạn.');

    const filter = { facilityId, doctorId, from: parseDate(query.from), to: parseDate(query.to) };
    const [counts, [recent]] = await Promise.all([
      this.repository.doctorActivityCounts(filter),
      this.repository.listEncounters(filter, 0, 10),
    ]);

    const sum = (pred: (row: (typeof counts.byStatus)[number]) => boolean) =>
      counts.byStatus.filter(pred).reduce((total, row) => total + row.count, 0);
    const completedHome = sum(
      (r) => r.encounterStatus === 'COMPLETED' && r.encounterType === EncounterType.HOME_VISIT,
    );
    const completedVideo = sum(
      (r) => r.encounterStatus === 'COMPLETED' && r.encounterType === EncounterType.TELEHEALTH,
    );
    const completed = sum((r) => r.encounterStatus === 'COMPLETED');

    return {
      doctor,
      summary: {
        total: sum(() => true),
        completed,
        completedHomeVisit: completedHome,
        completedTelehealth: completedVideo,
        upcoming: sum((r) => UPCOMING_STATUSES.has(r.encounterStatus)),
        cancelled: sum((r) => r.encounterStatus === 'CANCELLED'),
        noShow: sum((r) => r.encounterStatus === 'NO_SHOW'),
        lateRecords: counts.lateRecords,
        overdueRecords: counts.overdueRecords,
        onTimeRecordRate: completed > 0 ? (completed - counts.lateRecords) / completed : null,
        ratingAverage: counts.ratingAverage,
        ratingCount: counts.ratingCount,
        complaintsTotal: counts.complaintsTotal,
        complaintsOpen: counts.complaintsOpen,
        prescriptions: counts.prescriptions,
      },
      recent: recent.map(toOperationalItem),
    };
  }

  /** Chi tiết đầy đủ một ca khám + tự động ghi audit log khi có hồ sơ chuyên môn. */
  async getEncounter(actor: AuthenticatedUser, encounterId: string, meta?: RequestMeta) {
    const facilityId = await this.facilityIdOf(actor);
    const encounter = await this.repository.findEncounterDetail(encounterId);
    if (!encounter) throw new NotFoundException('Không tìm thấy ca khám.');
    if (encounter.doctor.facilityId !== facilityId && encounter.contract.facilityId !== facilityId) {
      throw new ForbiddenException('Ca khám không thuộc Cơ sở y tế của bạn.');
    }
    if (
      encounter.contract?.contractStatus &&
      ENDED_CONTRACT_STATUSES.has(encounter.contract.contractStatus)
    ) {
      throw new ForbiddenException(
        'Hợp đồng y tế đã kết thúc, Cơ sở y tế không còn quyền truy cập hồ sơ bệnh án của ca khám này.',
      );
    }

    const complaints = encounter.complaints.map((c) => ({
      id: c.id,
      complaintCode: c.complaintCode,
      status: c.status,
    }));
    const openComplaints = complaints.filter((c) => OPEN_COMPLAINT.has(c.status));
    const hasClinicalContent = encounter.clinicalEmrs.length > 0 || encounter.consultNotes.length > 0;

    if (hasClinicalContent) {
      const basis: ClinicalAccessBasis = openComplaints.length ? 'OPEN_COMPLAINT' : 'AUTO_FACILITY_OVERSIGHT';
      await this.repository.writeClinicalAudit({
        actorUserId: actor.id,
        encounterId,
        clientIp: meta?.clientIp || 'unknown',
        userAgent: meta?.userAgent,
        details: {
          basis,
          doctorId: encounter.doctor.id,
          contractNumber: encounter.contract.contractNumber,
          complaintCodes: openComplaints.map((c) => c.complaintCode),
        },
      });
    }

    const accessLog = await this.repository.listClinicalAccessLog(encounterId, actor.id);

    return {
      id: encounter.id,
      encounterType: encounter.encounterType,
      category: encounter.category,
      visitScope: encounter.visitScope,
      encounterStatus: encounter.encounterStatus,
      scheduledDate: dateOnly(encounter.scheduledDate),
      scheduledTime: timeOnly(encounter.scheduledTime),
      slotWindow: encounter.slotWindow,
      rescheduleCount: encounter.rescheduleCount,
      quickTags: encounter.quickTags,
      doctor: {
        id: encounter.doctor.id,
        doctorName: encounter.doctor.doctorName,
        academicTitle: encounter.doctor.academicTitle,
      },
      contract: { id: encounter.contract.id, contractNumber: encounter.contract.contractNumber },
      familyId: encounter.contract.familyUnit?.id,
      familyRepresentative: encounter.contract.familyUnit.representativeUser.fullName,
      patients: encounter.participants.map((p) => ({
        id: p.patient.id,
        fullName: p.patient.fullName,
        attendanceStatus: p.attendanceStatus,
        absenceReason: p.absenceReason,
      })),
      timeline: {
        confirmedAt: encounter.confirmedAt?.toISOString() ?? null,
        onTheWayAt: encounter.onTheWayAt?.toISOString() ?? null,
        arrivedAt: encounter.arrivedAt?.toISOString() ?? null,
        familyConfirmedArrivalAt: encounter.familyConfirmedArrivalAt?.toISOString() ?? null,
        doctorCompletedAt: encounter.doctorCompletedAt?.toISOString() ?? null,
      },
      doctorCompletedAt: encounter.doctorCompletedAt?.toISOString() ?? null,
      recordState: getRecordState(encounter),
      lateCompletionReason: encounter.lateCompletionReason,
      cancelReason: stripScheduleMetaPrefix(encounter.cancelReason),
      telehealthSession: encounter.telehealthSession
        ? {
            startedAt: encounter.telehealthSession.startedAt?.toISOString() ?? null,
            endedAt: encounter.telehealthSession.endedAt?.toISOString() ?? null,
            durationSeconds: encounter.telehealthSession.durationSeconds,
            networkQualityScore: encounter.telehealthSession.networkQualityScore,
            isFallbackChat: encounter.telehealthSession.isFallbackChat,
            doctorJoinedAt: encounter.telehealthSession.doctorJoinedAt?.toISOString() ?? null,
            familyJoinedAt: encounter.telehealthSession.familyJoinedAt?.toISOString() ?? null,
          }
        : null,
      prescriptionCount: encounter.clinicalEmrs.reduce((sum, emr) => sum + emr.prescriptions.length, 0),
      medicalRecordCount: encounter.clinicalEmrs.length,
      consultNoteCount: encounter.consultNotes.length,
      ratingStars: encounter.doctorReview?.ratingStars ?? null,
      review: encounter.doctorReview
        ? {
            ratingStars: encounter.doctorReview.ratingStars,
            reviewComment: encounter.doctorReview.reviewComment,
            createdAt: encounter.doctorReview.createdAt.toISOString(),
          }
        : null,
      complaints,
      hasOpenComplaint: openComplaints.length > 0,
      medicalRecords: toDetailedClinicalRecords(encounter),
      consultNotes: encounter.consultNotes.map((n) => ({
        ...n,
        sharedAt: n.sharedAt?.toISOString() ?? null,
      })),
      clinicalAccess: {
        requiresReason: false,
        minReasonLength: MIN_AUDIT_REASON_LENGTH,
        history: accessLog.map((entry) => {
          const details = (entry.details ?? {}) as { basis?: string; reason?: string };
          return {
            accessedAt: entry.timestamp.toISOString(),
            basis: details.basis ?? null,
            reason: details.reason ?? null,
          };
        }),
      },
    };
  }

  /**
   * Tầng B: mở hồ sơ chuyên môn. Cho phép khi ca có khiếu nại đang mở,
   * hoặc CSYT nêu lý do kiểm tra chất lượng. Mọi lần mở đều ghi audit log.
   */
  async openClinicalRecord(
    actor: AuthenticatedUser,
    encounterId: string,
    dto: ClinicalAccessDto,
    meta: RequestMeta,
  ) {
    const encounter = await this.ownedEncounter(actor, encounterId);
    const item = toOperationalItem(encounter);
    const reason = dto.reason?.trim() ?? '';
    const openComplaints = item.complaints.filter((c) => OPEN_COMPLAINT.has(c.status));
    const basis: ClinicalAccessBasis = openComplaints.length ? 'OPEN_COMPLAINT' : 'QUALITY_AUDIT';

    if (basis === 'QUALITY_AUDIT' && reason.length < MIN_AUDIT_REASON_LENGTH) {
      throw new BadRequestException(
        `Vui lòng nêu lý do kiểm tra chất lượng (tối thiểu ${MIN_AUDIT_REASON_LENGTH} ký tự).`,
      );
    }

    const record = await this.repository.findClinicalRecord(encounterId);
    if (!record) throw new NotFoundException('Không tìm thấy ca khám.');

    await this.repository.writeClinicalAudit({
      actorUserId: actor.id,
      encounterId,
      clientIp: meta.clientIp || 'unknown',
      userAgent: meta.userAgent,
      details: {
        basis,
        ...(reason ? { reason } : {}),
        doctorId: item.doctor.id,
        contractNumber: item.contract.contractNumber,
        complaintCodes: openComplaints.map((c) => c.complaintCode),
      },
    });

    return { encounter: item, basis, ...toClinical(record) };
  }
}
