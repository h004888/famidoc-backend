import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../../../../core/database/prisma.service';
import { OPEN_CONTRACT_STATUSES } from '../../../contracts/pricing/doctor-quota.helper';
import type {
  CreatePatientDocumentRecordInput,
  DuplicatePatientConflict,
  IPatientsRepository,
  PatientDetail,
  PatientDuplicateCriteria,
  UpdatePatientRecordInput,
  VerifyPatientRecordInput,
} from '../interfaces/patients.repository.interface';
import type { CreatePatientDto } from '../../dtos/create-patient.dto';
import type { UpdatePatientDto } from '../../dtos/update-patient.dto';
import type { CreateAllergyDto } from '../../dtos/create-allergy.dto';
import type { CreateChronicConditionDto } from '../../dtos/create-chronic-condition.dto';
import type { UpdateChronicConditionDto } from '../../dtos/update-chronic-condition.dto';
import type { CreateVitalSignDto } from '../../dtos/create-vital-sign.dto';
import type { UpdateVitalSignDto } from '../../dtos/update-vital-sign.dto';
import type {
  FamilyUnit,
  MedicalContractStatus,
  Patient,
  PatientAllergy,
  PatientChronicCondition,
  PatientDocument,
  Prisma,
  VitalSign,
} from '@prisma/client';

export const PRE_ACTIVATION_MAX_PATIENTS = 10;

const DOCTOR_DOCUMENT_READ_CONTRACT_STATUSES: MedicalContractStatus[] = [
  'PENDING_DOCTOR_REVIEW',
  'PENDING_APPROVAL',
  'PAID_PENDING_APPROVAL',
  'PENDING_PAYMENT',
  'PENDING_ACTIVATION',
  'ACTIVE',
];

const DUPLICATE_CONFLICT_MESSAGES: Record<DuplicatePatientConflict, string> = {
  SELF: 'Hộ gia đình đã có hồ sơ chủ hộ (SELF) đang hoạt động',
  SAME_PERSON: 'Thành viên này đã tồn tại trong hộ gia đình (trùng họ tên và ngày sinh)',
};

@Injectable()
export class PatientsRepositoryImpl implements IPatientsRepository {
  constructor(private readonly prisma: PrismaService) {}

  private normalizeCreateFields(data: CreatePatientDto) {
    const relationship = (
      data.relationshipToRepresentative ||
      data.relationshipToHead ||
      'OTHER'
    ).trim();

    return {
      relationship,
    };
  }

  private resolveChronicConditionInputs(data: {
    chronicConditions?: CreateChronicConditionDto[];
    chronicDiseases?: string;
  }): CreateChronicConditionDto[] | undefined {
    if (data.chronicConditions !== undefined) {
      const seen = new Set<string>();
      const cleaned: CreateChronicConditionDto[] = [];
      for (const item of data.chronicConditions) {
        const name = item.conditionName?.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        cleaned.push({
          conditionName: name,
          icd10Code: item.icd10Code?.trim() || undefined,
          clinicalStatus: item.clinicalStatus ?? 'ACTIVE',
          diagnosedAt: item.diagnosedAt || undefined,
          notes: item.notes?.trim() || undefined,
        });
      }
      return cleaned;
    }

    if (data.chronicDiseases !== undefined) {
      const seen = new Set<string>();
      const cleaned: CreateChronicConditionDto[] = [];
      for (const part of data.chronicDiseases.split(/[,;]+/)) {
        const name = part.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        cleaned.push({ conditionName: name, clinicalStatus: 'ACTIVE' });
      }
      return cleaned;
    }

    return undefined;
  }

  private buildChronicDiseasesSummary(
    items: Array<{ conditionName: string }>,
  ): string | null {
    if (!items.length) return null;
    return (
      items
        .map((i) => i.conditionName.trim())
        .filter(Boolean)
        .join(', ') || null
    );
  }

