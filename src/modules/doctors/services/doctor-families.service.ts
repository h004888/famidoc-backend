import { BadRequestException, Injectable } from '@nestjs/common';
import type { MedicalContractStatus, Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { ContractErrorCode } from '../../../core/constants/error-codes.constant';
import { PrismaService } from '../../../core/database/prisma.service';
import { ResourceNotFoundException } from '../../../core/exceptions/api.exception';
import type { VerifyPatientDto } from '../../patients/dtos/verify-patient.dto';
import {
  computeProfileCompleteness,
  isValidPatientFullName,
} from '../../patients/utils/profile-completeness.util';

export const DOCTOR_ACCESSIBLE_CONTRACT_STATUSES: MedicalContractStatus[] = [
  'PENDING_DOCTOR_REVIEW',
  'PENDING_APPROVAL',
  'PAID_PENDING_APPROVAL',
  'PENDING_PAYMENT',
  'PENDING_ACTIVATION',
  'ACTIVE',
  'EXPIRED',
];

const DOCTOR_VERIFY_CONTRACT_STATUSES: MedicalContractStatus[] = [
  'ACTIVE',
  'PENDING_ACTIVATION',
  'PAID_PENDING_APPROVAL',
  'PENDING_APPROVAL',
];

type ContractSummaryRow = {
  id: string;
  contractNumber: string;
  contractStatus: string;
  careGroupName: string | null;
  isProxyRegistration: boolean;
  homeVisitAddress: string | null;
  onSiteContactName: string | null;
  onSiteContactPhone: string | null;
  onSiteContactRelation: string | null;
  memberCount: number;
  startDate: Date;
  endDate: Date;
  servicePackage: { packageName: string };
};

function toContract(contract: ContractSummaryRow) {
  return {
    id: contract.id,
    contractNumber: contract.contractNumber,
    status: contract.contractStatus,
    memberCount: contract.memberCount,
    careGroupName: contract.careGroupName ?? null,
    isProxyRegistration: Boolean(contract.isProxyRegistration),
    homeVisitAddress: contract.homeVisitAddress ?? null,
    onSiteContactName: contract.onSiteContactName ?? null,
    onSiteContactPhone: contract.onSiteContactPhone ?? null,
    onSiteContactRelation: contract.onSiteContactRelation ?? null,
    packageName: contract.servicePackage.packageName,
    startDate: contract.startDate,
    endDate: contract.endDate,
  };
}

function buildOnSiteContact(row: {
  onSiteContactName?: string | null;
  onSiteContactPhone?: string | null;
  onSiteContactRelation?: string | null;
}) {
  if (row.onSiteContactName?.trim() && row.onSiteContactPhone?.trim()) {
    return {
      name: row.onSiteContactName.trim(),
      phone: row.onSiteContactPhone.trim(),
      relation: row.onSiteContactRelation?.trim() || null,
    };
  }
  return null;
}

/**
 * Danh sách nhóm chăm sóc (hợp đồng y tế) bác sĩ đang phụ trách.
 * Định danh theo từng `contractId` độc lập để hỗ trợ 1 bác sĩ chăm nhiều gói của cùng 1 tài khoản,
 * đồng thời hỗ trợ xác minh hồ sơ thành viên trong đúng phạm vi `contract_members`.
 */
@Injectable()
export class DoctorFamiliesService {
  constructor(private readonly prisma: PrismaService) {}

  private contractScopeWhere(
    actor: AuthenticatedUser,
  ): Prisma.MedicalContractWhereInput {
    return {
      doctor: { userId: actor.id },
      contractStatus: { in: DOCTOR_ACCESSIBLE_CONTRACT_STATUSES },
    };
  }

  async list(actor: AuthenticatedUser) {
    const rows = await this.prisma.medicalContract.findMany({
      where: this.contractScopeWhere(actor),
      select: {
        id: true,
        familyId: true,
        contractNumber: true,
        contractStatus: true,
        careGroupName: true,
        isProxyRegistration: true,
        homeVisitAddress: true,
        onSiteContactName: true,
        onSiteContactPhone: true,
        onSiteContactRelation: true,
        memberCount: true,
        startDate: true,
        endDate: true,
        servicePackage: { select: { packageName: true } },
        familyUnit: {
          select: {
            id: true,
            homeAddress: true,
            emergencyPhone: true,
            status: true,
            representativeUser: { select: { fullName: true, phone: true } },
          },
        },
        members: {
          where: { patient: { status: 'ACTIVE' } },
          select: { patientId: true },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    return rows.map((row) => {
      const resolvedAddress =
        row.homeVisitAddress?.trim() || row.familyUnit.homeAddress;
      const onSiteContact = buildOnSiteContact(row);
      return {
        id: row.id,
        contractId: row.id,
        familyId: row.familyId,
        careGroupName:
          row.careGroupName?.trim() || row.servicePackage.packageName,
        isProxyRegistration: Boolean(row.isProxyRegistration),
        representativeName: row.familyUnit.representativeUser.fullName,
        representativePhone: row.familyUnit.representativeUser.phone,
        representative: {
          fullName: row.familyUnit.representativeUser.fullName,
          phone: row.familyUnit.representativeUser.phone,
        },
        onSiteContact,
        homeVisitAddress: resolvedAddress,
        homeAddress: resolvedAddress,
        familyStatus: row.familyUnit.status,
        memberCount: row.members.length || row.memberCount,
        contract: toContract(row),
      };
    });
  }

  async detail(actor: AuthenticatedUser, contractIdOrFamilyId: string) {
    const row = await this.prisma.medicalContract.findFirst({
      where: {
        OR: [{ id: contractIdOrFamilyId }, { familyId: contractIdOrFamilyId }],
        ...this.contractScopeWhere(actor),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        familyId: true,
        contractNumber: true,
        contractStatus: true,
        careGroupName: true,
        isProxyRegistration: true,
        homeVisitAddress: true,
        onSiteContactName: true,
        onSiteContactPhone: true,
        onSiteContactRelation: true,
        memberCount: true,
        startDate: true,
        endDate: true,
        servicePackage: { select: { packageName: true } },
        familyUnit: {
          select: {
            id: true,
            homeAddress: true,
            emergencyPhone: true,
            status: true,
            representativeUser: { select: { fullName: true, phone: true } },
          },
        },
        members: {
          where: { patient: { status: 'ACTIVE' } },
          orderBy: [
            { patient: { dateOfBirth: 'asc' } },
            { patient: { id: 'asc' } },
          ],
          select: {
            patientId: true,
            patient: {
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
                verificationStatus: true,
                verifiedAt: true,
                verificationNote: true,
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
        },
      },
    });

    if (!row) {
      throw new ResourceNotFoundException(
        ContractErrorCode.FAMILY_UNIT_NOT_FOUND,
        'Không tìm thấy nhóm chăm sóc.',
        'Hợp đồng chăm sóc không tồn tại hoặc không thuộc phạm vi phụ trách của bác sĩ.',
      );
    }

    const resolvedAddress =
      row.homeVisitAddress?.trim() || row.familyUnit.homeAddress;
    const onSiteContact = buildOnSiteContact(row);
    const visiblePatients = row.members
      .map((m) => m.patient)
      .filter((member) => member && member.status !== 'INACTIVE');

    return {
      id: row.id,
      contractId: row.id,
      familyId: row.familyId,
      careGroupName:
        row.careGroupName?.trim() || row.servicePackage.packageName,
      isProxyRegistration: Boolean(row.isProxyRegistration),
      representativeName: row.familyUnit.representativeUser.fullName,
      representativePhone: row.familyUnit.representativeUser.phone,
      representative: {
        fullName: row.familyUnit.representativeUser.fullName,
        phone: row.familyUnit.representativeUser.phone,
      },
      onSiteContact,
      homeVisitAddress: resolvedAddress,
      homeAddress: resolvedAddress,
      emergencyPhone: onSiteContact?.phone ?? row.familyUnit.emergencyPhone,
      familyStatus: row.familyUnit.status,
      memberCount: visiblePatients.length || row.memberCount,
      contract: toContract(row),
      members: visiblePatients.map((member) => ({
        ...member,
        heightCm: member.heightCm != null ? Number(member.heightCm) : null,
        weightKg: member.weightKg != null ? Number(member.weightKg) : null,
        isCoveredByContract: true,
        profileCompleteness: computeProfileCompleteness(member),
        documents: (member.documents ?? []).map((doc) => ({
          ...doc,
          downloadPath: /^https?:\/\//i.test(doc.fileUrl)
            ? doc.fileUrl
            : `/api/v1/patients/${member.id}/documents/${doc.id}/file`,
        })),
      })),
    };
  }

  async verifyMember(
    actor: AuthenticatedUser,
    contractIdOrFamilyId: string,
    patientId: string,
    dto: VerifyPatientDto,
  ) {
    const contract = await this.prisma.medicalContract.findFirst({
      where: {
        OR: [{ id: contractIdOrFamilyId }, { familyId: contractIdOrFamilyId }],
        doctor: { userId: actor.id },
        contractStatus: { in: DOCTOR_VERIFY_CONTRACT_STATUSES },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        familyId: true,
        members: { select: { patientId: true } },
      },
    });

    if (!contract) {
      throw new ResourceNotFoundException(
        ContractErrorCode.FAMILY_UNIT_NOT_FOUND,
        'Không tìm thấy hợp đồng chăm sóc hợp lệ với nhóm chăm sóc này.',
        'Bác sĩ chỉ có thể xác minh thành viên thuộc hợp đồng mình đang phụ trách.',
      );
    }

    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, familyId: contract.familyId },
      select: {
        id: true,
        fullName: true,
        dateOfBirth: true,
        gender: true,
        relationshipToHead: true,
        bloodType: true,
        chronicDiseases: true,
        status: true,
      },
    });

    if (!patient) {
      throw new ResourceNotFoundException(
        ContractErrorCode.PATIENT_NOT_IN_FAMILY,
        'Không tìm thấy thành viên trong hộ gia đình.',
      );
    }

    if (patient.status !== 'ACTIVE') {
      throw new BadRequestException(
        'Không thể xác minh thành viên đã ngừng theo dõi (INACTIVE).',
      );
    }

    const coveredIds = new Set(contract.members.map((m) => m.patientId));
    if (!coveredIds.has(patient.id)) {
      throw new BadRequestException(
        'Thành viên này không nằm trong danh sách thành viên được bảo vệ của hợp đồng.',
      );
    }

    const completeness = computeProfileCompleteness(patient);
    if (dto.verificationStatus === 'VERIFIED') {
      if (
        !completeness.isComplete ||
        !isValidPatientFullName(patient.fullName) ||
        !(patient.relationshipToHead || '').trim()
      ) {
        throw new BadRequestException(
          'Hồ sơ thành viên chưa đầy đủ thông tin (cần họ tên hợp lệ, ngày sinh, giới tính và quan hệ với chủ hộ) nên chưa thể xác minh.',
        );
      }
    }

    if (
      dto.verificationStatus === 'NEEDS_CORRECTION' &&
      !dto.verificationNote?.trim()
    ) {
      throw new BadRequestException(
        'Vui lòng nhập ghi chú lý do cần gia đình chỉnh sửa thông tin.',
      );
    }

    const updated = await this.prisma.patient.update({
      where: { id: patient.id },
      data: {
        verificationStatus: dto.verificationStatus,
        verifiedByUserId: actor.id,
        verifiedAt: new Date(),
        verificationNote: dto.verificationNote?.trim() || null,
      },
      select: {
        id: true,
        fullName: true,
        dateOfBirth: true,
        gender: true,
        relationshipToHead: true,
        bloodType: true,
        chronicDiseases: true,
        status: true,
        verificationStatus: true,
        verifiedAt: true,
        verificationNote: true,
      },
    });

    return {
      ...updated,
      isCoveredByContract: true,
      profileCompleteness: computeProfileCompleteness(updated),
    };
  }
}
