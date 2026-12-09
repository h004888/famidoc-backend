import { Test, TestingModule } from '@nestjs/testing';
import { DoctorClinicalTier, DoctorOnboardingStatus } from '@prisma/client';
import { DoctorsServiceImpl } from '../services/impl/doctors.service.impl';
import { PrismaService } from '../../../core/database/prisma.service';
import { StorageService } from '../../../core/services/storage.service';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';

describe('DoctorsServiceImpl catalog dual-write & adapter', () => {
  let service: DoctorsServiceImpl;
  let prisma: any;

  const facilityUser: AuthenticatedUser = {
    id: 'fac-user-1',
    role: 'HEALTHCARE_FACILITY',
    familyUnitId: null,
  };

  const adminUser: AuthenticatedUser = {
    id: 'admin-1',
    role: 'ADMIN',
    familyUnitId: null,
  };

  const mockFacility = {
    id: 'fac-1',
    userId: 'fac-user-1',
    facilityName: 'BV Đa khoa Famidoc',
    verificationStatus: 'ACTIVE',
  };

  beforeEach(async () => {
    prisma = {
      healthcareFacility: {
        findUnique: jest.fn().mockResolvedValue(mockFacility),
      },
      b2bStaffingContract: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'b2b-1',
          facilityId: 'fac-1',
          status: 'ACTIVE',
          endDate: new Date(Date.now() + 86400000 * 30),
        }),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'doc-user-1',
          email: 'bs.an@famidoc.vn',
          phone: '0912345678',
        }),
      },
      doctorClinicalTierCatalog: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'ct-senior',
          code: 'SENIOR',
          clinicalTier: DoctorClinicalTier.SENIOR,
          nameVi: 'Bác sĩ Chuyên gia / Cao cấp',
        }),
      },
      doctorDegreeCatalog: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'dg-ts',
          code: 'TS',
          nameVi: 'Tiến sĩ Y khoa',
          shortName: 'TS. BS',
        }),
      },
      doctorAcademicTitleCatalog: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'at-pgs',
          code: 'PGS',
          nameVi: 'Phó Giáo sư',
          shortName: 'PGS',
        }),
      },
      medicalSpecialty: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'sp-1', code: 'FAMILY_MEDICINE', nameVi: 'Y học gia đình' },
          { id: 'sp-2', code: 'INTERNAL_MEDICINE', nameVi: 'Nội tổng quát' },
        ]),
      },
      doctorSpecialty: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      doctor: {
        create: jest.fn().mockImplementation(async ({ data }: any) => ({
          id: 'doc-1',
          userId: data.userId,
          facilityId: data.facilityId,
          doctorName: data.doctorName,
          specialty: data.specialty,
          academicTitle: data.academicTitle,
          doctorDegree: data.doctorDegree,
          clinicalTier: data.clinicalTier ?? DoctorClinicalTier.SENIOR,
          clinicalTierId: data.clinicalTierId,
          degreeId: data.degreeId,
          academicTitleId: data.academicTitleId,
          experienceYears: data.experienceYears,
          bio: data.bio,
          activePanelCount: 0,
          maxPanelCapacity: 5,
          ratingAvg: '5.00',
          totalReviews: 0,
          onboardingStatus: DoctorOnboardingStatus.PENDING_SUBMISSION,
          createdAt: new Date(),
          updatedAt: new Date(),
          facility: mockFacility,
          credentials: [],
          user: { email: 'bs.an@famidoc.vn', phone: '0912345678' },
          doctorSpecialties: [
            {
              isPrimary: true,
              specialty: {
                id: 'sp-1',
                code: 'FAMILY_MEDICINE',
                nameVi: 'Y học gia đình',
              },
            },
            {
              isPrimary: false,
              specialty: {
                id: 'sp-2',
                code: 'INTERNAL_MEDICINE',
                nameVi: 'Nội tổng quát',
              },
            },
          ],
          clinicalTierCatalog: {
            id: 'ct-senior',
            code: 'SENIOR',
            nameVi: 'Bác sĩ Chuyên gia / Cao cấp',
          },
          degreeCatalog: {
            id: 'dg-ts',
            code: 'TS',
            nameVi: 'Tiến sĩ Y khoa',
            shortName: 'TS. BS',
          },
          academicTitleCatalog: {
            id: 'at-pgs',
            code: 'PGS',
            nameVi: 'Phó Giáo sư',
            shortName: 'PGS',
          },
        })),
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn(async (cb: any) => cb(prisma)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        DoctorsServiceImpl,
        { provide: PrismaService, useValue: prisma },
        { provide: StorageService, useValue: { uploadBuffer: jest.fn() } },
      ],
    }).compile();

    service = module.get<DoctorsServiceImpl>(DoctorsServiceImpl);
  });

  it('dual-writes catalog FKs, doctor_specialties (isPrimary=true for first), and legacy flat columns on provisionDoctorAccount', async () => {
    const result = await service.provisionDoctorAccount(
      facilityUser,
      {
        email: 'bs.an@famidoc.vn',
        phone: '0912345678',
        doctorName: 'PGS. TS. Nguyễn Văn An',
        clinicalTierId: 'ct-senior',
        degreeId: 'dg-ts',
        academicTitleId: 'at-pgs',
        specialtyIds: ['sp-1', 'sp-2'],
        experienceYears: 15,
      } as any,
      '127.0.0.1',
    );

    expect(prisma.doctor.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          clinicalTierId: 'ct-senior',
          degreeId: 'dg-ts',
          academicTitleId: 'at-pgs',
          clinicalTier: DoctorClinicalTier.SENIOR,
          specialty: 'Y học gia đình & Nội tổng quát',
          academicTitle: expect.stringContaining('PGS'),
        }),
      }),
    );

    expect(prisma.doctorSpecialty.createMany).toHaveBeenCalledWith({
      data: [
        { doctorId: 'doc-1', specialtyId: 'sp-1', isPrimary: true },
        { doctorId: 'doc-1', specialtyId: 'sp-2', isPrimary: false },
      ],
      skipDuplicates: true,
    });

    expect((result as any).specialties).toEqual([
      {
        id: 'sp-1',
        code: 'FAMILY_MEDICINE',
        nameVi: 'Y học gia đình',
        isPrimary: true,
      },
      {
        id: 'sp-2',
        code: 'INTERNAL_MEDICINE',
        nameVi: 'Nội tổng quát',
        isPrimary: false,
      },
    ]);
    expect(result.specialty).toBe('Y học gia đình & Nội tổng quát');
  });

  it('listDoctors filters by specialtyId via doctorSpecialties or legacy specialty string', async () => {
    await service.listDoctors(adminUser, {
      specialtyId: 'sp-1',
      page: 1,
      limit: 10,
    } as any);

    expect(prisma.doctor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          doctorSpecialties: { some: { specialtyId: 'sp-1' } },
        }),
      }),
    );

    await service.listDoctors(adminUser, {
      specialty: 'Nhi khoa',
      page: 1,
      limit: 10,
    } as any);

    expect(prisma.doctor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { specialty: { contains: 'Nhi khoa', mode: 'insensitive' } },
          ]),
        }),
      }),
    );
  });
});
