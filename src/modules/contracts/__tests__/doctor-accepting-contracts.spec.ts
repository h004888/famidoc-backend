import { ConflictException } from '@nestjs/common';
import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';
import { DoctorMatchingService } from '../../matching/services/doctor-matching.service';
import { PublicServiceImpl } from '../../public/services/impl/public.service.impl';

describe('Doctor acceptingNewContracts eligibility filtering', () => {
  it('ContractsServiceImpl.lockAndVerifyDoctorQuota chặn bác sĩ có acceptingNewContracts = false', async () => {
    const service = new ContractsServiceImpl({} as any);
    const session = {
      lockDoctorAndCountActiveAndHeld: jest.fn().mockResolvedValue({
        doctor: {
          id: 'doc-1',
          onboardingStatus: 'ACTIVE',
          acceptingNewContracts: false,
          maxPanelCapacity: 10,
          activePanelCount: 2,
        },
        activeAndHeldCount: 2,
      }),
    };

    await expect(
      (service as any).lockAndVerifyDoctorQuota(session, 'doc-1'),
    ).rejects.toThrow(ConflictException);
  });

  it('DoctorMatchingService.getMatchingOptions chỉ truy vấn bác sĩ có acceptingNewContracts = true', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      doctor: { findMany },
      medicalContract: { findMany: jest.fn().mockResolvedValue([]) },
    } as any;
    const service = new DoctorMatchingService(
      prisma,
      {} as any,
      {} as any,
      {} as any,
    );
    jest
      .spyOn(service as any, 'fetchProvincesV2Areas')
      .mockResolvedValue(null);

    await service.getMatchingOptions();

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          onboardingStatus: 'ACTIVE',
          acceptingNewContracts: true,
        }),
      }),
    );
  });

  it('PublicServiceImpl.buildDoctorDirectoryWhere lọc acceptingNewContracts = true và getPublicDoctorDetail đặt isAvailable = false khi bác sĩ tạm ngưng', async () => {
    const prisma = {
      doctor: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'doc-1',
          doctorName: 'BS Nguyễn Văn A',
          academicTitle: 'ThS.BS',
          specialty: 'Y học gia đình',
          experienceYears: 8,
          clinicalTier: 'STANDARD',
          bio: 'Bio',
          ratingAvg: 4.9,
          totalReviews: 2,
          activePanelCount: 1,
          maxPanelCapacity: 10,
          onboardingStatus: 'ACTIVE',
          acceptingNewContracts: false,
          user: { avatarUrl: null },
          facility: {
            id: 'fac-1',
            facilityName: 'Phòng khám A',
            address: 'Hà Nội',
            verificationStatus: 'ACTIVE',
          },
          credentials: [],
          treatedCases: [],
          _count: { encounters: 10, reviews: 2 },
        }),
      },
      servicePackage: { findMany: jest.fn().mockResolvedValue([]) },
      platformCareItem: { findMany: jest.fn().mockResolvedValue([]) },
      doctorReview: { findMany: jest.fn().mockResolvedValue([]) },
      medicalContract: { findMany: jest.fn().mockResolvedValue([]) },
    } as any;

    const service = new PublicServiceImpl(prisma);
    const where = (service as any).buildDoctorDirectoryWhere({});
    expect(where).toMatchObject({
      onboardingStatus: 'ACTIVE',
      acceptingNewContracts: true,
    });

    const detail = await service.getPublicDoctorDetail('doc-1');
    expect(detail.isAvailable).toBe(false);
  });

  it('PublicServiceImpl.fetchJuniorAlternatives lọc acceptingNewContracts = true để không gợi ý bác sĩ đang tạm ngưng', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const prisma = {
      doctor: { findMany },
      medicalContract: { findMany: jest.fn().mockResolvedValue([]) },
    } as any;
    const service = new PublicServiceImpl(prisma);

    await (service as any).fetchJuniorAlternatives({
      id: 'doc-full',
      specialty: 'Y học gia đình',
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          onboardingStatus: 'ACTIVE',
          acceptingNewContracts: true,
          clinicalTier: 'JUNIOR',
        }),
      }),
    );
  });
});
