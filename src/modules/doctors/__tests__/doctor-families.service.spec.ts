import { BadRequestException } from '@nestjs/common';
import { Gender } from '@prisma/client';
import {
  DOCTOR_ACCESSIBLE_CONTRACT_STATUSES,
  DoctorFamiliesService,
} from '../services/doctor-families.service';
import { ResourceNotFoundException } from '../../../core/exceptions/api.exception';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';

describe('DoctorFamiliesService (Contract-Centric Multi-Contract & Member Verification)', () => {
  const actor: AuthenticatedUser = {
    id: 'doctor-user-1',
    role: 'DOCTOR',
    familyUnitId: null,
  };

  it('list(): trả tách biệt 2 mục theo contractId khi 1 bác sĩ chăm 2 gói của cùng 1 tài khoản FAMILY_REP', async () => {
    const prisma = {
      medicalContract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ctr-1',
            familyId: 'fam-1',
            contractNumber: 'MC-001',
            contractStatus: 'ACTIVE',
            careGroupName: 'Gia đình nhỏ Q.7',
            isProxyRegistration: false,
            homeVisitAddress: '10 Nguyễn Thị Thập, Q.7, TP.HCM',
            onSiteContactName: null,
            onSiteContactPhone: null,
            onSiteContactRelation: null,
            memberCount: 4,
            startDate: new Date('2026-12-01'),
            endDate: new Date('2027-12-01'),
            servicePackage: { packageName: 'Gói Gia Đình' },
            familyUnit: {
              id: 'fam-1',
              homeAddress: '10 Nguyễn Thị Thập, Q.7, TP.HCM',
              emergencyPhone: '0909111222',
              status: 'ACTIVE',
              representativeUser: {
                fullName: 'Nguyễn Minh',
                phone: '0909111222',
              },
            },
            members: [
              { patientId: 'p-1' },
              { patientId: 'p-2' },
              { patientId: 'p-3' },
              { patientId: 'p-4' },
            ],
          },
          {
            id: 'ctr-2',
            familyId: 'fam-1',
            contractNumber: 'MC-002',
            contractStatus: 'ACTIVE',
            careGroupName: 'Bố mẹ Q.3',
            isProxyRegistration: true,
            homeVisitAddress: '45 Nguyễn Đình Chiểu, Q.3, TP.HCM',
            onSiteContactName: 'Nguyễn Văn Bố',
            onSiteContactPhone: '0912345678',
            onSiteContactRelation: 'Bố',
            memberCount: 2,
            startDate: new Date('2026-12-05'),
            endDate: new Date('2027-12-05'),
            servicePackage: { packageName: 'Gói Lão Khoa' },
            familyUnit: {
              id: 'fam-1',
              homeAddress: '10 Nguyễn Thị Thập, Q.7, TP.HCM',
              emergencyPhone: '0909111222',
              status: 'ACTIVE',
              representativeUser: {
                fullName: 'Nguyễn Minh',
                phone: '0909111222',
              },
            },
            members: [{ patientId: 'p-father' }, { patientId: 'p-mother' }],
          },
        ]),
      },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    const items = await service.list(actor);

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: 'ctr-1',
      contractId: 'ctr-1',
      familyId: 'fam-1',
      careGroupName: 'Gia đình nhỏ Q.7',
      isProxyRegistration: false,
      homeVisitAddress: '10 Nguyễn Thị Thập, Q.7, TP.HCM',
      memberCount: 4,
      onSiteContact: null,
    });
    expect(items[1]).toMatchObject({
      id: 'ctr-2',
      contractId: 'ctr-2',
      familyId: 'fam-1',
      careGroupName: 'Bố mẹ Q.3',
      isProxyRegistration: true,
      homeVisitAddress: '45 Nguyễn Đình Chiểu, Q.3, TP.HCM',
      memberCount: 2,
      representative: { fullName: 'Nguyễn Minh', phone: '0909111222' },
      onSiteContact: {
        name: 'Nguyễn Văn Bố',
        phone: '0912345678',
        relation: 'Bố',
      },
    });
  });

  it('detail(): trả đúng thành viên thuộc contract_members, địa chỉ khám riêng và cả người đại diện + đầu mối tại điểm khám', async () => {
    const prisma = {
      medicalContract: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'ctr-2',
          familyId: 'fam-1',
          contractNumber: 'MC-002',
          contractStatus: 'ACTIVE',
          careGroupName: 'Bố mẹ Q.3',
          isProxyRegistration: true,
          homeVisitAddress: '45 Nguyễn Đình Chiểu, Q.3, TP.HCM',
          onSiteContactName: 'Nguyễn Văn Bố',
          onSiteContactPhone: '0912345678',
          onSiteContactRelation: 'Bố',
          memberCount: 2,
          startDate: new Date('2026-12-01'),
          endDate: new Date('2027-12-01'),
          servicePackage: { packageName: 'Gói Lão Khoa' },
          familyUnit: {
            id: 'fam-1',
            homeAddress: '10 Nguyễn Thị Thập, Q.7, TP.HCM',
            emergencyPhone: '0909111222',
            status: 'ACTIVE',
            representativeUser: { fullName: 'Nguyễn Minh', phone: '0909111222' },
          },
          members: [
            {
              patientId: 'pat-father',
              patient: {
                id: 'pat-father',
                fullName: 'Nguyễn Văn Bố',
                dateOfBirth: new Date('1960-04-12'),
                gender: Gender.MALE,
                relationshipToHead: 'FATHER',
                bloodType: 'O+',
                heightCm: '168.5',
                weightKg: '65.0',
                chronicDiseases: 'Tăng huyết áp',
                currentMedications: 'Amlodipine 5mg sáng 1 viên',
                surgicalAndHospitalHistory: 'Mổ ruột thừa 2019',
                status: 'ACTIVE',
                verificationStatus: 'UNVERIFIED',
                verifiedAt: null,
                verificationNote: null,
                allergies: [
                  {
                    id: 'alg-1',
                    allergenType: 'DRUG',
                    allergenName: 'Penicillin',
                    severity: 'LIFE_THREATENING_ANAPHYLAXIS',
                    clinicalManifestation: 'Sốc phản vệ',
                  },
                ],
                chronicConditions: [
                  {
                    id: 'cc-1',
                    conditionName: 'Tăng huyết áp',
                    icd10Code: 'I10',
                    clinicalStatus: 'CONTROLLED',
                    diagnosedAt: new Date('2022-01-10'),
                    notes: 'Đang uống thuốc đều',
                  },
                ],
                documents: [
                  {
                    id: 'doc-1',
                    documentName: 'Kết quả xét nghiệm máu',
                    documentType: 'LAB_RESULT',
                    fileUrl: 'patient-documents/pat-father/lab.pdf',
                    mimeType: 'application/pdf',
                    notes: null,
                    fileSizeKb: 240,
                    recordedDate: new Date('2026-11-15'),
                  },
                ],
              },
            },
          ],
        }),
      },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    const result = await service.detail(actor, 'ctr-2');

    expect(result.id).toBe('ctr-2');
    expect(result.contractId).toBe('ctr-2');
    expect(result.familyId).toBe('fam-1');
    expect(result.careGroupName).toBe('Bố mẹ Q.3');
    expect(result.homeVisitAddress).toBe('45 Nguyễn Đình Chiểu, Q.3, TP.HCM');
    expect(result.homeAddress).toBe('45 Nguyễn Đình Chiểu, Q.3, TP.HCM');
    expect(result.representative).toEqual({
      fullName: 'Nguyễn Minh',
      phone: '0909111222',
    });
    expect(result.onSiteContact).toEqual({
      name: 'Nguyễn Văn Bố',
      phone: '0912345678',
      relation: 'Bố',
    });
    expect(result.members).toHaveLength(1);
    expect(result.members[0]).toMatchObject({
      id: 'pat-father',
      heightCm: 168.5,
      weightKg: 65,
      isCoveredByContract: true,
      documents: [
        expect.objectContaining({
          id: 'doc-1',
          downloadPath: '/api/v1/patients/pat-father/documents/doc-1/file',
        }),
      ],
    });
  });

  it('ném ResourceNotFoundException khi bác sĩ không phụ trách hợp đồng', async () => {
    const prisma = {
      medicalContract: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    await expect(service.detail(actor, 'ctr-other')).rejects.toThrow(
      ResourceNotFoundException,
    );
  });

  it('lọc bỏ hợp đồng APPROVAL_REJECTED, APPROVAL_EXPIRED, TERMINATED hoặc CANCELLED khỏi cả list và detail', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const findFirst = jest.fn().mockResolvedValue(null);
    const prisma = {
      medicalContract: {
        findMany,
        findFirst,
      },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    await service.list(actor);
    await expect(service.detail(actor, 'ctr-rejected')).rejects.toThrow(
      ResourceNotFoundException,
    );

    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).not.toContain(
      'APPROVAL_REJECTED',
    );
    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).not.toContain(
      'APPROVAL_EXPIRED',
    );
    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).not.toContain('EXPIRED');
    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).not.toContain('TERMINATED');
    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).not.toContain('CANCELLED');
    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).toContain('ACTIVE');
    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).toContain(
      'PENDING_DOCTOR_REVIEW',
    );
  });

  it('verifyMember từ chối nếu bác sĩ không phụ trách hợp đồng hợp lệ', async () => {
    const prisma = {
      medicalContract: { findFirst: jest.fn().mockResolvedValue(null) },
      patient: { findFirst: jest.fn(), update: jest.fn() },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    await expect(
      service.verifyMember(actor, 'ctr-1', 'pat-1', {
        verificationStatus: 'VERIFIED',
      }),
    ).rejects.toThrow(ResourceNotFoundException);
  });

  it('verifyMember từ chối xác minh thành viên ngoài danh sách contract_members hoặc thiếu ngày sinh/giới tính', async () => {
    const prisma = {
      medicalContract: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'con-1',
          familyId: 'fam-1',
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
      service.verifyMember(actor, 'con-1', 'pat-outside', {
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
      service.verifyMember(actor, 'con-1', 'pat-covered', {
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
          familyId: 'fam-1',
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
    const result = await service.verifyMember(actor, 'con-1', 'pat-1', {
      verificationStatus: 'VERIFIED',
    });

    expect(result.verificationStatus).toBe('VERIFIED');
    expect(result.isCoveredByContract).toBe(true);
    expect(result.profileCompleteness.isComplete).toBe(true);
  });
});
