import type { Prisma } from '@prisma/client';
import { PrismaContractsSession } from '../repositories/impl/contracts.repository.impl';
import type { IContractsRepository } from '../repositories/interfaces/contracts.repository.interface';
import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';

describe('Family Gate Status (hasHistoricalContracts)', () => {
  const familyActor = {
    id: 'user-rep-1',
    role: 'FAMILY_REP' as const,
    familyUnitId: 'fam-1',
  };

  it('returns hasHistoricalContracts=false when familyId is missing', async () => {
    const repository = {
      transaction: async (work: (session: any) => Promise<any>) =>
        work({
          findFamilyByRepresentativeUserId: jest.fn().mockResolvedValue(null),
          findFamilyGateStatus: jest.fn(),
        }),
    } as unknown as IContractsRepository;

    const service = new ContractsServiceImpl(repository);
    const result = await service.getFamilyGateStatus({
      id: 'user-rep-new',
      role: 'FAMILY_REP',
      familyUnitId: null,
    });

    expect(result).toMatchObject({
      hasActiveContract: false,
      hasHistoricalContracts: false,
      activeContract: null,
      pendingContract: null,
    });
  });

  it('returns hasHistoricalContracts=true from PrismaContractsSession when EXPIRED/TERMINATED contracts exist', async () => {
    const tx = {
      medicalContract: {
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(1),
      },
      familyUnit: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'fam-1',
          homeAddress: '123 Lê Lợi',
          emergencyPhone: '0901234567',
          representativeUser: { fullName: 'Nguyễn Văn An' },
        }),
      },
      patient: {
        count: jest.fn().mockResolvedValue(2),
      },
    } as unknown as Prisma.TransactionClient;

    const session = new PrismaContractsSession(tx);
    const gate = await session.findFamilyGateStatus('fam-1');
    expect(gate.hasHistoricalContracts).toBe(true);

    const repository = {
      transaction: async (work: (s: any) => Promise<any>) => work(session),
    } as unknown as IContractsRepository;
    const service = new ContractsServiceImpl(repository);
    const result = await service.getFamilyGateStatus(familyActor);

    expect(result).toMatchObject({
      hasActiveContract: false,
      hasHistoricalContracts: true,
    });
  });

  it('returns hasHistoricalContracts=false when family has never had any historical contracts', async () => {
    const tx = {
      medicalContract: {
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
      },
      familyUnit: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'fam-1',
          homeAddress: '123 Lê Lợi',
          emergencyPhone: '0901234567',
          representativeUser: { fullName: 'Nguyễn Văn An' },
        }),
      },
      patient: {
        count: jest.fn().mockResolvedValue(0),
      },
    } as unknown as Prisma.TransactionClient;

    const session = new PrismaContractsSession(tx);
    const repository = {
      transaction: async (work: (s: any) => Promise<any>) => work(session),
    } as unknown as IContractsRepository;
    const service = new ContractsServiceImpl(repository);
    const result = await service.getFamilyGateStatus(familyActor);

    expect(result).toMatchObject({
      hasActiveContract: false,
      hasHistoricalContracts: false,
    });
  });

  it('preserves activeContract fields and returns hasHistoricalContracts when ACTIVE contract exists', async () => {
    const tx = {
      medicalContract: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'ctr-active-1',
            contractNumber: 'HD-2026-0042',
            memberCount: 4,
            endDate: new Date('2027-01-31T00:00:00.000Z'),
            servicePackage: {
              packageName: 'Gói Đồng Hành Gia Đình',
              description: 'Mô tả gói',
            },
            facility: { facilityName: 'BV Chợ Rẫy', hotline: '02838554137' },
            doctor: null,
          })
          .mockResolvedValueOnce(null),
        count: jest.fn().mockResolvedValue(0),
      },
      familyUnit: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'fam-1',
          homeAddress: '123 Lê Lợi',
          emergencyPhone: '0901234567',
          representativeUser: { fullName: 'Nguyễn Văn An' },
        }),
      },
      patient: {
        count: jest.fn().mockResolvedValue(4),
      },
    } as unknown as Prisma.TransactionClient;

    const session = new PrismaContractsSession(tx);
    const repository = {
      transaction: async (work: (s: any) => Promise<any>) => work(session),
    } as unknown as IContractsRepository;
    const service = new ContractsServiceImpl(repository);
    const result = await service.getFamilyGateStatus(familyActor);

    expect(result).toMatchObject({
      hasActiveContract: true,
      hasHistoricalContracts: false,
      activeContract: {
        id: 'ctr-active-1',
        contractNumber: 'HD-2026-0042',
        memberCount: 4,
        packageName: 'Gói Đồng Hành Gia Đình',
      },
      openContractCount: 1,
      maxOpenContracts: null,
    });
  });

  it('returns activeContracts[], pendingContracts[] (including PAID_PENDING_APPROVAL & PENDING_ACTIVATION), openContractCount and maxOpenContracts', async () => {
    const tx = {
      medicalContract: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'ctr-active-1',
              contractNumber: 'MC-1',
              careGroupName: 'Gia đình nhỏ Q.7',
              isProxyRegistration: false,
              homeVisitAddress: '10 Nguyễn Thị Thập, Q.7',
              memberCount: 4,
              endDate: new Date('2027-01-31T00:00:00.000Z'),
              members: [{ patientId: 'p-1' }, { patientId: 'p-2' }],
              servicePackage: { packageName: 'Gói Gia Đình', description: null },
              facility: { facilityName: 'PK 1', hotline: '0281' },
              doctor: null,
            },
            {
              id: 'ctr-active-2',
              contractNumber: 'MC-2',
              careGroupName: 'Bố mẹ Q.3',
              isProxyRegistration: true,
              homeVisitAddress: '45 Nguyễn Đình Chiểu, Q.3',
              onSiteContactName: 'Nguyễn Văn Bố',
              onSiteContactPhone: '0912345678',
              onSiteContactRelation: 'Bố',
              memberCount: 2,
              endDate: new Date('2027-02-28T00:00:00.000Z'),
              members: [{ patientId: 'p-3' }, { patientId: 'p-4' }],
              servicePackage: { packageName: 'Gói Lão Khoa', description: null },
              facility: { facilityName: 'PK 2', hotline: '0282' },
              doctor: null,
            },
          ])
          .mockResolvedValueOnce([
            {
              id: 'ctr-pending-1',
              contractNumber: 'MC-3',
              contractStatus: 'PENDING_DOCTOR_REVIEW',
              careGroupName: 'Ông bà ngoại',
              isProxyRegistration: true,
              homeVisitAddress: '12 Võ Văn Tần, Q.3',
              memberCount: 2,
              approvalDeadlineAt: null,
              upgradedFromId: null,
              servicePackage: { packageName: 'Gói Tiêu Chuẩn' },
              doctor: { doctorName: 'BS C' },
            },
            {
              id: 'ctr-renew-1',
              contractNumber: 'MC-1-R',
              contractStatus: 'PENDING_ACTIVATION',
              careGroupName: 'Gia đình nhỏ Q.7',
              isProxyRegistration: false,
              homeVisitAddress: '10 Nguyễn Thị Thập, Q.7',
              memberCount: 4,
              approvalDeadlineAt: null,
              upgradedFromId: 'ctr-active-1',
              servicePackage: { packageName: 'Gói Gia Đình' },
              doctor: { doctorName: 'BS A' },
            },
          ]),
        count: jest.fn().mockResolvedValue(0),
      },
      familyUnit: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'fam-1',
          homeAddress: '10 Nguyễn Thị Thập, Q.7',
          emergencyPhone: '0901234567',
          representativeUser: { fullName: 'Nguyễn Minh' },
        }),
      },
      patient: {
        count: jest.fn().mockResolvedValue(6),
      },
      systemConfiguration: {
        findUnique: jest.fn().mockResolvedValue({ configValue: '3' }),
      },
    } as unknown as Prisma.TransactionClient;

    const session = new PrismaContractsSession(tx);
    const repository = {
      transaction: async (work: (s: any) => Promise<any>) => work(session),
    } as unknown as IContractsRepository;
    const service = new ContractsServiceImpl(repository);
    const result = await service.getFamilyGateStatus(familyActor);

    expect(result.hasActiveContract).toBe(true);
    expect(result.activeContracts).toHaveLength(2);
    expect(result.pendingContracts).toHaveLength(2);
    expect(result.activeContract?.id).toBe('ctr-active-1');
    expect(result.pendingContract?.id).toBe('ctr-pending-1');
    // 2 active + 1 non-renewal pending = 3 (ctr-renew-1 is sequential renewal of ctr-active-1)
    expect(result.openContractCount).toBe(3);
    expect(result.maxOpenContracts).toBeNull();
  });
});
