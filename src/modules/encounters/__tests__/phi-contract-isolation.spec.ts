import { NotFoundException } from '@nestjs/common';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import { PatientsRepositoryImpl } from '../../patients/repositories/impl/patients.repository.impl';
import { MedicalBooksService } from '../services/medical-books.service';
import { PrescriptionsService } from '../services/prescriptions.service';

describe('Strict Contract-Scoped PHI Isolation (Doctor A on Contract 1 vs Patient on Contract 2)', () => {
  const doctorAActor = {
    id: 'user-doc-a',
    role: 'DOCTOR' as const,
    familyUnitId: null,
  };

  it('hasContractAccessToFamily bắt buộc tồn tại contract_members tường minh (đóng nhánh fallback members: { none: {} })', async () => {
    const findFirstContract = jest.fn().mockResolvedValue(null);
    const findFirstIncident = jest.fn().mockResolvedValue(null);
    const prisma: any = {
      medicalContract: { findFirst: findFirstContract },
      doctorContinuityIncident: { findFirst: findFirstIncident },
    };
    const repo = new PatientsRepositoryImpl(prisma);

    const allowed = await repo.hasContractAccessToFamily(
      'fam-1',
      { id: 'user-doc-a', role: 'DOCTOR' },
      'patient-father-in-contract-2',
    );
    expect(allowed).toBe(false);
    expect(findFirstContract).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          familyId: 'fam-1',
          members: { some: { patientId: 'patient-father-in-contract-2' } },
        }),
      }),
    );
    // Đảm bảo không còn nhánh OR: [{ members: { none: {} } }]
    const whereArg = findFirstContract.mock.calls[0][0].where;
    expect(whereArg.OR).toBeUndefined();
  });

  it('saveHomeEnvironment từ chối điểm danh bệnh nhân chỉ thuộc Gói 2 trong buổi khám của Gói 1', async () => {
    const tx: any = {
      encounter: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'enc-contract-1',
          contractId: 'ctr-1',
          encounterType: 'HOME_VISIT',
          encounterStatus: 'ARRIVED',
          familyConfirmedArrivalAt: new Date(),
          contract: { familyId: 'fam-1' },
        }),
      },
      encounterHomeEnvironment: {
        upsert: jest.fn().mockResolvedValue({ id: 'env-1' }),
      },
      patient: {
        // Không tìm thấy patient-father trong contractMembers của ctr-1
        findMany: jest.fn().mockResolvedValue([]),
      },
      encounterParticipant: {
        findMany: jest.fn(),
        upsert: jest.fn(),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const service = new MedicalBooksService(prisma, {} as any);

    await expect(
      service.saveHomeEnvironment(doctorAActor, 'enc-contract-1', {
        participants: [
          {
            patientId: 'patient-father-in-contract-2',
            attendanceStatus: 'PRESENT',
          },
        ],
      } as any),
    ).rejects.toThrow(NotFoundException);

    expect(tx.patient.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['patient-father-in-contract-2'] },
        familyId: 'fam-1',
        status: 'ACTIVE',
        contractMembers: { some: { contractId: 'ctr-1' } },
      },
      select: { id: true },
    });
    expect(tx.encounterParticipant.upsert).not.toHaveBeenCalled();
  });

  it('updateVisitPatientProfile từ chối Bác sĩ A sửa nhân khẩu bệnh nhân chỉ thuộc Gói 2', async () => {
    const tx: any = {
      encounter: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'enc-contract-1',
          encounterType: 'HOME_VISIT',
          encounterStatus: 'ARRIVED',
          familyConfirmedArrivalAt: new Date(),
          scheduledDate: new Date(),
          scheduledTime: new Date(),
          participants: [],
          doctor: { doctorName: 'BS A', user: {}, facility: {} },
          contract: {
            id: 'ctr-1',
            familyId: 'fam-1',
            members: [{ patientId: 'patient-self-in-contract-1' }],
            familyUnit: {
              representativeUser: {
                id: 'u-rep',
                fullName: 'Minh',
                role: 'FAMILY_REP',
                status: 'ACTIVE',
              },
            },
          },
          clinicalEmrs: [],
        }),
      },
      patient: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const service = new PrescriptionsService(prisma);

    await expect(
      service.updateVisitPatientProfile(doctorAActor, 'enc-contract-1', {
        patientId: 'patient-father-in-contract-2',
        dateOfBirth: '1960-01-01',
      }),
    ).rejects.toThrow(BaseApiException);

    expect(tx.patient.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'patient-father-in-contract-2',
          familyId: 'fam-1',
          OR: expect.arrayContaining([
            { contractMembers: { some: { contractId: 'ctr-1' } } },
          ]),
        }),
      }),
    );
    expect(tx.patient.update).not.toHaveBeenCalled();
  });

  it('prescribeFamily từ chối Bác sĩ A kê đơn cho bệnh nhân chỉ thuộc Gói 2', async () => {
    const tx: any = {
      encounter: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'enc-contract-1',
          encounterType: 'HOME_VISIT',
          encounterStatus: 'ARRIVED',
          familyConfirmedArrivalAt: new Date(),
          scheduledDate: new Date(),
          scheduledTime: new Date(),
          participants: [],
          doctor: { doctorName: 'BS A', user: {}, facility: {} },
          contract: {
            id: 'ctr-1',
            familyId: 'fam-1',
            members: [{ patientId: 'patient-self-in-contract-1' }],
            familyUnit: {
              representativeUser: {
                id: 'u-rep',
                fullName: 'Minh',
                role: 'FAMILY_REP',
                status: 'ACTIVE',
              },
            },
          },
          clinicalEmrs: [
            {
              id: 'emr-1',
              patientId: 'patient-father-in-contract-2',
              isFinalized: true,
              patient: {
                id: 'patient-father-in-contract-2',
                fullName: 'Bố',
                familyId: 'fam-1',
              },
              prescriptions: [],
            },
          ],
        }),
      },
    };
    const prisma: any = {
      $transaction: jest.fn((cb: any) => cb(tx)),
    };
    const service = new PrescriptionsService(prisma);

    await expect(
      service.prescribeFamily(doctorAActor, 'fam-1', {
        prescriptions: [
          {
            encounterId: 'enc-contract-1',
            patientId: 'patient-father-in-contract-2',
            recipientUserId: 'u-rep',
            recipientAuthorized: true,
            items: [],
          },
        ],
      } as any),
    ).rejects.toThrow(BaseApiException);
  });
});
