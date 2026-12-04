import {
  DOCTOR_ACCESSIBLE_CONTRACT_STATUSES,
  DoctorFamiliesService,
} from '../services/doctor-families.service';
import { ResourceNotFoundException } from '../../../core/exceptions/api.exception';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';

describe('DoctorFamiliesService', () => {
  const actor: AuthenticatedUser = {
    id: 'doctor-user-1',
    role: 'DOCTOR',
    familyUnitId: null,
  };

  it('trả đầy đủ tình trạng sức khỏe ban đầu (chỉ số, dị ứng, bệnh nền, thuốc, phẫu thuật, tài liệu) của thành viên hộ gia đình', async () => {
    const prisma = {
      familyUnit: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'fam-1',
          homeAddress: '12 Phố Huế, Hà Nội',
          emergencyPhone: '0909123456',
          status: 'ACTIVE',
          representativeUser: { fullName: 'Nguyễn Văn A', phone: '0909123456' },
          medicalContracts: [
            {
              id: 'ctr-1',
              contractNumber: 'MC001',
              contractStatus: 'ACTIVE',
              startDate: new Date('2026-12-01'),
              endDate: new Date('2027-12-01'),
              servicePackage: { packageName: 'Gói Gia Đình' },
            },
          ],
          patients: [
            {
              id: 'pat-1',
              fullName: 'Nguyễn Văn A',
              dateOfBirth: new Date('1960-04-12'),
              gender: 'MALE',
              relationshipToHead: 'SELF',
              bloodType: 'O+',
              heightCm: '168.5',
              weightKg: '65.0',
              chronicDiseases: 'Tăng huyết áp',
              currentMedications: 'Amlodipine 5mg sáng 1 viên',
              surgicalAndHospitalHistory: 'Mổ ruột thừa 2019',
              status: 'ACTIVE',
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
                  fileUrl: 'patient-documents/pat-1/lab.pdf',
                  mimeType: 'application/pdf',
                  notes: null,
                  fileSizeKb: 240,
                  recordedDate: new Date('2026-11-15'),
                },
              ],
            },
          ],
        }),
      },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    const result = await service.detail(actor, 'fam-1');

    expect(result.members).toHaveLength(1);
    expect(result.members[0]).toMatchObject({
      id: 'pat-1',
      heightCm: 168.5,
      weightKg: 65,
      currentMedications: 'Amlodipine 5mg sáng 1 viên',
      surgicalAndHospitalHistory: 'Mổ ruột thừa 2019',
      allergies: [
        expect.objectContaining({
          allergenName: 'Penicillin',
          severity: 'LIFE_THREATENING_ANAPHYLAXIS',
        }),
      ],
      chronicConditions: [
        expect.objectContaining({ conditionName: 'Tăng huyết áp', icd10Code: 'I10' }),
      ],
      documents: [
        expect.objectContaining({
          id: 'doc-1',
          downloadPath: '/api/v1/patients/pat-1/documents/doc-1/file',
        }),
      ],
    });
  });

  it('ném ResourceNotFoundException khi bác sĩ không phụ trách hộ gia đình', async () => {
    const prisma = {
      familyUnit: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    await expect(service.detail(actor, 'fam-other')).rejects.toThrow(
      ResourceNotFoundException,
    );
  });

  it('lọc bỏ hộ gia đình chỉ có hợp đồng APPROVAL_REJECTED, APPROVAL_EXPIRED, TERMINATED hoặc CANCELLED khỏi cả list và detail', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const findFirst = jest.fn().mockResolvedValue(null);
    const prisma = {
      familyUnit: {
        findMany,
        findFirst,
      },
    } as any;

    const service = new DoctorFamiliesService(prisma);
    await service.list(actor);
    await expect(service.detail(actor, 'fam-rejected')).rejects.toThrow(
      ResourceNotFoundException,
    );

    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).not.toContain('APPROVAL_REJECTED');
    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).not.toContain('APPROVAL_EXPIRED');
    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).not.toContain('TERMINATED');
    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).not.toContain('CANCELLED');
    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).toContain('ACTIVE');
    expect(DOCTOR_ACCESSIBLE_CONTRACT_STATUSES).toContain('PENDING_DOCTOR_REVIEW');

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          medicalContracts: {
            some: {
              doctor: { userId: actor.id },
              contractStatus: { in: DOCTOR_ACCESSIBLE_CONTRACT_STATUSES },
            },
          },
        },
      }),
    );
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'fam-rejected',
          medicalContracts: {
            some: {
              doctor: { userId: actor.id },
              contractStatus: { in: DOCTOR_ACCESSIBLE_CONTRACT_STATUSES },
            },
          },
        },
      }),
    );
  });
});
