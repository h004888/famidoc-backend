import { Injectable } from '@nestjs/common';
import type { MedicalContractStatus, Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { ContractErrorCode } from '../../../core/constants/error-codes.constant';
import { PrismaService } from '../../../core/database/prisma.service';
import { ResourceNotFoundException } from '../../../core/exceptions/api.exception';

export const DOCTOR_ACCESSIBLE_CONTRACT_STATUSES: MedicalContractStatus[] = [
  'PENDING_DOCTOR_REVIEW',
  'PENDING_APPROVAL',
  'PAID_PENDING_APPROVAL',
  'PENDING_PAYMENT',
  'PENDING_ACTIVATION',
  'ACTIVE',
  'EXPIRED',
];

const latestContractSelect = {
  orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  take: 1,
  select: {
    id: true,
    contractNumber: true,
    contractStatus: true,
    startDate: true,
    endDate: true,
    servicePackage: { select: { packageName: true } },
    members: { select: { patientId: true } },
  },
} satisfies Prisma.FamilyUnit$medicalContractsArgs;

type LatestContractRow = {
  id: string;
  contractNumber: string;
  contractStatus: string;
  startDate: Date;
  endDate: Date;
  servicePackage: { packageName: string };
  members?: Array<{ patientId: string }>;
};

function toContract(contract: LatestContractRow | undefined) {
  return contract
    ? {
        id: contract.id,
        contractNumber: contract.contractNumber,
        status: contract.contractStatus,
        packageName: contract.servicePackage.packageName,
        startDate: contract.startDate,
        endDate: contract.endDate,
      }
    : null;
}

/**
 * Hộ gia đình có hợp đồng y tế với bác sĩ đang đăng nhập.
 * Mỗi bác sĩ phụ trách số ít gia đình (≤5) nên danh sách trả về toàn bộ, không phân trang.
 */
@Injectable()
export class DoctorFamiliesService {
  constructor(private readonly prisma: PrismaService) {}

  private familyWhere(actor: AuthenticatedUser): Prisma.FamilyUnitWhereInput {
    return {
      medicalContracts: {
        some: {
          doctor: { userId: actor.id },
          contractStatus: { in: DOCTOR_ACCESSIBLE_CONTRACT_STATUSES },
        },
      },
    };
  }

  private contractArgs(actor: AuthenticatedUser) {
    return {
      ...latestContractSelect,
      where: {
        doctor: { userId: actor.id },
        contractStatus: { in: DOCTOR_ACCESSIBLE_CONTRACT_STATUSES },
      },
    } satisfies Prisma.FamilyUnit$medicalContractsArgs;
  }

  async list(actor: AuthenticatedUser) {
    const rows = await this.prisma.familyUnit.findMany({
      where: this.familyWhere(actor),
      select: {
        id: true,
        homeAddress: true,
        status: true,
        representativeUser: { select: { fullName: true, phone: true } },
        _count: { select: { patients: { where: { status: 'ACTIVE' } } } },
        medicalContracts: this.contractArgs(actor),
      },
      orderBy: [{ representativeUser: { fullName: 'asc' } }, { id: 'asc' }],
    });

    return rows.map((row) => ({
      id: row.id,
      representativeName: row.representativeUser.fullName,
      representativePhone: row.representativeUser.phone,
      homeAddress: row.homeAddress,
      familyStatus: row.status,
      memberCount: row._count.patients,
      contract: toContract(row.medicalContracts[0]),
    }));
  }

  async detail(actor: AuthenticatedUser, familyId: string) {
    const row = await this.prisma.familyUnit.findFirst({
      where: { id: familyId, ...this.familyWhere(actor) },
      select: {
        id: true,
        homeAddress: true,
        emergencyPhone: true,
        status: true,
        representativeUser: { select: { fullName: true, phone: true } },
        medicalContracts: this.contractArgs(actor),
        patients: {
          where: { status: 'ACTIVE' },
          orderBy: [{ dateOfBirth: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            fullName: true,
            dateOfBirth: true,
            gender: true,
            relationshipToHead: true,
            bloodType: true,
            heightCm: true,
            weightKg: true,
            chronicDiseases: true,
            currentMedications: true,
            surgicalAndHospitalHistory: true,
            status: true,
            allergies: {
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                allergenType: true,
                allergenName: true,
                severity: true,
                clinicalManifestation: true,
              },
            },
            chronicConditions: {
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                conditionName: true,
                icd10Code: true,
                clinicalStatus: true,
                diagnosedAt: true,
                notes: true,
              },
            },
            documents: {
              orderBy: { recordedDate: 'desc' },
              select: {
                id: true,
                documentName: true,
                documentType: true,
                fileUrl: true,
                mimeType: true,
                notes: true,
                fileSizeKb: true,
                recordedDate: true,
              },
            },
          },
        },
      },
    });

    if (!row) {
      throw new ResourceNotFoundException(
        ContractErrorCode.FAMILY_UNIT_NOT_FOUND,
        'Không tìm thấy hộ gia đình.',
        'Hộ gia đình không tồn tại hoặc không có hợp đồng với bác sĩ.',
      );
    }

    const latestContract = row.medicalContracts[0] as
      | LatestContractRow
      | undefined;
    const enrolledPatientIds =
      latestContract?.members && latestContract.members.length > 0
        ? new Set(latestContract.members.map((m) => m.patientId))
        : null;
    const visiblePatients = row.patients.filter(
      (member) =>
        member.status !== 'INACTIVE' &&
        (!enrolledPatientIds || enrolledPatientIds.has(member.id)),
    );

    return {
      id: row.id,
      representativeName: row.representativeUser.fullName,
      representativePhone: row.representativeUser.phone,
      homeAddress: row.homeAddress,
      emergencyPhone: row.emergencyPhone,
      familyStatus: row.status,
      contract: toContract(latestContract),
      members: visiblePatients.map((member) => ({
        ...member,
        heightCm: member.heightCm != null ? Number(member.heightCm) : null,
        weightKg: member.weightKg != null ? Number(member.weightKg) : null,
        documents: (member.documents ?? []).map((doc) => ({
          ...doc,
          downloadPath: /^https?:\/\//i.test(doc.fileUrl)
            ? doc.fileUrl
            : `/api/v1/patients/${member.id}/documents/${doc.id}/file`,
        })),
      })),
    };
  }
}