  private async syncPatientChronicSummary(
    tx: Prisma.TransactionClient,
    patientId: string,
  ): Promise<void> {
    const rows = await tx.patientChronicCondition.findMany({
      where: { patientId },
      orderBy: { createdAt: 'asc' },
      select: { conditionName: true },
    });
    await tx.patient.update({
      where: { id: patientId },
      data: { chronicDiseases: this.buildChronicDiseasesSummary(rows) },
    });
  }

  private buildPatientCreateData(familyId: string, data: CreatePatientDto) {
    const { relationship } = this.normalizeCreateFields(data);
    const resolvedConditions = this.resolveChronicConditionInputs(data);

    return {
      familyId,
      fullName: data.fullName.trim(),
      dateOfBirth: data.dateOfBirth ? new Date(data.dateOfBirth) : null,
      gender: data.gender ?? null,
      relationshipToHead: relationship,
      bloodType: data.bloodType?.trim() || null,
      heightCm: data.heightCm ?? null,
      weightKg: data.weightKg ?? null,
      chronicDiseases: resolvedConditions
        ? this.buildChronicDiseasesSummary(resolvedConditions)
        : data.chronicDiseases?.trim() || null,
      currentMedications: data.currentMedications?.trim() || null,
      surgicalAndHospitalHistory:
        data.surgicalAndHospitalHistory?.trim() || null,
      status: 'ACTIVE' as const,
    };
  }

  private async findConflictInClient(
    client: Pick<PrismaService, 'patient'>,
    familyId: string,
    criteria: PatientDuplicateCriteria,
  ): Promise<DuplicatePatientConflict | null> {
    if (criteria.checkSelf) {
      const existingSelf = await client.patient.findFirst({
        where: {
          familyId,
          status: 'ACTIVE',
          relationshipToHead: { equals: 'SELF', mode: 'insensitive' },
          ...(criteria.excludePatientId ? { id: { not: criteria.excludePatientId } } : {}),
        },
        select: { id: true },
      });
      if (existingSelf) return 'SELF';
    }

    if (criteria.fullName && criteria.dateOfBirth) {
      const existingPerson = await client.patient.findFirst({
        where: {
          familyId,
          status: 'ACTIVE',
          fullName: { equals: criteria.fullName.trim(), mode: 'insensitive' },
          dateOfBirth: criteria.dateOfBirth,
          ...(criteria.excludePatientId ? { id: { not: criteria.excludePatientId } } : {}),
        },
        select: { id: true },
      });
      if (existingPerson) return 'SAME_PERSON';
    }

    return null;
  }

  findActiveDuplicateByFamilyId(
    familyId: string,
    criteria: PatientDuplicateCriteria,
  ): Promise<DuplicatePatientConflict | null> {
    return this.findConflictInClient(this.prisma, familyId, criteria);
  }

  create(familyId: string, data: CreatePatientDto): Promise<Patient> {
    return this.prisma.patient.create({
      data: this.buildPatientCreateData(familyId, data),
    });
  }

