import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { MedicalBooksService } from '../services/medical-books.service';

describe('MedicalBooksService contractId isolation', () => {
  const familyRep: AuthenticatedUser = {
    id: 'rep-user-1',
    role: 'FAMILY_REP',
    familyUnitId: 'fam-1',
  };

  function buildService() {
    const prisma: any = {
      medicalContract: {
        findFirst: jest.fn(),
      },
      familyUnit: {
        findMany: jest.fn(),
      },
      patient: {
        findFirst: jest.fn(),
      },
      encounter: {
        findMany: jest.fn(),
      },
      prescription: {
        findMany: jest.fn(),
      },
      referralOrder: {
        findMany: jest.fn(),
      },
      patientDocument: {
        findMany: jest.fn(),
      },
      auditLog: {
        create: jest.fn(),
      },
    };
    const storage: any = {};
    return {
      service: new MedicalBooksService(prisma, storage),
      prisma,
    };
  }

  it('families() scopes patients and contract to Contract B when contractId is provided', async () => {
    const { service, prisma } = buildService();
    prisma.medicalContract.findFirst.mockResolvedValue({
      id: 'contract-b',
      familyUnit: { representativeUserId: 'rep-user-1' },
    });
    prisma.familyUnit.findMany.mockResolvedValue([
      {
        id: 'fam-1',
        homeAddress: '10 Nguyễn Thị Thập, Q.7',
        representativeUser: { fullName: 'Nguyễn Minh' },
        patients: [
          {
            id: 'pat-b1',
            fullName: 'Ông Ngoại',
            dateOfBirth: new Date('1950-01-01'),
            relationshipToHead: 'GRANDPARENT',
          },
        ],
        medicalContracts: [
          {
            id: 'contract-b',
            contractNumber: 'MC-B',
            contractStatus: 'ACTIVE',
            startDate: new Date('2026-01-01'),
            endDate: new Date('2027-01-01'),
            homeVisitAddress: '45 Nguyễn Đình Chiểu, Q.3',
            remainingHomeVisits: 5,
            remainingTelehealth: 10,
            servicePackage: {
              packageName: 'Gói Lão Khoa',
              periodicVisitsQuota: 6,
              telehealthQuota: 12,
            },
          },
        ],
      },
    ]);

    const res = await service.families(familyRep, 1, 'contract-b');

    expect(prisma.familyUnit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          representativeUserId: 'rep-user-1',
          medicalContracts: { some: { id: 'contract-b' } },
        }),
        select: expect.objectContaining({
          patients: expect.objectContaining({
            where: expect.objectContaining({
              contractMembers: { some: { contractId: 'contract-b' } },
            }),
          }),
          medicalContracts: expect.objectContaining({
            where: { id: 'contract-b' },
            take: 1,
          }),
        }),
      }),
    );
    expect(res.items).toHaveLength(1);
    expect(res.items[0].contract?.id).toBe('contract-b');
    expect(res.items[0].members.map((m: any) => m.id)).toEqual(['pat-b1']);
  });

  it('families() sorts SELF representative first ahead of other members', async () => {
    const { service, prisma } = buildService();
    prisma.familyUnit.findMany.mockResolvedValue([
      {
        id: 'fam-1',
        homeAddress: '10 Nguyễn Thị Thập, Q.7',
        representativeUser: { fullName: 'Nguyễn Minh' },
        patients: [
          {
            id: 'pat-child',
            fullName: 'An Nhiên',
            dateOfBirth: new Date('2015-01-01'),
            relationshipToHead: 'CHILD',
          },
          {
            id: 'pat-self',
            fullName: 'Trần Văn Minh',
            dateOfBirth: new Date('1985-01-01'),
            relationshipToHead: 'SELF',
          },
        ],
        medicalContracts: [
          {
            id: 'contract-a',
            contractNumber: 'MC-A',
            contractStatus: 'ACTIVE',
            startDate: new Date('2026-01-01'),
            endDate: new Date('2027-01-01'),
            homeVisitAddress: null,
            remainingHomeVisits: 2,
            remainingTelehealth: 4,
            servicePackage: {
              packageName: 'Gói Cơ Bản',
              periodicVisitsQuota: 2,
              telehealthQuota: 4,
            },
          },
        ],
      },
    ]);

    const res = await service.families(familyRep, 1);
    expect(res.items[0].members.map((m: any) => m.id)).toEqual([
      'pat-self',
      'pat-child',
    ]);
  });

  it('families() without contractId returns one entry per active contract for FAMILY_REP', async () => {
    const { service, prisma } = buildService();
    const makeContract = (id: string, status: string) => ({
      id,
      contractNumber: `MC-${id}`,
      contractStatus: status,
      startDate: new Date('2026-01-01'),
      endDate: new Date('2027-01-01'),
      homeVisitAddress: null,
      remainingHomeVisits: 1,
      remainingTelehealth: 1,
      servicePackage: {
        packageName: `Gói ${id}`,
        periodicVisitsQuota: 2,
        telehealthQuota: 2,
      },
    });
    prisma.familyUnit.findMany.mockResolvedValue([
      {
        id: 'fam-1',
        homeAddress: 'HCM',
        representativeUser: { fullName: 'Nguyễn Minh' },
        patients: [],
        medicalContracts: [
          makeContract('a', 'ACTIVE'),
          makeContract('b', 'ACTIVE'),
          makeContract('c', 'EXPIRED'),
        ],
      },
    ]);

    const res = await service.families(familyRep, 1);

    expect(res.items.map((item: any) => item.contract?.id)).toEqual([
      'a',
      'b',
    ]);
  });

  it('rejects with 403 Forbidden when FAMILY_REP queries contractId owned by another family', async () => {
    const { service, prisma } = buildService();
    prisma.medicalContract.findFirst.mockResolvedValue({
      id: 'contract-other',
      familyUnit: { representativeUserId: 'other-user-999' },
    });

    await expect(
      service.families(familyRep, 1, 'contract-other'),
    ).rejects.toThrow(ForbiddenException);
    expect(prisma.familyUnit.findMany).not.toHaveBeenCalled();
  });

  it('patientVisits() filters encounters by contractId and membership', async () => {
    const { service, prisma } = buildService();
    prisma.medicalContract.findFirst.mockResolvedValue({
      id: 'contract-b',
      familyUnit: { representativeUserId: 'rep-user-1' },
    });
    prisma.patient.findFirst.mockResolvedValue({ id: 'pat-b1' });
    prisma.encounter.findMany.mockResolvedValue([]);

    await service.patientVisits(familyRep, 'fam-1', 'pat-b1', 1, 'contract-b');

    expect(prisma.patient.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'pat-b1',
          familyId: 'fam-1',
          contractMembers: { some: { contractId: 'contract-b' } },
        }),
      }),
    );
    expect(prisma.encounter.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([{ contractId: 'contract-b' }]),
        }),
      }),
    );
  });

  it('patientTimeline() scopes encounters, prescriptions, and referrals to contractId', async () => {
    const { service, prisma } = buildService();
    prisma.medicalContract.findFirst.mockResolvedValue({
      id: 'contract-a',
      familyUnit: { representativeUserId: 'rep-user-1' },
    });
    prisma.patient.findFirst.mockResolvedValue({ id: 'pat-a1' });
    prisma.encounter.findMany.mockResolvedValue([]);
    prisma.prescription.findMany.mockResolvedValue([]);
    prisma.referralOrder.findMany.mockResolvedValue([]);
    prisma.patientDocument.findMany.mockResolvedValue([]);

    await service.patientTimeline(familyRep, 'fam-1', 'pat-a1', {
      limit: 20,
      contractId: 'contract-a',
    });

    expect(prisma.encounter.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            expect.objectContaining({
              AND: expect.arrayContaining([{ contractId: 'contract-a' }]),
            }),
          ]),
        }),
      }),
    );
    expect(prisma.prescription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          AND: expect.arrayContaining([
            expect.objectContaining({
              clinicalEmr: expect.objectContaining({
                encounter: expect.objectContaining({
                  AND: expect.arrayContaining([{ contractId: 'contract-a' }]),
                }),
              }),
            }),
          ]),
        }),
      }),
    );
  });
});
