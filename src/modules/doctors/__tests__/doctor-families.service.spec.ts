import { BadRequestException } from '@nestjs/common';
import { Gender } from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { ResourceNotFoundException } from '../../../core/exceptions/api.exception';
import { DoctorFamiliesService } from '../services/doctor-families.service';

describe('DoctorFamiliesService (Item 3.1 validation & verification)', () => {
  const doctorActor: AuthenticatedUser = {
    id: 'doctor-user-1',
    role: 'DOCTOR',
    familyUnitId: null,
  };

  it('lọc bỏ hợp đồng bị hủy/từ chối trong familyWhere khi list và detail', async () => {
    const prisma = {
      familyUnit: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    await service.list(doctorActor);

    expect(prisma.familyUnit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          medicalContracts: {
            some: {
              doctor: { userId: doctorActor.id },
              contractStatus: {
                in: expect.arrayContaining(['ACTIVE', 'PENDING_APPROVAL']),
              },
            },
          },
        },
      }),
    );

    const passedStatuses =
      prisma.familyUnit.findMany.mock.calls[0][0].where.medicalContracts.some
        .contractStatus.in;
    expect(passedStatuses).not.toContain('CANCELLED');
    expect(passedStatuses).not.toContain('TERMINATED');
    expect(passedStatuses).not.toContain('APPROVAL_REJECTED');
    expect(passedStatuses).not.toContain('APPROVAL_EXPIRED');
  });

  it('verifyMember từ chối nếu bác sĩ không phụ trách hợp đồng hợp lệ', async () => {
    const prisma = {
      medicalContract: { findFirst: jest.fn().mockResolvedValue(null) },
      patient: { findFirst: jest.fn(), update: jest.fn() },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    await expect(
      service.verifyMember(doctorActor, 'fam-1', 'pat-1', {
        verificationStatus: 'VERIFIED',
      }),
    ).rejects.toThrow(ResourceNotFoundException);
  });

  it('verifyMember từ chối xác minh thành viên ngoài danh sách contract_members hoặc thiếu ngày sinh/giới tính', async () => {
    const prisma = {
      medicalContract: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'con-1',
          members: [{ patientId: 'pat-covered' }],
        }),
      },
      patient: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'pat-outside',
          fullName: 'Nguyễn Văn Ngoài',
          dateOfBirth: new Date('1990-01-01'),
          gender: Gender.MALE,
          relationshipToHead: 'OTHER',
          bloodType: null,
          chronicDiseases: null,
          status: 'ACTIVE',
        }),
        update: jest.fn(),
      },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    await expect(
      service.verifyMember(doctorActor, 'fam-1', 'pat-outside', {
        verificationStatus: 'VERIFIED',
      }),
    ).rejects.toThrow(BadRequestException);

    prisma.patient.findFirst.mockResolvedValue({
      id: 'pat-covered',
      fullName: 'Nguyễn Thiếu Hồ Sơ',
      dateOfBirth: null,
      gender: null,
      relationshipToHead: 'SELF',
      bloodType: null,
      chronicDiseases: null,
      status: 'ACTIVE',
    });
    await expect(
      service.verifyMember(doctorActor, 'fam-1', 'pat-covered', {
        verificationStatus: 'VERIFIED',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.patient.update).not.toHaveBeenCalled();
  });

  it('verifyMember cập nhật VERIFIED thành công khi thành viên thuộc hợp đồng và đủ thông tin', async () => {
    const prisma = {
      medicalContract: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'con-1',
          members: [{ patientId: 'pat-1' }],
        }),
      },
      patient: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'pat-1',
          fullName: 'Nguyễn Văn Đủ',
          dateOfBirth: new Date('1988-03-15'),
          gender: Gender.MALE,
          relationshipToHead: 'SELF',
          bloodType: 'O+',
          chronicDiseases: null,
          status: 'ACTIVE',
        }),
        update: jest.fn().mockResolvedValue({
          id: 'pat-1',
          fullName: 'Nguyễn Văn Đủ',
          dateOfBirth: new Date('1988-03-15'),
          gender: Gender.MALE,
          relationshipToHead: 'SELF',
          bloodType: 'O+',
          chronicDiseases: null,
          status: 'ACTIVE',
          verificationStatus: 'VERIFIED',
          verifiedAt: new Date(),
          verificationNote: null,
        }),
      },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    const result = await service.verifyMember(doctorActor, 'fam-1', 'pat-1', {
      verificationStatus: 'VERIFIED',
    });

    expect(result.verificationStatus).toBe('VERIFIED');
    expect(result.isCoveredByContract).toBe(true);
    expect(result.profileCompleteness.isComplete).toBe(true);
  });
});