  async createWithActiveContractLock(
    familyId: string,
    data: CreatePatientDto,
  ): Promise<Patient> {
    return this.prisma.$transaction(async (tx) => {
      // Khóa dòng family_units để đảm bảo an toàn khi tạo hồ sơ vào kho danh bạ gia đình
      // (tách khỏi giới hạn memberCount của bất kỳ gói ACTIVE nào để có thể tạo hồ sơ cho gói mới).
      await tx.$queryRaw`
        SELECT id
        FROM family_units
        WHERE id = ${familyId}::uuid
        FOR UPDATE
      `;

      const unassignedCount = await tx.patient.count({
        where: {
          familyId,
          status: 'ACTIVE',
          contractMembers: {
            none: {
              contract: {
                contractStatus: { in: [...OPEN_CONTRACT_STATUSES] },
              },
            },
          },
        },
      });
      if (unassignedCount >= PRE_ACTIVATION_MAX_PATIENTS) {
        throw new BadRequestException(
          `Hộ gia đình đã đạt giới hạn tối đa ${PRE_ACTIVATION_MAX_PATIENTS} hồ sơ thành viên khả dụng chưa gắn hợp đồng.`,
        );
      }

      const normalized = this.normalizeCreateFields(data);
      const conflict = await this.findConflictInClient(tx, familyId, {
        checkSelf: normalized.relationship.toUpperCase() === 'SELF',
        fullName: data.fullName?.trim(),
        dateOfBirth: data.dateOfBirth ? new Date(data.dateOfBirth) : null,
      });
      if (conflict) {
        throw new ConflictException(DUPLICATE_CONFLICT_MESSAGES[conflict]);
      }

      const resolvedConditions = this.resolveChronicConditionInputs(data);
      return tx.patient.create({
        data: {
          ...this.buildPatientCreateData(familyId, data),
          ...(resolvedConditions && resolvedConditions.length > 0
            ? {
                chronicConditions: {
                  create: resolvedConditions.map((c) => ({
                    conditionName: c.conditionName,
                    icd10Code: c.icd10Code ?? null,
                    clinicalStatus: c.clinicalStatus ?? 'ACTIVE',
                    diagnosedAt: c.diagnosedAt ? new Date(c.diagnosedAt) : null,
                    notes: c.notes ?? null,
                  })),
                },
              }
            : {}),
        },
        include: {
          allergies: { orderBy: { createdAt: 'desc' } },
          chronicConditions: { orderBy: { createdAt: 'desc' } },
          documents: { orderBy: { recordedDate: 'desc' } },
          contractMembers: {
            where: {
              contract: {
                contractStatus: { in: [...OPEN_CONTRACT_STATUSES] },
              },
            },
            select: {
              contract: {
                select: {
                  id: true,
                  contractNumber: true,
                  careGroupName: true,
                  contractStatus: true,
                  doctor: { select: { doctorName: true } },
                },
              },
            },
          },
        },
      });
    });
  }

  countPatientsByFamilyId(familyId: string): Promise<number> {
    return this.prisma.patient.count({
      where: { familyId, status: 'ACTIVE' },
    });
  }

  countUnassignedPatientsByFamilyId(familyId: string): Promise<number> {
    return this.prisma.patient.count({
      where: {
        familyId,
        status: 'ACTIVE',
        contractMembers: {
          none: {
            contract: {
              contractStatus: { in: [...OPEN_CONTRACT_STATUSES] },
            },
          },
        },
      },
    });
  }

