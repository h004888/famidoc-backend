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

const DOCTOR_VISIBLE_CONTRACT_STATUSES: MedicalContractStatus[] = [
  'ACTIVE',
  'PENDING_ACTIVATION',
  'PAID_PENDING_APPROVAL',
  'PENDING_APPROVAL',
  'PENDING_PAYMENT',
  'EXPIRED',
];

const DOCTOR_VERIFY_CONTRACT_STATUSES: MedicalContractStatus[] = [
  'ACTIVE',
  'PENDING_ACTIVATION',
  'PAID_PENDING_APPROVAL',
  'PENDING_APPROVAL',
];

const latestContractSelect = {
  orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  take: 1,
  select: {
    id: true,
    contractNumber: true,
    contractStatus: true,
    memberCount: true,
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
  memberCount: number;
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
        memberCount: contract.memberCount,
        packageName: contract.servicePackage.packageName,
        startDate: contract.startDate,
        endDate: contract.endDate,
      }
    : null;
}

/**
 * Hộ gia đình có hợp đồng y tế hợp lệ với bác sĩ đang đăng nhập.
 * Loại trừ các hợp đồng đã bị hủy, thanh lý hoặc từ chối duyệt để tránh rò rỉ dữ liệu.
 */
@Injectable()
export class DoctorFamiliesService {
  constructor(private readonly prisma: PrismaService) {}

  private familyWhere(actor: AuthenticatedUser): Prisma.FamilyUnitWhereInput {
    return {
      medicalContracts: {
        some: {
          doctor: { userId: actor.id },
          contractStatus: { in: DOCTOR_VISIBLE_CONTRACT_STATUSES },
        },
      },
    };
  }

  private contractArgs(actor: AuthenticatedUser) {
    return {
      ...latestContractSelect,
      where: {
        doctor: { userId: actor.id },
        contractStatus: { in: DOCTOR_VISIBLE_CONTRACT_STATUSES },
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
          orderBy: [{ status: 'asc' }, { dateOfBirth: 'asc' }, { id: 'asc' }],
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
        },
      },
    });

    if (!row) {
      throw new ResourceNotFoundException(
        ContractErrorCode.FAMILY_UNIT_NOT_FOUND,
        'Không tìm thấy hộ gia đình.',
        'Hộ gia đình không tồn tại hoặc không có hợp đồng hợp lệ với bác sĩ.',
      );
    }

    const latestContract = row.medicalContracts[0];
    const coveredIds = new Set(
      (latestContract?.members ?? []).map((m) => m.patientId),
    );

    const members = row.patients.map((patient) => ({
      ...patient,
      isCoveredByContract:
        patient.status === 'ACTIVE' &&
        (coveredIds.size > 0 ? coveredIds.has(patient.id) : true),
      profileCompleteness: computeProfileCompleteness(patient),
    }));

    return {
      id: row.id,
      representativeName: row.representativeUser.fullName,
      representativePhone: row.representativeUser.phone,
      homeAddress: row.homeAddress,
      emergencyPhone: row.emergencyPhone,
      familyStatus: row.status,
      contract: toContract(latestContract),
      members,
    };
  }

  async verifyMember(
    actor: AuthenticatedUser,
    familyId: string,
    patientId: string,
    dto: VerifyPatientDto,
  ) {
    const contract = await this.prisma.medicalContract.findFirst({
      where: {
        familyId,
        doctor: { userId: actor.id },
        contractStatus: { in: DOCTOR_VERIFY_CONTRACT_STATUSES },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        members: { select: { patientId: true } },
      },
    });

    if (!contract) {
      throw new ResourceNotFoundException(
        ContractErrorCode.FAMILY_UNIT_NOT_FOUND,
        'Không tìm thấy hợp đồng chăm sóc hợp lệ với hộ gia đình này.',
        'Bác sĩ chỉ có thể xác minh thành viên thuộc hợp đồng mình đang phụ trách.',
      );
    }

    const patient = await this.prisma.patient.findFirst({
      where: { id: patientId, familyId },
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
    if (coveredIds.size > 0 && !coveredIds.has(patient.id)) {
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
