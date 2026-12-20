import {
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PatientDocumentType, type Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { writeBusinessAudit } from '../../../core/business/business-helpers';
import {
  EncounterRecordErrorCode,
  ValidationErrorCode,
  ValidationIssue,
} from '../../../core/constants/error-codes.constant';
import { PrismaService } from '../../../core/database/prisma.service';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import { StorageService } from '../../../core/services/storage.service';
import { validateUploadedDocumentFile } from '../../../core/validation/document-file.validator';
import type {
  SubmitReferralResultDto,
  UpdatePatientAdherenceDto,
  UpsertReferralOrderDto,
} from '../dtos/referral-and-adherence.dto';
import type { UploadBookDocumentDto } from '../dtos/share-prescription.dto';
import {
  assertHomeVisitArrivalConfirmed,
  isVisitDayReached,
  throwVisitNotStarted,
  throwVisitRecordLocked,
} from '../utils/visit-day.util';
import {
  activePrescribingDoctor,
  doctorVisitScope,
} from './prescriptions.service';
import {
  dateKeyset,
  dateTimeKeyset,
  decodeTimelineCursor,
  encounterKeyset,
  mergeTimelineEvents,
  type TimelineEvent,
} from './timeline.util';

const PAGE_SIZE = 12;
const VISIT_TITLE: Record<string, string> = {
  TELEHEALTH: 'Khám trực tuyến',
  HOME_VISIT: 'Khám tại nhà',
  FACILITY_VISIT: 'Khám tại cơ sở',
};

function canOpenEncounter(
  actor: AuthenticatedUser,
  doctorUserId: string,
  allowHandoverRead = false,
) {
  if (actor.role === 'DOCTOR') {
    return doctorUserId === actor.id || allowHandoverRead;
  }
  return true;
}

function buildFacilityScope(
  actor: AuthenticatedUser,
): Prisma.MedicalContractWhereInput {
  return { facility: { userId: actor.id } };
}

function combineEncounterDateTime(scheduledDate: Date, scheduledTime: Date) {
  return new Date(
    `${scheduledDate.toISOString().slice(0, 10)}T${scheduledTime.toISOString().slice(11, 19)}+07:00`,
  );
}

function visitEvent(
  actor: AuthenticatedUser,
  row: {
    id: string;
    encounterType: string;
    encounterStatus?: string;
    doctorCompletedAt?: Date | null;
    scheduledDate: Date;
    scheduledTime: Date;
    doctor: { doctorName: string; userId: string };
    contract?: {
      contractStatus: string;
      doctor?: { userId: string } | null;
    } | null;
    clinicalEmrs: {
      isFinalized: boolean;
      finalizedAt?: Date | null;
      icd10Diagnosis: string | null;
    }[];
    consultNotes?: {
      conditionSummary: string;
      sharedAt?: Date | null;
    }[];
  },
): TimelineEvent {
  const emr = row.clinicalEmrs[0];
  const consultNote = row.consultNotes?.[0];
  const isCompletedTelehealth =
    row.encounterType === 'TELEHEALTH' &&
    (row.encounterStatus === 'COMPLETED' || Boolean(row.doctorCompletedAt));
  const allowHandoverRead = Boolean(
    (emr?.isFinalized || isCompletedTelehealth) &&
      row.contract?.contractStatus === 'ACTIVE' &&
      row.contract?.doctor?.userId === actor.id,
  );
  return {
    id: row.id,
    type: 'VISIT',
    occurredAt:
      emr?.isFinalized && emr.finalizedAt
        ? emr.finalizedAt
        : isCompletedTelehealth
          ? (row.doctorCompletedAt ??
            consultNote?.sharedAt ??
            combineEncounterDateTime(row.scheduledDate, row.scheduledTime))
          : combineEncounterDateTime(row.scheduledDate, row.scheduledTime),
    title: VISIT_TITLE[row.encounterType] ?? 'Lượt khám',
    summary: emr?.isFinalized
      ? (emr.icd10Diagnosis ?? null)
      : isCompletedTelehealth
        ? (consultNote?.conditionSummary?.trim() || null)
        : null,
    actorName: row.doctor.doctorName,
    source: 'CLINICAL',
    link: { encounterId: row.id },
    canOpenDetail: canOpenEncounter(
      actor,
      row.doctor.userId,
      allowHandoverRead,
    ),
    attachments: [],
  };
}

function prescriptionEvent(
  actor: AuthenticatedUser,
  row: {
    id: string;
    prescriptionCode: string;
    createdAt: Date;
    clinicalEmr: {
      encounterId: string;
      encounter: {
        doctor: { doctorName: string; userId: string };
        contract?: {
          contractStatus: string;
          doctor?: { userId: string } | null;
        } | null;
      };
    };
  },
): TimelineEvent {
  const doctor = row.clinicalEmr.encounter.doctor;
  const contract = row.clinicalEmr.encounter.contract;
  const allowHandoverRead = Boolean(
    contract?.contractStatus === 'ACTIVE' &&
      contract?.doctor?.userId === actor.id,
  );
  return {
    id: row.id,
    type: 'PRESCRIPTION',
    occurredAt: row.createdAt,
    title: 'Đơn thuốc',
    summary: null,
    actorName: doctor.doctorName,
    source: 'CLINICAL',
    link: { encounterId: row.clinicalEmr.encounterId },
    canOpenDetail: canOpenEncounter(actor, doctor.userId, allowHandoverRead),
    attachments: [],
  };
}

function referralEvent(
  actor: AuthenticatedUser,
  row: {
    id: string;
    referralCode: string;
    targetFacilityName: string;
    issuedAt: Date;
    clinicalEmr: {
      encounterId: string;
      isFinalized?: boolean;
      encounter: {
        doctor: { doctorName: string; userId: string };
        contract?: {
          contractStatus: string;
          doctor?: { userId: string } | null;
        } | null;
      };
    };
  },
): TimelineEvent {
  const doctor = row.clinicalEmr.encounter.doctor;
  const contract = row.clinicalEmr.encounter.contract;
  const allowHandoverRead = Boolean(
    row.clinicalEmr.isFinalized &&
      contract?.contractStatus === 'ACTIVE' &&
      contract?.doctor?.userId === actor.id,
  );
  return {
    id: row.id,
    type: 'REFERRAL',
    occurredAt: row.issuedAt,
    title: 'Phiếu chuyển tuyến',
    summary: `Mã phiếu ${row.referralCode} · ${row.targetFacilityName}`,
    actorName: doctor.doctorName,
    source: 'CLINICAL',
    link: { encounterId: row.clinicalEmr.encounterId },
    canOpenDetail: canOpenEncounter(actor, doctor.userId, allowHandoverRead),
    attachments: [],
  };
}

function documentEvent(
  patientId: string,
  record: Prisma.PatientDocumentGetPayload<{ select: typeof documentSelect }>,
): TimelineEvent {
  const info = documentInfo(patientId, record);
  return {
    id: record.id,
    type: 'DOCUMENT',
    occurredAt: record.recordedDate,
    title: record.documentName,
    summary: null,
    actorName: null,
    source: 'FAMILY_UPLOAD',
    link: { documentId: record.id },
    canOpenDetail: false,
    attachments: [
      {
        id: record.id,
        name: record.documentName,
        downloadAvailable: info.downloadAvailable,
        isImage: /\.(png|jpe?g)$/i.test(record.fileUrl ?? ''),
      },
    ],
  };
}
const documentSelect = {
  id: true,
  documentName: true,
  documentType: true,
  fileUrl: true,
  recordedDate: true,
} satisfies Prisma.PatientDocumentSelect;
const patientSelect = {
  id: true,
  fullName: true,
  dateOfBirth: true,
  relationshipToHead: true,
} satisfies Prisma.PatientSelect;
const visitSelect = {
  id: true,
  encounterType: true,
  scheduledDate: true,
  scheduledTime: true,
  doctor: { select: { doctorName: true } },
} satisfies Prisma.EncounterSelect;

function assignedContract(
  actor: AuthenticatedUser,
): Prisma.MedicalContractWhereInput {
  return {
    contractStatus: 'ACTIVE',
    doctor: activePrescribingDoctor(actor.id),
  };
}

function rosterScope(
  actor: AuthenticatedUser,
  familyId?: string,
): Prisma.PatientWhereInput {
  switch (actor.role) {
    case 'DOCTOR':
      return {
        OR: [
          {
            contractMembers: {
              some: { contract: { ...assignedContract(actor), familyId } },
            },
          },
          {
            encounterParticipants: {
              some: {
                encounter: {
                  ...doctorVisitScope(actor.id),
                  contract: { familyId },
                },
              },
            },
          },
        ],
      };
    case 'HEALTHCARE_FACILITY':
      return {
        contractMembers: {
          some: { contract: { ...buildFacilityScope(actor), familyId } },
        },
      };
    case 'ADMIN':
      return {};
    default:
      return {};
  }
}

function familyScope(actor: AuthenticatedUser): Prisma.FamilyUnitWhereInput {
  switch (actor.role) {
    case 'DOCTOR':
      return {
        medicalContracts: {
          some: {
            OR: [
              assignedContract(actor),
              { encounters: { some: doctorVisitScope(actor.id) } },
            ],
          },
        },
      };
    case 'HEALTHCARE_FACILITY':
      return {
        medicalContracts: {
          some: buildFacilityScope(actor),
        },
      };
    case 'ADMIN':
      return {};
    default:
      return { representativeUserId: actor.id };
  }
}

function completedEncounterHistoryFilter(
  patientId?: string,
  extraClinicalEmrFilter?: Prisma.ClinicalEmrWhereInput,
): Prisma.EncounterWhereInput {
  return {
    OR: [
      {
        OR: [
          { encounterType: 'TELEHEALTH' },
          { encounterType: 'HOME_VISIT', doctorCompletedAt: { not: null } },
          { encounterStatus: 'COMPLETED' },
        ],
        clinicalEmrs: {
          some: {
            isFinalized: true,
            ...(patientId ? { patientId } : {}),
            ...(extraClinicalEmrFilter ?? {}),
          },
        },
      },
      {
        encounterType: 'TELEHEALTH',
        AND: [
          {
            OR: [
              { encounterStatus: 'COMPLETED' },
              { doctorCompletedAt: { not: null } },
            ],
          },
          ...(patientId
            ? [
                {
                  OR: [
                    { consultNotes: { some: { patientId } } },
                    {
                      participants: {
                        some: {
                          patientId,
                          attendanceStatus: { not: 'ABSENT' as const },
                        },
                      },
                    },
                  ],
                },
              ]
            : []),
        ],
      },
    ],
  };
}

function visitScope(
  actor: AuthenticatedUser,
  patientId?: string,
): Prisma.EncounterWhereInput {
  switch (actor.role) {
    case 'DOCTOR':
      return doctorVisitScope(actor.id);
    case 'HEALTHCARE_FACILITY':
      return {
        contract: buildFacilityScope(actor),
        ...completedEncounterHistoryFilter(patientId),
      };
    case 'ADMIN':
      return completedEncounterHistoryFilter(patientId);
    default:
      return {
        contract: { familyUnit: { representativeUserId: actor.id } },
        ...completedEncounterHistoryFilter(patientId, {
          patient: { familyUnit: { representativeUserId: actor.id } },
        }),
      };
  }
}

/**
 * Phạm vi ĐỌC lịch sử bệnh án đã chốt: ngoài các lượt khám do chính bác sĩ thực hiện,
 * bác sĩ hiện đang phụ trách hợp đồng ACTIVE của hộ gia đình (sau thay thế bác sĩ)
 * được quyền đọc chi tiết các lượt khám đã chốt (isFinalized = true) của bác sĩ cũ.
 */
function readableVisitScope(
  actor: AuthenticatedUser,
  patientId?: string,
): Prisma.EncounterWhereInput {
  if (actor.role !== 'DOCTOR') return visitScope(actor, patientId);
  return {
    OR: [
      doctorVisitScope(actor.id),
      {
        contract: {
          familyUnit: {
            medicalContracts: {
              some: assignedContract(actor),
            },
          },
        },
        ...completedEncounterHistoryFilter(patientId),
      },
    ],
  };
}

function patientEncounterFilter(
  familyId: string,
  patientId: string,
): Prisma.EncounterWhereInput {
  return {
    contract: { familyId },
    OR: [
      { participants: { some: { patientId } } },
      { clinicalEmrs: { some: { patientId } } },
    ],
  };
}

export function timelineVisitScope(
  actor: AuthenticatedUser,
  familyId: string,
  patientId: string,
  contractId?: string,
): Prisma.EncounterWhereInput {
  const roleFilter: Prisma.EncounterWhereInput =
    actor.role === 'DOCTOR'
      ? {
          AND: [
            {
              OR: [
                doctorVisitScope(actor.id),
                {
                  contract: {
                    familyUnit: {
                      medicalContracts: {
                        some: assignedContract(actor),
                      },
                    },
                  },
                },
              ],
            },
            completedEncounterHistoryFilter(patientId),
          ],
        }
      : visitScope(actor, patientId);
  return {
    AND: [
      roleFilter,
      patientEncounterFilter(familyId, patientId),
      ...(contractId ? [{ contractId }] : []),
    ],
  };
}

function documentScope(
  actor: AuthenticatedUser,
  familyId: string,
  patientId: string,
): Prisma.PatientWhereInput {
  return {
    id: patientId,
    familyId,
    familyUnit: familyScope(actor),
    ...(actor.role === 'DOCTOR'
      ? {
          contractMembers: {
            some: { contract: { ...assignedContract(actor), familyId } },
          },
        }
      : {}),
  };
}

const documentFolder = (patientId: string) => `medical-books/${patientId}`;

function storedDocumentExtension(patientId: string, key: string) {
  const allowedPrefixes = [
    `${documentFolder(patientId)}/`,
    `patient-documents/${patientId}/`,
  ];
  const matchedPrefix = allowedPrefixes.find((prefix) =>
    key.startsWith(prefix),
  );
  if (!matchedPrefix) return null;
  const ext =
    /^[-\w]+\.(pdf|png|jpe?g)$/i
      .exec(key.slice(matchedPrefix.length))?.[1]
      ?.toLowerCase() ?? null;
  return ext === 'jpeg' ? 'jpg' : ext;
}

function documentInfo(
  patientId: string,
  {
    fileUrl,
    ...record
  }: Prisma.PatientDocumentGetPayload<{ select: typeof documentSelect }>,
) {
  const downloadAvailable = Boolean(
    storedDocumentExtension(patientId, fileUrl),
  );
  return {
    ...record,
    fileUrl: downloadAvailable ? null : fileUrl,
    downloadAvailable,
  };
}

@Injectable()
export class MedicalBooksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  private async assertFamilyContractOwnership(
    actor: AuthenticatedUser,
    contractId?: string,
  ) {
    if (!contractId) return;
    if (actor.role !== 'FAMILY_REP' && actor.role !== 'HEALTHCARE_FACILITY') {
      return;
    }
    const contract = await this.prisma.medicalContract?.findFirst?.({
      where: { id: contractId },
      select: {
        id: true,
        familyUnit: { select: { representativeUserId: true } },
        facility: { select: { userId: true } },
      },
    });
    if (!contract) return;
    if (
      actor.role === 'FAMILY_REP' &&
      contract.familyUnit?.representativeUserId !== actor.id
    ) {
      throw new ForbiddenException(
        'Hợp đồng không thuộc hộ gia đình hiện tại.',
      );
    }
    if (
      actor.role === 'HEALTHCARE_FACILITY' &&
      contract.facility?.userId !== actor.id
    ) {
      throw new ForbiddenException(
        'Hợp đồng không thuộc cơ sở y tế hiện tại.',
      );
    }
  }

  async families(
    actor: AuthenticatedUser,
    page: number,
    contractId?: string,
  ) {
    await this.assertFamilyContractOwnership(actor, contractId);
    const contractWhere: Prisma.MedicalContractWhereInput | undefined =
      actor.role === 'DOCTOR'
        ? {
            doctor: { userId: actor.id },
            contractStatus: { notIn: ['EXPIRED', 'CANCELLED', 'TERMINATED'] },
            ...(contractId ? { id: contractId } : {}),
          }
        : contractId
          ? { id: contractId }
          : undefined;
    const rows = await this.prisma.familyUnit.findMany({
      where: {
        ...familyScope(actor),
        ...(contractId
          ? {
              medicalContracts: {
                some: contractWhere ?? { id: contractId },
              },
            }
          : {}),
      },
      select: {
        id: true,
        homeAddress: true,
        representativeUser: { select: { fullName: true } },
        patients: {
          where: {
            ...rosterScope(actor),
            ...(contractId
              ? { contractMembers: { some: { contractId } } }
              : {}),
          },
          select: patientSelect,
          orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
        },
        medicalContracts: {
          where: contractWhere,
          orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
          take: contractId ? 1 : 5,
          select: {
            id: true,
            contractNumber: true,
            contractStatus: true,
            startDate: true,
            endDate: true,
            homeVisitAddress: true,
            remainingHomeVisits: true,
            remainingTelehealth: true,
            servicePackage: {
              select: {
                packageName: true,
                periodicVisitsQuota: true,
                telehealthQuota: true,
              },
            },
          },
        },
      },
      orderBy: [{ representativeUser: { fullName: 'asc' } }, { id: 'asc' }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE + 1,
    });
    return {
      items: rows.slice(0, PAGE_SIZE).flatMap((row) => {
        const contracts = row.medicalContracts ?? [];
        const activeContracts = contracts.filter(
          (c) => c.contractStatus === 'ACTIVE',
        );
        // FAMILY_REP không chọn hợp đồng: trả mỗi hợp đồng ACTIVE một mục, không gộp về contracts[0].
        const picks =
          actor.role === 'FAMILY_REP' &&
          !contractId &&
          activeContracts.length > 1
            ? activeContracts
            : [activeContracts[0] ?? contracts[0] ?? null];
        return picks.map((picked) => ({
          id: row.id,
          representativeName: row.representativeUser.fullName,
          homeAddress: picked?.homeVisitAddress || row.homeAddress || null,
          members: [...row.patients].sort((a, b) => {
            const aSelf = a.relationshipToHead === 'SELF' ? 0 : 1;
            const bSelf = b.relationshipToHead === 'SELF' ? 0 : 1;
            return aSelf - bSelf;
          }),
          contract: picked
            ? {
                id: picked.id,
                contractNumber: picked.contractNumber,
                packageName: picked.servicePackage.packageName,
                contractStatus: picked.contractStatus,
                startDate: picked.startDate,
                endDate: picked.endDate,
                remainingHomeVisits: picked.remainingHomeVisits,
                remainingTelehealth: picked.remainingTelehealth,
                totalHomeVisits: picked.servicePackage.periodicVisitsQuota,
                totalTelehealth: picked.servicePackage.telehealthQuota,
              }
            : null,
        }));
      }),
      hasNextPage: rows.length > PAGE_SIZE,
    };
  }

  async familyPrescriptionVisits(
    actor: AuthenticatedUser,
    familyId: string,
    date: string,
  ) {
    const family = await this.prisma.familyUnit.findFirst({
      where: { id: familyId, ...familyScope(actor) },
      select: { id: true },
    });
    if (!family)
      throw new NotFoundException('Không tìm thấy sổ khám gia đình.');
    const rows = await this.prisma.encounter.findMany({
      where: {
        AND: [
          visitScope(actor),
          {
            contract: { familyId },
            scheduledDate: new Date(`${date}T00:00:00Z`),
          },
        ],
      },
      select: {
        id: true,
        contract: {
          select: {
            members: { select: { patientId: true } },
          },
        },
        participants: {
          where: { patient: { familyId, ...rosterScope(actor, familyId) } },
          select: { patientId: true },
        },
        clinicalEmrs: {
          where: { patient: { familyId, ...rosterScope(actor, familyId) } },
          select: { patientId: true },
        },
      },
      orderBy: [{ scheduledTime: 'desc' }, { id: 'asc' }],
    });
    const visits = rows.flatMap(({ id, contract, participants, clinicalEmrs }) => {
      const contractMemberIds = Array.isArray(contract?.members)
        ? new Set(contract.members.map((m) => m.patientId))
        : null;
      const patientIds = new Set(
        [...participants, ...clinicalEmrs]
          .map(({ patientId }) => patientId)
          .filter(
            (pid) =>
              !contractMemberIds ||
              contractMemberIds.size === 0 ||
              contractMemberIds.has(pid),
          ),
      );
      return [...patientIds].map((patientId) =>
        this.visitDetail(actor, id, patientId),
      );
    });
    return { items: await Promise.all(visits) };
  }

  async patientVisits(
    actor: AuthenticatedUser,
    familyId: string,
    patientId: string,
    page: number,
    contractId?: string,
  ) {
    await this.assertFamilyContractOwnership(actor, contractId);
    const patient = await this.prisma.patient.findFirst({
      where: {
        id: patientId,
        familyId,
        familyUnit: familyScope(actor),
        ...rosterScope(actor, familyId),
        ...(contractId
          ? { contractMembers: { some: { contractId } } }
          : {}),
      },
      select: { id: true },
    });
    if (!patient)
      throw new NotFoundException('Không tìm thấy sổ khám của thành viên này.');

    const scope = readableVisitScope(actor, patientId);
    const rows = await this.prisma.encounter.findMany({
      where: {
        AND: [
          scope,
          patientEncounterFilter(familyId, patientId),
          ...(contractId ? [{ contractId }] : []),
        ],
      },
      select: {
        ...visitSelect,
        encounterStatus: true,
        doctorCompletedAt: true,
        clinicalEmrs: {
          where: { patientId },
          select: { isFinalized: true, icd10Diagnosis: true },
          take: 1,
        },
        consultNotes: {
          where: { patientId },
          select: { conditionSummary: true, sharedAt: true },
          take: 1,
        },
      },
      orderBy: [
        { scheduledDate: 'desc' },
        { scheduledTime: 'desc' },
        { id: 'desc' },
      ],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE + 1,
    });
    return {
      items: rows
        .slice(0, PAGE_SIZE)
        .map(
          ({
            clinicalEmrs,
            consultNotes,
            encounterStatus,
            doctorCompletedAt,
            doctor,
            ...visit
          }) => {
            const clinicalEmr = clinicalEmrs[0];
            const consultNote = consultNotes?.[0];
            const isCompletedTelehealth =
              visit.encounterType === 'TELEHEALTH' &&
              (encounterStatus === 'COMPLETED' || Boolean(doctorCompletedAt));
            return {
              ...visit,
              doctorName: doctor.doctorName,
              isFinalized: clinicalEmr?.isFinalized ?? isCompletedTelehealth,
              diagnosis:
                clinicalEmr?.icd10Diagnosis ??
                (consultNote?.conditionSummary?.trim() || null),
            };
          },
        ),
      hasNextPage: rows.length > PAGE_SIZE,
    };
  }

  async patientDocuments(
    actor: AuthenticatedUser,
    familyId: string,
    patientId: string,
  ) {
    const patient = await this.prisma.patient.findFirst({
      where: documentScope(actor, familyId, patientId),
      select: {
        id: true,
        documents: {
          select: documentSelect,
          orderBy: [{ recordedDate: 'desc' }, { id: 'desc' }],
        },
      },
    });
    if (!patient)
      throw new NotFoundException(
        'Không tìm thấy tài liệu trong phạm vi chăm sóc hiện tại.',
      );
    await writeBusinessAudit(
      this.prisma,
      actor.id,
      'READ_PATIENT_DOCUMENTS',
      'Patient',
      patientId,
    );
    return patient.documents.map((record) => documentInfo(patientId, record));
  }

  async patientTimeline(
    actor: AuthenticatedUser,
    familyId: string,
    patientId: string,
    query: { cursor?: string; limit: number; contractId?: string },
  ) {
    await this.assertFamilyContractOwnership(actor, query.contractId);
    const cursor = decodeTimelineCursor(query.cursor);
    const patient = await this.prisma.patient.findFirst({
      where: {
        ...documentScope(actor, familyId, patientId),
        ...(query.contractId
          ? { contractMembers: { some: { contractId: query.contractId } } }
          : {}),
      },
      select: { id: true },
    });
    if (!patient) {
      throw new NotFoundException('Không tìm thấy sổ khám của thành viên này.');
    }

    const visitScopeWhere = timelineVisitScope(
      actor,
      familyId,
      patientId,
      query.contractId,
    );
    const take = query.limit + 1;

    const [encounters, prescriptions, referrals, documents] = await Promise.all([
      this.prisma.encounter.findMany({
        where: { AND: [visitScopeWhere, encounterKeyset(cursor)] },
        select: {
          id: true,
          encounterType: true,
          encounterStatus: true,
          doctorCompletedAt: true,
          scheduledDate: true,
          scheduledTime: true,
          doctor: { select: { doctorName: true, userId: true } },
          contract: {
            select: {
              contractStatus: true,
              doctor: { select: { userId: true } },
            },
          },
          clinicalEmrs: {
            where: { patientId },
            select: {
              isFinalized: true,
              finalizedAt: true,
              icd10Diagnosis: true,
            },
            take: 1,
          },
          consultNotes: {
            where: { patientId },
            select: {
              conditionSummary: true,
              sharedAt: true,
            },
            take: 1,
          },
        },
        orderBy: [
          { scheduledDate: 'desc' },
          { scheduledTime: 'desc' },
          { id: 'desc' },
        ],
        take,
      }),
      this.prisma.prescription.findMany({
        where: {
          AND: [
            { clinicalEmr: { patientId, encounter: visitScopeWhere } },
            actor.role === 'DOCTOR'
              ? { status: { in: ['ISSUED', 'EXPIRED'] } }
              : { recipientUserId: actor.id },
            dateTimeKeyset('createdAt', cursor),
          ],
        },
        select: {
          id: true,
          prescriptionCode: true,
          createdAt: true,
          clinicalEmr: {
            select: {
              encounterId: true,
              encounter: {
                select: {
                  doctor: { select: { doctorName: true, userId: true } },
                  contract: {
                    select: {
                      contractStatus: true,
                      doctor: { select: { userId: true } },
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take,
      }),
      this.prisma.referralOrder?.findMany?.({
        where: {
          AND: [
            { clinicalEmr: { patientId, encounter: visitScopeWhere } },
            dateTimeKeyset('issuedAt', cursor),
          ],
        },
        select: {
          id: true,
          referralCode: true,
          targetFacilityName: true,
          issuedAt: true,
          clinicalEmr: {
            select: {
              encounterId: true,
              isFinalized: true,
              encounter: {
                select: {
                  doctor: { select: { doctorName: true, userId: true } },
                  contract: {
                    select: {
                      contractStatus: true,
                      doctor: { select: { userId: true } },
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: [{ issuedAt: 'desc' }, { id: 'desc' }],
        take,
      }) ?? Promise.resolve([]),
      this.prisma.patientDocument.findMany({
        where: { patientId, ...dateKeyset('recordedDate', cursor) },
        select: documentSelect,
        orderBy: [{ recordedDate: 'desc' }, { id: 'desc' }],
        take,
      }),
    ]);

    await writeBusinessAudit(
      this.prisma,
      actor.id,
      'READ_PATIENT_TIMELINE',
      'Patient',
      patientId,
    );

    const merged = mergeTimelineEvents(
      [
        encounters.map((row) => visitEvent(actor, row)),
        prescriptions.map((row) => prescriptionEvent(actor, row)),
        referrals.map((row) => referralEvent(actor, row)),
        documents.map((record) => documentEvent(patientId, record)),
      ],
      query.limit,
    );
    return {
      items: merged.items.map((item) => ({
        ...item,
        occurredAt: item.occurredAt.toISOString(),
      })),
      nextCursor: merged.nextCursor,
    };
  }

  async uploadDocument(
    actor: AuthenticatedUser,
    familyId: string,
    patientId: string,
    dto: UploadBookDocumentDto,
    file: Express.Multer.File,
  ) {
    const patient = await this.prisma.patient.findFirst({
      where: documentScope(actor, familyId, patientId),
      select: { id: true },
    });
    if (!patient)
      throw new NotFoundException('Không tìm thấy hồ sơ của thành viên này.');
    const verified = validateUploadedDocumentFile(file);
    let key: string;
    try {
      key = await this.storage.uploadFile(
        {
          ...file,
          mimetype: verified.contentType,
          originalname: `document.${verified.extension}`,
        },
        documentFolder(patientId),
      );
    } catch {
      throw new ServiceUnavailableException(
        'Chưa tải được tài liệu lên kho lưu trữ.',
      );
    }
    const stored = await this.prisma.$transaction(async (tx) => {
      const record = await tx.patientDocument.create({
        data: {
          ...dto,
          patientId,
          fileUrl: key,
          fileSizeKb: Math.ceil(verified.buffer.length / 1024),
          recordedDate: new Date(`${dto.recordedDate}T00:00:00Z`),
        },
        select: documentSelect,
      });
      await writeBusinessAudit(
        tx,
        actor.id,
        'UPLOAD_PATIENT_DOCUMENT',
        'PatientDocument',
        record.id,
      );
      return record;
    });
    return documentInfo(patientId, stored);
  }

  async downloadDocument(
    actor: AuthenticatedUser,
    familyId: string,
    patientId: string,
    id: string,
  ) {
    const record = await this.prisma.patientDocument.findFirst({
      where: { id, patient: documentScope(actor, familyId, patientId) },
      select: { fileUrl: true },
    });
    const extension =
      record && storedDocumentExtension(patientId, record.fileUrl);
    if (!record || !extension)
      throw new NotFoundException('Không tìm thấy tệp của thành viên này.');
    const { bytes } = await this.storage.downloadFile(record.fileUrl);
    await writeBusinessAudit(
      this.prisma,
      actor.id,
      'DOWNLOAD_PATIENT_DOCUMENT',
      'PatientDocument',
      id,
    );
    return { bytes, extension };
  }

  private buildVisitDetailPrescriptionSelect() {
    return {
      id: true,
      prescriptionCode: true,
      status: true,
      instructions: true,
      clinicalContext: true,
      prescribedDate: true,
      validUntil: true,
      recordSnapshot: true,
      discontinuedMedications: true,
      replacementReason: true,
      replaces: { select: { id: true, prescriptionCode: true } },
      replacedBy: { select: { id: true, prescriptionCode: true } },
      details: {
        omit: { prescriptionId: true, lineNumber: true },
        orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }],
      },
    } satisfies Prisma.PrescriptionSelect;
  }

  private mapVisitVitalRow(
    row: {
      systolicBp: number | null;
      diastolicBp: number | null;
      heartRate: number | null;
      temperature: unknown;
      spo2: number | null;
      respiratoryRate: number | null;
      weightKg: unknown;
      heightCm?: unknown;
      recordedAt: Date;
    },
    source: 'DRAFT' | 'PREVIOUS',
  ) {
    return {
      systolicBp: row.systolicBp,
      diastolicBp: row.diastolicBp,
      heartRate: row.heartRate,
      temperature:
        row.temperature !== null && row.temperature !== undefined
          ? Number(row.temperature)
          : null,
      spo2: row.spo2,
      respiratoryRate: row.respiratoryRate,
      weightKg:
        row.weightKg !== null && row.weightKg !== undefined
          ? Number(row.weightKg)
          : null,
      ...(row.heightCm !== undefined
        ? {
            heightCm: row.heightCm !== null ? Number(row.heightCm) : null,
          }
        : {}),
      recordedAt: row.recordedAt,
      source,
    };
  }

  private async resolveVisitDetailVitals(
    clinicalEmr: any,
    resolvedPatientId: string,
    isDoctor: boolean,
  ) {
    const emrVital = clinicalEmr?.vitalSigns?.[0];
    if (emrVital && (isDoctor || clinicalEmr?.isFinalized)) {
      return this.mapVisitVitalRow(emrVital, 'DRAFT');
    }
    if (isDoctor) {
      const previousVital = await this.prisma.vitalSign.findFirst({
        where: { patientId: resolvedPatientId },
        orderBy: { recordedAt: 'desc' },
        select: {
          systolicBp: true,
          diastolicBp: true,
          heartRate: true,
          temperature: true,
          spo2: true,
          respiratoryRate: true,
          weightKg: true,
          heightCm: true,
          recordedAt: true,
        },
      });
      if (previousVital) {
        return this.mapVisitVitalRow(previousVital, 'PREVIOUS');
      }
    }
    return null;
  }

  private async loadChainedPredecessorPrescriptions<T extends { id: string; replaces?: { id: string } | null }>(
    prescription: T | undefined,
    sameEmrHistory: T[],
    resolvedPatientId: string,
    isDoctor: boolean,
    actorId: string,
    prescriptionSelect: Prisma.PrescriptionSelect,
  ): Promise<T[]> {
    const seenIds = new Set<string>();
    const sameEmrById = new Map<string, T>();
    if (prescription) {
      seenIds.add(prescription.id);
    }
    for (const item of sameEmrHistory) {
      seenIds.add(item.id);
      sameEmrById.set(item.id, item);
    }
    const chainedPredecessors: T[] = [];
    let cursorReplacesId: string | null = prescription?.replaces?.id ?? null;
    while (cursorReplacesId && chainedPredecessors.length < 10) {
      if (seenIds.has(cursorReplacesId)) {
        const inSameEmr = sameEmrById.get(cursorReplacesId);
        if (!inSameEmr) break;
        cursorReplacesId = inSameEmr.replaces?.id ?? null;
        continue;
      }
      const prev = (await this.prisma.prescription.findFirst({
        where: {
          id: cursorReplacesId,
          clinicalEmr: { patientId: resolvedPatientId },
          ...(isDoctor ? {} : { recipientUserId: actorId }),
        },
        select: prescriptionSelect,
      })) as unknown as T | null;
      if (!prev) break;
      seenIds.add(prev.id);
      chainedPredecessors.push(prev);
      cursorReplacesId = prev.replaces?.id ?? null;
    }
    return chainedPredecessors;
  }

  private formatVisitDetailResponse(params: {
    entry: any;
    participants: any[];
    resolvedPatient: any;
    doctor: any;
    recipient: any;
    isDoctor: boolean;
    homeVisitAddress?: string | null;
    onSiteContactPhone?: string | null;
    clinicalEmr: any;
    consultNote?: any;
    encounterStatus?: string | null;
    doctorCompletedAt?: Date | null;
    prescription: any;
    sameEmrHistory: any[];
    chainedPredecessors: any[];
    activePrescriptionRecord: any;
    vitals: any;
    referralOrder?: any;
    previousVisitContext?: any;
  }) {
    const {
      entry,
      participants,
      resolvedPatient,
      doctor,
      recipient,
      isDoctor,
      homeVisitAddress,
      onSiteContactPhone,
      clinicalEmr,
      consultNote = null,
      encounterStatus = null,
      doctorCompletedAt = null,
      prescription,
      sameEmrHistory,
      chainedPredecessors,
      activePrescriptionRecord,
      vitals,
      referralOrder,
      previousVisitContext,
    } = params;
    const prescriptionView = (record: any) => ({
      ...record,
      status:
        record.status === 'ISSUED' &&
        record.validUntil &&
        record.validUntil.toISOString().slice(0, 10) <
          new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10)
          ? 'EXPIRED'
          : record.status,
    });
    const isCompletedTelehealth =
      entry.encounterType === 'TELEHEALTH' &&
      (encounterStatus === 'COMPLETED' || Boolean(doctorCompletedAt));
    return {
      ...entry,
      ...(homeVisitAddress !== undefined ? { homeVisitAddress } : {}),
      ...(onSiteContactPhone !== undefined ? { onSiteContactPhone } : {}),
      participants: participants.map((p) => ({
        id: p.patient.id,
        fullName: p.patient.fullName,
      })),
      patient: {
        id: resolvedPatient.id,
        familyId: resolvedPatient.familyId,
        fullName: resolvedPatient.fullName,
        dateOfBirth: resolvedPatient.dateOfBirth,
        gender: resolvedPatient.gender,
        relationshipToHead: resolvedPatient.relationshipToHead,
      },
      doctorName: doctor.doctorName,
      facility: { ...doctor.facility, phone: doctor.user.phone },
      recipient:
        isDoctor &&
        recipient.role === 'FAMILY_REP' &&
        recipient.status === 'ACTIVE'
          ? { id: recipient.id, name: recipient.fullName }
          : null,
      isFinalized: clinicalEmr?.isFinalized ?? isCompletedTelehealth,
      finalizedAt:
        clinicalEmr?.finalizedAt ??
        (isCompletedTelehealth
          ? (doctorCompletedAt ?? consultNote?.sharedAt ?? null)
          : null),
      consultNote: consultNote ?? null,
      patientAdherenceStatus: clinicalEmr?.patientAdherenceStatus ?? null,
      patientAdherenceNote: clinicalEmr?.patientAdherenceNote ?? null,
      patientAdherenceUpdatedAt: clinicalEmr?.patientAdherenceUpdatedAt ?? null,
      referralOrder: referralOrder ?? null,
      previousVisitContext: previousVisitContext ?? null,
      exam: clinicalEmr
        ? {
            chiefComplaint: clinicalEmr.chiefComplaint,
            anamnesis: clinicalEmr.anamnesis ?? null,
            informantName: clinicalEmr.informantName ?? null,
            informantRelation: clinicalEmr.informantRelation ?? null,
            personalHistory: clinicalEmr.personalHistory ?? null,
            familyHistory: clinicalEmr.familyHistory ?? null,
            medicationAdherence: clinicalEmr.medicationAdherence ?? null,
            generalExam: clinicalEmr.generalExam ?? null,
            clinicalFindings: clinicalEmr.clinicalFindings,
            icd10Code: clinicalEmr.icd10Code,
            icd10Diagnosis: clinicalEmr.icd10Diagnosis,
            treatmentPlan: clinicalEmr.treatmentPlan,
            selfCareNotes: clinicalEmr.selfCareNotes ?? null,
          }
        : null,
      diagnoses: clinicalEmr?.diagnoses ?? [],
      homeMedications: clinicalEmr?.homeMedications ?? [],
      progression: clinicalEmr?.progression ?? null,
      prescription: prescription ? prescriptionView(prescription) : null,
      prescriptionHistory: [...sameEmrHistory, ...chainedPredecessors].map(
        prescriptionView,
      ),
      activePrescription: activePrescriptionRecord,
      vitals,
    };
  }

  async visitDetail(actor: AuthenticatedUser, id: string, patientId?: string) {
    const isDoctor = actor.role === 'DOCTOR';
    const prescriptionSelect = this.buildVisitDetailPrescriptionSelect();
    const visit = await this.prisma.encounter.findFirst({
      where: { id, ...readableVisitScope(actor) },
      select: {
        ...visitSelect,
        encounterStatus: true,
        doctorCompletedAt: true,
        visitScope: true,
        consultNotes: {
          where: patientId ? { patientId } : undefined,
          orderBy: [{ updatedAt: 'desc' }],
          select: {
            id: true,
            patientId: true,
            conditionSummary: true,
            medicationAdvice: true,
            dietAdvice: true,
            exerciseAdvice: true,
            warningSigns: true,
            followUpAdvice: true,
            sharedAt: true,
            updatedAt: true,
          },
        },
        participants: {
          select: {
            patient: {
              select: { ...patientSelect, familyId: true, gender: true },
            },
          },
        },
        doctor: {
          select: {
            userId: true,
            doctorName: true,
            facility: { select: { facilityName: true, address: true } },
            user: { select: { phone: true } },
          },
        },
        contract: {
          select: {
            id: true,
            familyId: true,
            careGroupName: true,
            homeVisitAddress: true,
            onSiteContactName: true,
            onSiteContactPhone: true,
            onSiteContactRelation: true,
            members: { select: { patientId: true } },
            familyUnit: {
              select: {
                homeAddress: true,
                emergencyPhone: true,
                representativeUser: {
                  select: {
                    id: true,
                    fullName: true,
                    phone: true,
                    role: true,
                    status: true,
                  },
                },
              },
            },
          },
        },
        clinicalEmrs: {
          where: patientId ? { patientId } : undefined,
          orderBy: [{ isFinalized: 'desc' }, { createdAt: 'asc' }],
          take: 1,
          select: {
            id: true,
            patientId: true,
            patient: {
              select: { ...patientSelect, familyId: true, gender: true },
            },
            chiefComplaint: true,
            anamnesis: true,
            informantName: true,
            informantRelation: true,
            personalHistory: true,
            familyHistory: true,
            medicationAdherence: true,
            generalExam: true,
            clinicalFindings: true,
            icd10Code: true,
            icd10Diagnosis: true,
            treatmentPlan: true,
            selfCareNotes: true,
            progression: true,
            patientAdherenceStatus: true,
            patientAdherenceNote: true,
            patientAdherenceUpdatedAt: true,
            isFinalized: true,
            finalizedAt: true,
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
                patientNote: true,
                issuedAt: true,
                submittedAt: true,
                reviewedAt: true,
                documents: {
                  orderBy: [{ uploadedAt: 'desc' }],
                  select: documentSelect,
                },
              },
            },
            diagnoses: {
              orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }],
              select: {
                id: true,
                icd10Code: true,
                nameSnapshot: true,
                isPrimary: true,
                lineNumber: true,
              },
            },
            homeMedications: {
              orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }],
              select: {
                id: true,
                medicationName: true,
                source: true,
                assessment: true,
                notes: true,
                lineNumber: true,
              },
            },
            vitalSigns: {
              orderBy: [{ recordedAt: 'desc' }],
              take: 1,
              select: {
                systolicBp: true,
                diastolicBp: true,
                heartRate: true,
                temperature: true,
                spo2: true,
                respiratoryRate: true,
                weightKg: true,
                heightCm: true,
                recordedAt: true,
              },
            },
            prescriptions: {
              where:
                actor.role === 'FAMILY_REP'
                  ? { recipientUserId: actor.id }
                  : undefined,
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              select: prescriptionSelect,
            },
          },
        },
      },
    });
    const clinicalEmr = visit?.clinicalEmrs[0] ?? null;
    const resolvedPatient =
      clinicalEmr?.patient ??
      (patientId
        ? visit?.participants.find((p) => p.patient.id === patientId)?.patient
        : visit?.participants[0]?.patient) ??
      null;
    const isOtherDoctorUnfinalized =
      isDoctor &&
      visit &&
      visit.doctor.userId &&
      visit.doctor.userId !== actor.id &&
      !clinicalEmr?.isFinalized;
    const contractMemberIds = Array.isArray(
      (visit?.contract as { members?: Array<{ patientId: string }> } | undefined)
        ?.members,
    )
      ? new Set(
          (
            visit!.contract as unknown as {
              members: Array<{ patientId: string }>;
            }
          ).members.map((m) => m.patientId),
        )
      : null;
    const isResolvedPatientInContract =
      !resolvedPatient ||
      !contractMemberIds ||
      contractMemberIds.size === 0 ||
      contractMemberIds.has(resolvedPatient.id) ||
      Boolean(visit?.participants.some((p) => p.patient.id === resolvedPatient.id));
    if (
      !visit ||
      isOtherDoctorUnfinalized ||
      !resolvedPatient ||
      resolvedPatient.familyId !== visit.contract.familyId ||
      !isResolvedPatientInContract
    ) {
      throw new NotFoundException(
        'Không tìm thấy trang khám trong phạm vi của bạn.',
      );
    }
    const {
      clinicalEmrs: _emrs,
      consultNotes,
      encounterStatus,
      doctorCompletedAt,
      participants,
      contract,
      doctor,
      ...entry
    } = visit;
    const consultNote =
      consultNotes?.find((c) => c.patientId === resolvedPatient.id) ??
      consultNotes?.[0] ??
      null;
    const recipient = contract.familyUnit.representativeUser;
    const prescription = clinicalEmr?.prescriptions[0];
    const vitals = await this.resolveVisitDetailVitals(
      clinicalEmr,
      resolvedPatient.id,
      isDoctor,
    );
    // Đơn đang dùng = đơn ISSUED gần nhất của người bệnh ở lần khám trước,
    // chưa bị đơn nào thay (replacedBy = null). Dùng để kê đơn nối tiếp.
    const activePrescriptionRecord = isDoctor
      ? await this.prisma.prescription.findFirst({
          where: {
            status: 'ISSUED',
            replacedBy: { is: null },
            clinicalEmr: {
              patientId: resolvedPatient.id,
              encounterId: { not: visit.id },
            },
          },
          orderBy: [{ prescribedDate: 'desc' }, { createdAt: 'desc' }],
          select: {
            id: true,
            prescriptionCode: true,
            status: true,
            prescribedDate: true,
            validUntil: true,
            details: {
              omit: { prescriptionId: true, lineNumber: true },
              orderBy: [{ lineNumber: 'asc' }, { id: 'asc' }],
            },
          },
        })
      : null;
    if (clinicalEmr) {
      await writeBusinessAudit(
        this.prisma,
        actor.id,
        'READ_VISIT_RECORD',
        'ClinicalEmr',
        clinicalEmr.id,
      );
    }
    const sameEmrHistory = clinicalEmr?.prescriptions.slice(1) ?? [];
    const chainedPredecessors =
      await this.loadChainedPredecessorPrescriptions(
        prescription,
        sameEmrHistory,
        resolvedPatient.id,
        isDoctor,
        actor.id,
        prescriptionSelect,
      );
    const prevEmr =
      (await this.prisma.clinicalEmr?.findFirst?.({
        where: {
          patientId: resolvedPatient.id,
          isFinalized: true,
          encounterId: { not: id },
        },
        orderBy: [{ finalizedAt: 'desc' }, { createdAt: 'desc' }],
        select: {
          encounterId: true,
          icd10Code: true,
          icd10Diagnosis: true,
          treatmentPlan: true,
          patientAdherenceStatus: true,
          patientAdherenceNote: true,
          patientAdherenceUpdatedAt: true,
          finalizedAt: true,
          encounter: {
            select: {
              scheduledDate: true,
              doctor: { select: { doctorName: true } },
            },
          },
          prescriptions: {
            orderBy: [{ createdAt: 'desc' }],
            take: 1,
            select: {
              id: true,
              prescriptionCode: true,
              instructions: true,
              details: {
                select: {
                  medicationName: true,
                  dosage: true,
                  frequency: true,
                  durationDays: true,
                },
              },
            },
          },
        },
      })) ?? null;

    const pendingReferralsRaw =
      (await this.prisma.referralOrder?.findMany?.({
        where: {
          clinicalEmr: {
            patientId: resolvedPatient.id,
            encounterId: { not: id },
          },
          status: { in: ['ISSUED', 'RESULT_SUBMITTED'] },
        },
        orderBy: [{ issuedAt: 'desc' }],
        take: 5,
        select: {
          id: true,
          referralCode: true,
          targetFacilityName: true,
          reasonForReferral: true,
          clinicalSummary: true,
          transportationMethod: true,
          status: true,
          patientProgress: true,
          patientNote: true,
          issuedAt: true,
          submittedAt: true,
          reviewedAt: true,
          clinicalEmr: {
            select: {
              encounterId: true,
              encounter: { select: { scheduledDate: true } },
            },
          },
          documents: {
            orderBy: [{ uploadedAt: 'desc' }],
            select: documentSelect,
          },
        },
      })) ?? [];

    const mapReferral = (ref: any) => ({
      id: ref.id,
      referralCode: ref.referralCode,
      targetFacilityName: ref.targetFacilityName,
      reasonForReferral: ref.reasonForReferral,
      clinicalSummary: ref.clinicalSummary,
      transportationMethod: ref.transportationMethod ?? null,
      status: ref.status,
      patientProgress: ref.patientProgress,
      patientNote: ref.patientNote ?? null,
      issuedAt: ref.issuedAt,
      submittedAt: ref.submittedAt ?? null,
      reviewedAt: ref.reviewedAt ?? null,
      encounterId: ref.clinicalEmr?.encounterId ?? id,
      scheduledDate: ref.clinicalEmr?.encounter?.scheduledDate ?? null,
      documents: (ref.documents ?? []).map((d: any) =>
        documentInfo(resolvedPatient.id, d),
      ),
    });

    const previousVisitContext = {
      previousVisit: prevEmr
        ? {
            encounterId: prevEmr.encounterId,
            scheduledDate: prevEmr.encounter.scheduledDate,
            doctorName: prevEmr.encounter.doctor.doctorName,
            icd10Code: prevEmr.icd10Code,
            icd10Diagnosis: prevEmr.icd10Diagnosis,
            treatmentPlan: prevEmr.treatmentPlan,
            patientAdherenceStatus: prevEmr.patientAdherenceStatus ?? null,
            patientAdherenceNote: prevEmr.patientAdherenceNote ?? null,
            patientAdherenceUpdatedAt:
              prevEmr.patientAdherenceUpdatedAt ?? null,
            prescription: prevEmr.prescriptions[0]
              ? {
                  ...prevEmr.prescriptions[0],
                  details: prevEmr.prescriptions[0].details.map((d) => ({
                    medicineName: d.medicationName,
                    dosage: d.dosage,
                    frequency: d.frequency,
                    durationDays: d.durationDays,
                  })),
                }
              : null,
          }
        : null,
      pendingReferrals: pendingReferralsRaw.map(mapReferral),
    };

    return this.formatVisitDetailResponse({
      entry,
      participants,
      resolvedPatient,
      doctor,
      recipient,
      isDoctor,
      homeVisitAddress:
        contract.homeVisitAddress ||
        contract.familyUnit?.homeAddress ||
        null,
      onSiteContactPhone:
        contract.onSiteContactPhone ||
        contract.familyUnit?.representativeUser?.phone ||
        contract.familyUnit?.emergencyPhone ||
        null,
      clinicalEmr,
      consultNote,
      encounterStatus: encounterStatus ?? null,
      doctorCompletedAt: doctorCompletedAt ?? null,
      prescription,
      sameEmrHistory,
      chainedPredecessors,
      activePrescriptionRecord,
      referralOrder: clinicalEmr?.referralOrder
        ? mapReferral(clinicalEmr.referralOrder)
        : null,
      previousVisitContext,
      vitals,
    });
  }

  private async resolveDoctorVisit(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedUser,
    encounterId: string,
  ) {
    const vietnamNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const visit = await tx.encounter.findFirst({
      where: {
        id: encounterId,
        ...doctorVisitScope(actor.id, vietnamNow),
      },
      select: {
        id: true,
        contractId: true,
        encounterType: true,
        encounterStatus: true,
        familyConfirmedArrivalAt: true,
        contract: { select: { familyId: true } },
      },
    });
    if (!visit) {
      const pendingVisit = await tx.encounter.findFirst({
        where: {
          id: encounterId,
          doctor: activePrescribingDoctor(actor.id),
        },
        select: {
          encounterStatus: true,
          scheduledDate: true,
        },
      });
      if (
        pendingVisit?.encounterStatus === 'CONFIRMED' &&
        pendingVisit.scheduledDate &&
        !isVisitDayReached(pendingVisit.scheduledDate)
      ) {
        throwVisitNotStarted(pendingVisit.scheduledDate);
      }
      throw new NotFoundException(
        'Không tìm thấy buổi khám trong phạm vi của bạn.',
      );
    }
    if (
      visit.encounterStatus === 'DISPUTED' ||
      visit.encounterStatus === 'NO_SHOW' ||
      visit.encounterStatus === 'CANCELLED' ||
      visit.encounterStatus === 'COMPLETED'
    ) {
      throwVisitRecordLocked(
        'Ca khám đã hoàn tất hoặc đang bị khóa (khiếu nại/vắng mặt/đã hủy), không thể ghi thông tin buổi khám.',
      );
    }
    assertHomeVisitArrivalConfirmed(visit);
    return visit;
  }

  async upsertReferralOrder(
    actor: AuthenticatedUser,
    encounterId: string,
    patientId: string,
    dto: UpsertReferralOrderDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const visit = await tx.encounter.findFirst({
        where: {
          id: encounterId,
          doctor: activePrescribingDoctor(actor.id),
        },
        select: {
          id: true,
          encounterStatus: true,
          contract: {
            select: {
              familyUnit: {
                select: { representativeUserId: true },
              },
            },
          },
        },
      });
      if (!visit) {
        throw new NotFoundException('Không tìm thấy buổi khám trong phạm vi của bạn.');
      }
      if (['DISPUTED', 'NO_SHOW', 'CANCELLED'].includes(visit.encounterStatus)) {
        throw new ConflictException('Ca khám đã bị khóa hoặc hủy, không thể tạo phiếu chỉ định.');
      }

      const emr = await tx.clinicalEmr.findUnique({
        where: {
          encounterId_patientId: { encounterId, patientId },
        },
        select: { id: true, referralOrder: { select: { id: true, referralCode: true } } },
      });
      if (!emr) {
        throw new NotFoundException(
          'Vui lòng lưu hoặc chốt bệnh án cho thành viên trước khi tạo phiếu chỉ định.',
        );
      }

      const isUpdate = Boolean(emr.referralOrder);
      const referralCode =
        emr.referralOrder?.referralCode ??
        `REF-${randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase()}`;

      const saved = await tx.referralOrder.upsert({
        where: { emrId: emr.id },
        create: {
          emrId: emr.id,
          referralCode,
          targetFacilityName: dto.targetFacilityName.trim(),
          reasonForReferral: dto.reasonForReferral.trim(),
          clinicalSummary: dto.clinicalSummary.trim(),
          transportationMethod: dto.transportationMethod?.trim() || null,
          status: 'ISSUED',
          patientProgress: 'PENDING',
        },
        update: {
          targetFacilityName: dto.targetFacilityName.trim(),
          reasonForReferral: dto.reasonForReferral.trim(),
          clinicalSummary: dto.clinicalSummary.trim(),
          transportationMethod: dto.transportationMethod?.trim() || null,
        },
      });

      await tx.notification.create({
        data: {
          userId: visit.contract.familyUnit.representativeUserId,
          title: isUpdate
            ? 'Phiếu chỉ định khám thêm đã được cập nhật'
            : 'Có phiếu chỉ định khám thêm mới',
          content: isUpdate
            ? `Bác sĩ đã cập nhật phiếu chỉ định khám tại ${saved.targetFacilityName}: ${saved.reasonForReferral}`
            : `Bác sĩ đã chỉ định khám tại ${saved.targetFacilityName}: ${saved.reasonForReferral}`,
          type: 'REFERRAL_ORDER_ISSUED',
          referenceId: encounterId,
        },
      });

      await writeBusinessAudit(
        tx,
        actor.id,
        'UPSERT_REFERRAL_ORDER',
        'ReferralOrder',
        saved.id,
      );

      return saved;
    });
  }

  async submitReferralResult(
    actor: AuthenticatedUser,
    referralId: string,
    dto: SubmitReferralResultDto,
    file?: Express.Multer.File,
  ) {
    const referral = await this.prisma.referralOrder.findUnique({
      where: { id: referralId },
      include: {
        clinicalEmr: {
          select: {
            patientId: true,
            encounterId: true,
            encounter: {
              select: {
                doctor: { select: { userId: true } },
                contract: {
                  select: {
                    familyUnit: { select: { representativeUserId: true } },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!referral) {
      throw new NotFoundException('Không tìm thấy phiếu chỉ định.');
    }
    if (
      referral.clinicalEmr.encounter.contract.familyUnit.representativeUserId !==
      actor.id
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền cập nhật kết quả cho phiếu chỉ định này.',
      );
    }

    let uploadedKey: string | null = null;
    let fileSizeKb = 0;
    let mimeType: string | null = null;
    if (file) {
      const verified = validateUploadedDocumentFile(file);
      mimeType = verified.contentType;
      fileSizeKb = Math.ceil(verified.buffer.length / 1024);
      try {
        uploadedKey = await this.storage.uploadFile(
          {
            ...file,
            mimetype: verified.contentType,
            originalname: `document.${verified.extension}`,
          },
          documentFolder(referral.clinicalEmr.patientId),
        );
      } catch {
        throw new ServiceUnavailableException(
          'Chưa tải được tài liệu lên kho lưu trữ.',
        );
      }
    }

    const now = new Date();
    const todayIso = new Date(now.getTime() + 7 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    return this.prisma.$transaction(async (tx) => {
      let document: any = null;
      if (uploadedKey) {
        document = await tx.patientDocument.create({
          data: {
            patientId: referral.clinicalEmr.patientId,
            referralOrderId: referral.id,
            documentName:
              dto.documentName?.trim() ||
              file?.originalname ||
              `Kết quả ${referral.referralCode}`,
            documentType: dto.documentType ?? PatientDocumentType.LAB_RESULT,
            fileUrl: uploadedKey,
            mimeType,
            notes: dto.patientNote?.trim() || null,
            fileSizeKb,
            recordedDate: new Date(`${dto.recordedDate ?? todayIso}T00:00:00Z`),
          },
          select: documentSelect,
        });
      }

      const nextStatus =
        dto.patientProgress === 'COMPLETED' || Boolean(uploadedKey)
          ? 'RESULT_SUBMITTED'
          : 'ISSUED';

      const updated = await tx.referralOrder.update({
        where: { id: referral.id },
        data: {
          patientProgress: dto.patientProgress,
          patientNote: dto.patientNote?.trim() || null,
          submittedAt: now,
          status: nextStatus,
        },
      });

      if (referral.clinicalEmr.encounter.doctor.userId) {
        await tx.notification.create({
          data: {
            userId: referral.clinicalEmr.encounter.doctor.userId,
            title:
              nextStatus === 'RESULT_SUBMITTED'
                ? 'Gia đình đã nộp kết quả chỉ định khám'
                : 'Gia đình đã cập nhật tình trạng chỉ định',
            content:
              dto.patientNote?.trim() ||
              `Phiếu ${referral.referralCode} đã được cập nhật bởi gia đình.`,
            type: 'REFERRAL_RESULT_SUBMITTED',
            referenceId: referral.clinicalEmr.encounterId,
          },
        });
      }

      await writeBusinessAudit(
        tx,
        actor.id,
        'SUBMIT_REFERRAL_RESULT',
        'ReferralOrder',
        referral.id,
      );

      return {
        referral: updated,
        document: document
          ? documentInfo(referral.clinicalEmr.patientId, document)
          : null,
      };
    });
  }

  async reviewReferralOrder(actor: AuthenticatedUser, referralId: string) {
    const referral = await this.prisma.referralOrder.findUnique({
      where: { id: referralId },
      include: {
        clinicalEmr: {
          select: {
            encounter: {
              select: {
                doctorId: true,
                doctor: { select: { userId: true } },
              },
            },
          },
        },
      },
    });
    if (!referral) {
      throw new NotFoundException('Không tìm thấy phiếu chỉ định.');
    }
    if (referral.clinicalEmr.encounter.doctor.userId !== actor.id) {
      throw new ForbiddenException(
        'Bạn không phải bác sĩ phụ trách phiếu chỉ định này.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.referralOrder.update({
        where: { id: referral.id },
        data: {
          status: 'REVIEWED',
          reviewedAt: new Date(),
          reviewedByDoctorId: referral.clinicalEmr.encounter.doctorId,
        },
      });
      await writeBusinessAudit(
        tx,
        actor.id,
        'REVIEW_REFERRAL_ORDER',
        'ReferralOrder',
        referral.id,
      );
      return updated;
    });
  }

  async updatePatientAdherence(
    actor: AuthenticatedUser,
    encounterId: string,
    patientId: string,
    dto: UpdatePatientAdherenceDto,
  ) {
    const emr = await this.prisma.clinicalEmr.findUnique({
      where: {
        encounterId_patientId: { encounterId, patientId },
      },
      select: {
        id: true,
        encounter: {
          select: {
            contract: {
              select: {
                familyUnit: { select: { representativeUserId: true } },
              },
            },
          },
        },
      },
    });
    if (!emr) {
      throw new NotFoundException('Không tìm thấy hồ sơ lần khám của thành viên.');
    }
    if (emr.encounter.contract.familyUnit.representativeUserId !== actor.id) {
      throw new ForbiddenException(
        'Bạn không có quyền cập nhật tuân thủ cho hồ sơ này.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.clinicalEmr.update({
        where: { id: emr.id },
        data: {
          patientAdherenceStatus: dto.patientAdherenceStatus,
          patientAdherenceNote: dto.patientAdherenceNote?.trim() || null,
          patientAdherenceUpdatedAt: new Date(),
        },
        select: {
          id: true,
          patientAdherenceStatus: true,
          patientAdherenceNote: true,
          patientAdherenceUpdatedAt: true,
        },
      });
      await writeBusinessAudit(
        tx,
        actor.id,
        'UPDATE_PATIENT_ADHERENCE',
        'ClinicalEmr',
        emr.id,
      );
      return updated;
    });
  }
}