  async findOpenContractForPatient(patientId: string) {
    const row = await this.prisma.contractMember.findFirst({
      where: {
        patientId,
        contract: {
          contractStatus: { in: [...OPEN_CONTRACT_STATUSES] },
        },
      },
      include: {
        contract: {
          select: {
            id: true,
            contractNumber: true,
            careGroupName: true,
            contractStatus: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
    return row?.contract ?? null;
  }

  async attachExistingPatientToContract(
    familyId: string,
    contractId: string,
    patientId: string,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT id
        FROM family_units
        WHERE id = ${familyId}::uuid
        FOR UPDATE
      `;

      const contract = await tx.medicalContract.findFirst({
        where: {
          id: contractId,
          familyId,
          contractStatus: 'ACTIVE',
        },
        select: {
          id: true,
          memberCount: true,
          members: {
            where: { patient: { status: 'ACTIVE' } },
            select: { patientId: true },
          },
        },
      });
      if (!contract) {
        throw new BadRequestException(
          'Hợp đồng không tồn tại, không thuộc hộ gia đình hoặc chưa ở trạng thái ACTIVE',
        );
      }

      if (contract.members.some((m) => m.patientId === patientId)) {
        throw new ConflictException(
          'Thành viên này đã có mặt trong hợp đồng đã chọn',
        );
      }

      if (contract.members.length >= contract.memberCount) {
        throw new BadRequestException(
          `Hợp đồng đã đủ ${contract.memberCount}/${contract.memberCount} suất thành viên. Vui lòng mua phụ lục bổ sung thành viên trước khi gắn thêm.`,
        );
      }

      const otherOpen = await tx.contractMember.findFirst({
        where: {
          patientId,
          contractId: { not: contractId },
          contract: {
            contractStatus: { in: [...OPEN_CONTRACT_STATUSES] },
          },
        },
        select: {
          contract: { select: { contractNumber: true, careGroupName: true } },
        },
      });
      if (otherOpen) {
        const label = otherOpen.contract.careGroupName
          ? `${otherOpen.contract.careGroupName} (${otherOpen.contract.contractNumber})`
          : otherOpen.contract.contractNumber;
        throw new ConflictException(
          `Thành viên đang thuộc hợp đồng ${label}. Mỗi thành viên chỉ được thuộc tối đa 1 hợp đồng đang mở.`,
        );
      }

      await this.attachPatientOnlyToContract(tx, contractId, patientId);
      const attachedPatient = await tx.patient.findUnique({
        where: { id: patientId },
        select: { relationshipToHead: true },
      });
      if (
        (attachedPatient?.relationshipToHead || '').trim().toUpperCase() ===
        'SELF'
      ) {
        await tx.medicalContract.update({
          where: { id: contractId },
          data: { isProxyRegistration: false },
        });
      }
      await this.syncPatientToUpcomingPeriodicEncounters(
        tx,
        contractId,
        patientId,
      );
    });
  }

  createAndAttachToContract(
    familyId: string,
    contractId: string,
    data: CreatePatientDto,
  ): Promise<Patient> {
    return this.prisma.$transaction(async (tx) => {
      const patient = await tx.patient.create({
        data: this.buildPatientCreateData(familyId, data),
      });
      await this.attachPatientOnlyToContract(tx, contractId, patient.id);
      await this.syncPatientToUpcomingPeriodicEncounters(
        tx,
        contractId,
        patient.id,
      );
      return patient;
    });
  }

  /**
   * Chỉ gắn đúng patientId được chỉ định vào contract_members;
   * KHÔNG tự động chèn hồ sơ SELF (tôn trọng mô hình gói đăng ký hộ).
   */
  private async attachPatientOnlyToContract(
    tx: Prisma.TransactionClient,
    contractId: string,
    patientId: string,
  ): Promise<void> {
    const txAny = tx as unknown as {
      contractMember?: {
        createMany?: typeof tx.contractMember.createMany;
        create?: typeof tx.contractMember.create;
      };
    };

    if (typeof txAny.contractMember?.createMany === 'function') {
      await tx.contractMember.createMany({
        data: [{ contractId, patientId }],
        skipDuplicates: true,
      });
    } else if (typeof txAny.contractMember?.create === 'function') {
      await tx.contractMember.create({
        data: { contractId, patientId },
      });
    }
  }

  private async syncPatientToUpcomingPeriodicEncounters(
    tx: Prisma.TransactionClient,
    contractId: string,
    patientId: string,
  ): Promise<void> {
    const txAny = tx as unknown as {
      encounter?: { findMany?: typeof tx.encounter.findMany };
      encounterParticipant?: {
        createMany?: typeof tx.encounterParticipant.createMany;
      };
    };
    if (!txAny.encounter?.findMany || !txAny.encounterParticipant?.createMany) {
      return;
    }

    const upcomingPeriodicEncounters = await tx.encounter.findMany({
      where: {
        contractId,
        category: 'PERIODIC_ROUTINE',
        visitScope: 'FAMILY',
        encounterStatus: { in: ['REQUESTED', 'CONFIRMED'] },
      },
      select: { id: true },
    });

    if (upcomingPeriodicEncounters.length === 0) {
      return;
    }

    await tx.encounterParticipant.createMany({
      data: upcomingPeriodicEncounters.map((enc) => ({
        encounterId: enc.id,
        patientId,
      })),
      skipDuplicates: true,
    });
  }

  findById(id: string): Promise<PatientDetail | null> {
    return this.prisma.patient.findUnique({
      where: { id },
      include: {
        allergies: {
          orderBy: { createdAt: 'desc' },
        },
        chronicConditions: {
          orderBy: { createdAt: 'desc' },
        },
        documents: {
          orderBy: { recordedDate: 'desc' },
        },
        contractMembers: {
          where: {
            contract: {
              contractStatus: { in: [...OPEN_CONTRACT_STATUSES] },
            },
          },
          include: {
            contract: {
              select: {
                id: true,
                contractNumber: true,
                careGroupName: true,
                contractStatus: true,
                doctor: { select: { doctorName: true } },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
  }

  findByFamilyId(familyId: string, contractId?: string): Promise<Patient[]> {
    return this.prisma.patient.findMany({
      where: {
        familyId,
        status: 'ACTIVE',
        ...(contractId
          ? { contractMembers: { some: { contractId } } }
          : {}),
      },
      include: {
        allergies: {
          orderBy: { createdAt: 'desc' },
        },
        chronicConditions: {
          orderBy: { createdAt: 'desc' },
        },
        documents: {
          orderBy: { recordedDate: 'desc' },
        },
        contractMembers: {
          where: {
            contract: {
              contractStatus: { in: [...OPEN_CONTRACT_STATUSES] },
            },
          },
          include: {
            contract: {
              select: {
                id: true,
                contractNumber: true,
                careGroupName: true,
                contractStatus: true,
                doctor: { select: { doctorName: true } },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  findAll(): Promise<Patient[]> {
    return this.prisma.patient.findMany({
      orderBy: { createdAt: 'desc' },
    });
  }

  update(id: string, data: UpdatePatientRecordInput): Promise<Patient> {
    const rawRelationship =
      data.relationshipToRepresentative ?? data.relationshipToHead;
    const relationship =
      typeof rawRelationship === 'string'
        ? rawRelationship.trim() || undefined
        : undefined;
    const resolvedConditions = this.resolveChronicConditionInputs(data);

    return this.prisma.$transaction(async (tx) => {
      if (resolvedConditions !== undefined) {
        await tx.patientChronicCondition.deleteMany({
          where: { patientId: id },
        });
        if (resolvedConditions.length > 0) {
          await tx.patientChronicCondition.createMany({
            data: resolvedConditions.map((c) => ({
              patientId: id,
              conditionName: c.conditionName,
              icd10Code: c.icd10Code ?? null,
              clinicalStatus: c.clinicalStatus ?? 'ACTIVE',
              diagnosedAt: c.diagnosedAt ? new Date(c.diagnosedAt) : null,
              notes: c.notes ?? null,
            })),
          });
        }
      }

      return tx.patient.update({
        where: { id },
        data: {
          fullName:
            typeof data.fullName === 'string'
              ? data.fullName.trim() || undefined
              : undefined,
          dateOfBirth: data.dateOfBirth
            ? new Date(data.dateOfBirth)
            : undefined,
          gender: data.gender,
          relationshipToHead: relationship,
          bloodType:
            data.bloodType !== undefined
              ? data.bloodType?.trim().toUpperCase() || null
              : undefined,
          heightCm: data.heightCm !== undefined ? data.heightCm : undefined,
          weightKg: data.weightKg !== undefined ? data.weightKg : undefined,
          chronicDiseases:
            resolvedConditions !== undefined
              ? this.buildChronicDiseasesSummary(resolvedConditions)
              : undefined,
          currentMedications:
            data.currentMedications !== undefined
              ? data.currentMedications?.trim() || null
              : undefined,
          surgicalAndHospitalHistory:
            data.surgicalAndHospitalHistory !== undefined
              ? data.surgicalAndHospitalHistory?.trim() || null
              : undefined,
          status: data.status,
          ...(data.verificationStatus !== undefined
            ? { verificationStatus: data.verificationStatus }
            : {}),
          ...(data.verifiedByUserId !== undefined
            ? { verifiedByUserId: data.verifiedByUserId }
            : {}),
          ...(data.verifiedAt !== undefined ? { verifiedAt: data.verifiedAt } : {}),
          ...(data.verificationNote !== undefined
            ? { verificationNote: data.verificationNote }
            : {}),
        },
        include: {
          allergies: { orderBy: { createdAt: 'desc' } },
          chronicConditions: { orderBy: { createdAt: 'desc' } },
          documents: { orderBy: { recordedDate: 'desc' } },
          contractMembers: {
            where: {
              contract: {
                contractStatus: { in: [...OPEN_CONTRACT_STATUSES] },
              },
            },
            select: {
              contract: {
                select: {
                  id: true,
                  contractNumber: true,
                  careGroupName: true,
                  contractStatus: true,
                  doctor: { select: { doctorName: true } },
                },
              },
            },
          },
        },
      });
    });
  }

  softDeactivate(id: string): Promise<Patient> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.patient.update({
        where: { id },
        data: { status: 'INACTIVE' },
      });
      const txAny = tx as unknown as {
        encounterParticipant?: {
          deleteMany?: typeof tx.encounterParticipant.deleteMany;
        };
      };
      if (txAny.encounterParticipant?.deleteMany) {
        await tx.encounterParticipant.deleteMany({
          where: {
            patientId: id,
            encounter: {
              encounterStatus: { in: ['REQUESTED', 'CONFIRMED'] },
            },
          },
        });
      }
      return updated;
    });
  }

  verifyPatient(id: string, data: VerifyPatientRecordInput): Promise<Patient> {
    return this.prisma.patient.update({
      where: { id },
      data: {
        verificationStatus: data.verificationStatus,
        verifiedByUserId: data.verifiedByUserId,
        verifiedAt: data.verifiedAt,
        verificationNote: data.verificationNote,
      },
      include: {
        allergies: { orderBy: { createdAt: 'desc' } },
        chronicConditions: { orderBy: { createdAt: 'desc' } },
      },
    });
  }

  async isPatientUnderDoctorCare(
    patientId: string,
    doctorUserId: string,
  ): Promise<boolean> {
    const match = await this.prisma.patient.findFirst({
      where: {
        id: patientId,
        familyUnit: {
          medicalContracts: {
            some: {
              doctor: { userId: doctorUserId },
              members: { some: { patientId } },
              contractStatus: {
                in: [
                  'ACTIVE',
                  'PENDING_ACTIVATION',
                  'PAID_PENDING_APPROVAL',
                  'PENDING_APPROVAL',
                ],
              },
            },
          },
        },
      },
      select: { id: true },
    });
    return Boolean(match);
  }

  findFamilyUnitByRepresentativeUserId(
    representativeUserId: string,
  ): Promise<FamilyUnit | null> {
    return this.prisma.familyUnit.findUnique({
      where: { representativeUserId },
    });
  }

  findFamilyUnitById(id: string): Promise<FamilyUnit | null> {
    return this.prisma.familyUnit.findUnique({
      where: { id },
    });
  }

  async hasContractAccessToFamily(
    familyId: string,
    actor: { id: string; role: 'DOCTOR' | 'HEALTHCARE_FACILITY' },
    patientId?: string,
  ): Promise<boolean> {
    // Khóa chặt quyền đọc PHI: khi có patientId, bắt buộc tồn tại bản ghi tường minh trong contract_members.
    const memberScope = patientId
      ? {
          members: { some: { patientId } },
        }
      : {};

    if (
      actor.role === 'DOCTOR' &&
      this.prisma.doctorContinuityIncident?.findFirst
    ) {
      const [replacedIncident, activeContract] = await Promise.all([
        this.prisma.doctorContinuityIncident.findFirst({
          where: {
            status: 'RESOLVED_REPLACED',
            originalDoctor: { userId: actor.id },
            contract: { familyId },
          },
          select: { id: true },
        }),
        this.prisma.medicalContract.findFirst({
          where: {
            familyId,
            contractStatus: 'ACTIVE',
            doctor: { userId: actor.id },
          },
          select: { id: true },
        }),
      ]);
      if (replacedIncident && !activeContract) {
        return false;
      }
    }

    const match = await this.prisma.medicalContract.findFirst({
      where: {
        familyId,
        contractStatus: { in: DOCTOR_DOCUMENT_READ_CONTRACT_STATUSES },
        ...memberScope,
        ...(actor.role === 'DOCTOR'
          ? { doctor: { userId: actor.id } }
          : { facility: { userId: actor.id } }),
      },
      select: { id: true },
    });
    if (match) return true;

    // Cho phép bác sĩ đang được đề xuất thay thế (PENDING_DOCTOR_ACCEPT) xem tài liệu y tế
    // của thành viên thuộc hợp đồng liên quan trước khi quyết định nhận bàn giao.
    if (
      actor.role === 'DOCTOR' &&
      this.prisma.doctorContinuityIncident?.findFirst
    ) {
      const handoverMatch =
        await this.prisma.doctorContinuityIncident.findFirst({
          where: {
            status: 'PENDING_DOCTOR_ACCEPT',
            proposedDoctor: { userId: actor.id },
            contract: {
              familyId,
              contractStatus: 'ACTIVE',
              ...memberScope,
            },
          },
          select: { id: true },
        });
      return Boolean(handoverMatch);
    }

    return false;
  }

  addAllergy(
    patientId: string,
    data: CreateAllergyDto,
  ): Promise<PatientAllergy> {
    return this.prisma.patientAllergy.create({
      data: {
        patientId,
        allergenType: data.allergenType,
        allergenName: data.allergenName.trim(),
        severity: data.severity,
        clinicalManifestation: data.clinicalManifestation?.trim() || null,
      },
    });
  }

  findAllergiesByPatientId(patientId: string): Promise<PatientAllergy[]> {
    return this.prisma.patientAllergy.findMany({
      where: { patientId },
      orderBy: { createdAt: 'desc' },
    });
  }

  addDocument(
    patientId: string,
    data: CreatePatientDocumentRecordInput,
  ): Promise<PatientDocument> {
    return this.prisma.patientDocument.create({
      data: {
        patientId,
        documentName: data.documentName,
        documentType: data.documentType,
        fileUrl: data.fileUrl,
        mimeType: data.mimeType ?? null,
        notes: data.notes ?? null,
        fileSizeKb: data.fileSizeKb,
        recordedDate: new Date(data.recordedDate),
      },
    });
  }

  findDocumentsByPatientId(patientId: string): Promise<PatientDocument[]> {
    return this.prisma.patientDocument.findMany({
      where: { patientId },
      orderBy: [{ recordedDate: 'desc' }, { uploadedAt: 'desc' }],
    });
  }

  findDocumentById(documentId: string): Promise<PatientDocument | null> {
    return this.prisma.patientDocument.findUnique({
      where: { id: documentId },
    });
  }

  deleteDocument(documentId: string): Promise<PatientDocument> {
    return this.prisma.patientDocument.delete({
      where: { id: documentId },
    });
  }

  findAllergyById(allergyId: string): Promise<PatientAllergy | null> {
    return this.prisma.patientAllergy.findUnique({
      where: { id: allergyId },
    });
  }

  deleteAllergy(allergyId: string): Promise<PatientAllergy> {
    return this.prisma.patientAllergy.delete({
      where: { id: allergyId },
    });
  }

  addChronicCondition(
    patientId: string,
    data: CreateChronicConditionDto,
  ): Promise<PatientChronicCondition> {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.patientChronicCondition.create({
        data: {
          patientId,
          conditionName: data.conditionName.trim(),
          icd10Code: data.icd10Code?.trim() || null,
          clinicalStatus: data.clinicalStatus ?? 'ACTIVE',
          diagnosedAt: data.diagnosedAt ? new Date(data.diagnosedAt) : null,
          notes: data.notes?.trim() || null,
        },
      });
      await this.syncPatientChronicSummary(tx, patientId);
      return created;
    });
  }

  findChronicConditionsByPatientId(
    patientId: string,
  ): Promise<PatientChronicCondition[]> {
    return this.prisma.patientChronicCondition.findMany({
      where: { patientId },
      orderBy: { createdAt: 'desc' },
    });
  }

  findChronicConditionById(
    conditionId: string,
  ): Promise<PatientChronicCondition | null> {
    return this.prisma.patientChronicCondition.findUnique({
      where: { id: conditionId },
    });
  }

  updateChronicCondition(
    conditionId: string,
    data: UpdateChronicConditionDto,
  ): Promise<PatientChronicCondition> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.patientChronicCondition.update({
        where: { id: conditionId },
        data: {
          conditionName:
            data.conditionName !== undefined
              ? data.conditionName.trim()
              : undefined,
          icd10Code:
            data.icd10Code !== undefined
              ? data.icd10Code?.trim() || null
              : undefined,
          clinicalStatus: data.clinicalStatus,
          diagnosedAt:
            data.diagnosedAt !== undefined
              ? data.diagnosedAt
                ? new Date(data.diagnosedAt)
                : null
              : undefined,
          notes:
            data.notes !== undefined ? data.notes?.trim() || null : undefined,
        },
      });
      await this.syncPatientChronicSummary(tx, updated.patientId);
      return updated;
    });
  }

  deleteChronicCondition(
    conditionId: string,
  ): Promise<PatientChronicCondition> {
    return this.prisma.$transaction(async (tx) => {
      const deleted = await tx.patientChronicCondition.delete({
        where: { id: conditionId },
      });
      await this.syncPatientChronicSummary(tx, deleted.patientId);
      return deleted;
    });
  }

  addVitalSign(
    patientId: string,
    data: CreateVitalSignDto,
    isAbnormalAlert: boolean,
  ): Promise<VitalSign> {
    return this.prisma.vitalSign.create({
      data: {
        patientId,
        emrId: null,
        systolicBp: data.systolicBp ?? null,
        diastolicBp: data.diastolicBp ?? null,
        heartRate: data.heartRate ?? null,
        temperature: data.temperature ?? null,
        spo2: data.spo2 ?? null,
        respiratoryRate: data.respiratoryRate ?? null,
        bloodGlucose: data.bloodGlucose ?? null,
        glucoseContext: data.glucoseContext ?? null,
        measurementState: data.measurementState ?? null,
        notes: data.notes?.trim() || null,
        isAbnormalAlert,
        recordedAt: data.recordedAt ? new Date(data.recordedAt) : new Date(),
      },
    });
  }

  findVitalSignsByPatientId(
    patientId: string,
    sinceDate: Date,
  ): Promise<VitalSign[]> {
    return this.prisma.vitalSign.findMany({
      where: {
        patientId,
        recordedAt: { gte: sinceDate },
        OR: [{ emrId: null }, { clinicalEmr: { isFinalized: true } }],
      },
      orderBy: { recordedAt: 'desc' },
    });
  }

  findVitalSignById(vitalId: string): Promise<VitalSign | null> {
    return this.prisma.vitalSign.findUnique({
      where: { id: vitalId },
    });
  }

  updateVitalSign(
    vitalId: string,
    data: UpdateVitalSignDto,
    isAbnormalAlert: boolean,
  ): Promise<VitalSign> {
    return this.prisma.vitalSign.update({
      where: { id: vitalId },
      data: {
        systolicBp: data.systolicBp !== undefined ? data.systolicBp : undefined,
        diastolicBp:
          data.diastolicBp !== undefined ? data.diastolicBp : undefined,
        heartRate: data.heartRate !== undefined ? data.heartRate : undefined,
        temperature:
          data.temperature !== undefined ? data.temperature : undefined,
        spo2: data.spo2 !== undefined ? data.spo2 : undefined,
        respiratoryRate:
          data.respiratoryRate !== undefined ? data.respiratoryRate : undefined,
        bloodGlucose:
          data.bloodGlucose !== undefined ? data.bloodGlucose : undefined,
        glucoseContext:
          data.glucoseContext !== undefined ? data.glucoseContext : undefined,
        measurementState:
          data.measurementState !== undefined
            ? data.measurementState
            : undefined,
        notes:
          data.notes !== undefined ? data.notes?.trim() || null : undefined,
        recordedAt: data.recordedAt ? new Date(data.recordedAt) : undefined,
        isAbnormalAlert,
      },
    });
  }

  deleteVitalSign(vitalId: string): Promise<VitalSign> {
    return this.prisma.vitalSign.delete({
      where: { id: vitalId },
    });
  }
}
