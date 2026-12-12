import { BadRequestException, ConflictException } from '@nestjs/common';
import { DoctorClinicalTier, MatchingQueueStatus } from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { DoctorMatchingService } from '../services/doctor-matching.service';
import { PricingPolicyService } from '../../pricing-policy/pricing-policy.service';

describe('DoctorMatchingService & Admin Queue (Tasks 4.1 & 4.2)', () => {
  const familyUser: AuthenticatedUser = {
    id: 'user-fam-1',
    role: 'FAMILY_REP',
    familyUnitId: 'fam-1',
  };

  const adminUser: AuthenticatedUser = {
    id: 'user-admin-1',
    role: 'ADMIN',
    familyUnitId: null,
  };

  const mockPackage = {
    id: 'pkg-1',
    packageCode: 'DONG_HANH',
    packageName: 'Gói Đồng Hành',
    durationMonths: 3,
    basePrice: 2850000,
    includedMembers: 3,
    maxMembers: 6,
    additionalMemberMonthlyPrice: 75000,
    periodicVisitsQuota: 3,
    telehealthQuota: 20,
    status: 'ACTIVE',
    deletedAt: null,
  };

  const candidateA = {
    id: 'doc-a',
    facilityId: 'fac-a',
    doctorName: 'BS. A (Gần đầy)',
    specialty: 'Y học gia đình',
    academicTitle: 'ThS.BS',
    experienceYears: 8,
    clinicalTier: DoctorClinicalTier.STANDARD,
    bio: 'Kinh nghiệm ngoại trú',
    ratingAvg: 4.9,
    totalReviews: 50,
    activePanelCount: 27,
    maxPanelCapacity: 30,
    onboardingStatus: 'ACTIVE',
    user: { avatarUrl: null },
    facility: {
      id: 'fac-a',
      facilityName: 'Phòng khám A',
      address: 'Quận 1, TP.HCM',
      hotline: '1900 1001',
      verificationStatus: 'ACTIVE',
    },
    treatedCases: [{ summary: 'Theo dõi tăng huyết áp' }],
  };

  const candidateB = {
    id: 'doc-b',
    facilityId: 'fac-b',
    doctorName: 'BS. B (Nhiều slot trống)',
    specialty: 'Y học gia đình',
    academicTitle: 'ThS.BS',
    experienceYears: 6,
    clinicalTier: DoctorClinicalTier.STANDARD,
    bio: 'Tận tâm chăm sóc gia đình',
    ratingAvg: 4.8,
    totalReviews: 20,
    activePanelCount: 3,
    maxPanelCapacity: 30,
    onboardingStatus: 'ACTIVE',
    user: { avatarUrl: null },
    facility: {
      id: 'fac-b',
      facilityName: 'Phòng khám B',
      address: 'Quận 1, TP.HCM',
      hotline: '1900 1002',
      verificationStatus: 'ACTIVE',
    },
    treatedCases: [{ summary: 'Chăm sóc người cao tuổi' }],
  };

  function createHarness() {
    const prismaMock: any = {
      servicePackage: { findUnique: jest.fn().mockResolvedValue(mockPackage) },
      doctor: {
        findMany: jest.fn().mockResolvedValue([candidateA, candidateB]),
        findUnique: jest.fn().mockResolvedValue(candidateB),
      },
      medicalContract: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            ...Array.from({ length: 27 }, () => ({ doctorId: 'doc-a' })),
            ...Array.from({ length: 3 }, () => ({ doctorId: 'doc-b' })),
          ]),
        count: jest.fn().mockResolvedValue(3),
      },
      matchingSession: {
        create: jest.fn().mockImplementation(({ data }) => ({
          id: 'match-sess-1',
          ...data,
        })),
      },
      matchingQueueRequest: {
        create: jest.fn().mockImplementation(({ data }) => ({
          id: 'queue-1',
          ...data,
        })),
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockImplementation(({ data }) => ({
          id: 'queue-1',
          ...data,
        })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-fam-1',
          email: 'family@famidoc.vn',
          fullName: 'Nguyễn Văn Gia Đình',
        }),
        findMany: jest.fn().mockResolvedValue([{ id: 'user-admin-1' }]),
      },
      notification: {
        create: jest.fn().mockResolvedValue({ id: 'notif-1' }),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 1n }),
      },
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'doc-b' }]),
      $transaction: jest.fn().mockImplementation(async (cb) => cb(prismaMock)),
    };

    const jevClientMock: any = {
      scoreCandidates: jest.fn(),
    };

    const mailerMock: any = {
      sendMail: jest.fn().mockResolvedValue({ messageId: 'mail-1' }),
    };

    const service = new DoctorMatchingService(
      prismaMock,
      jevClientMock,
      mailerMock,
    );

    return { service, prismaMock, jevClientMock, mailerMock };
  }

  it('rejects Track B intake when memberCount violates package bounds', async () => {
    const { service } = createHarness();
    await expect(
      service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 2, // < includedMembers (3)
        careCategories: ['Tim mạch'],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 7, // > maxMembers (6)
        careCategories: ['Tim mạch'],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('balances 70% Jev fit and 30% partner vacancy to pick best composite doctor and infer facility', async () => {
    const { prismaMock, jevClientMock, mailerMock } = createHarness();
    const service = new DoctorMatchingService(
      prismaMock,
      jevClientMock,
      mailerMock,
      {
        getEffectiveConfig: jest.fn().mockResolvedValue({
          fitWeight: 0.7,
          vacancyWeight: 0.3,
          tieBreakerMode: 'LOAD_BALANCE',
          maxCandidates: 10,
          sessionTtlHours: 24,
          minCandidatesBeforeRelax: 4,
          maxAlternatives: 3,
          fallbackAreaWeight: 0.5,
          defaultIncludeNearbyAreas: true,
          allowFamilyProfilePrefill: true,
        }),
      } as any,
    );
    jevClientMock.scoreCandidates.mockResolvedValue({
      ok: true,
      modelVersion: 'jev-1.14.0',
      scores: [
        // doc-a: 0.70*0.82 + 0.30*(3/30) = 0.574 + 0.03 = 0.604
        { doctorId: 'doc-a', fitScore: 0.82 },
        // doc-b: 0.70*0.80 + 0.30*(27/30) = 0.560 + 0.27 = 0.830
        {
          doctorId: 'doc-b',
          fitScore: 0.8,
          rationale: 'Phù hợp và còn nhiều slot',
        },
      ],
    });

    const result = await service.matchDoctors(familyUser, {
      packageId: 'pkg-1',
      memberCount: 4,
      requestedTier: DoctorClinicalTier.STANDARD,
      ageGroups: ['Người cao tuổi'],
      careCategories: ['Tăng huyết áp'],
      districtArea: 'Quận 1',
      careDescription:
        'Cần theo dõi huyết áp tại nhà cho ông bà, SĐT 0901234567',
    });

    expect(result.outcome).toBe('MATCHED');
    if (result.outcome === 'MATCHED') {
      expect(result.doctor.id).toBe('doc-b');
      expect(result.facility.id).toBe('fac-b');
      expect(result.rankingSource).toBe('AI');
      expect(result.relaxedAcademicTitle).toBe(false);
      expect(result.scores.compositeScore).toBeCloseTo(0.83, 3);
      expect(result.matchingSessionId).toBe('match-sess-1');
      expect(result.alternatives).toHaveLength(1);
      expect(result.alternatives[0]?.doctor.id).toBe('doc-a');
      expect(result.alternatives[0]?.rank).toBe(2);
    }

    // Đảm bảo đã khử PII trước khi gọi TypeSafe Jev
    const sentInput = jevClientMock.scoreCandidates.mock.calls[0][0];
    expect(sentInput.sanitizedDescription).not.toContain('0901234567');
  });

  it('keeps Top 1 + alternatives without routing to Admin Queue even when Jev scores are below 0.60', async () => {
    const { service, jevClientMock, prismaMock, mailerMock } = createHarness();
    jevClientMock.scoreCandidates.mockResolvedValue({
      ok: true,
      modelVersion: 'jev-1.14.0',
      scores: [
        { doctorId: 'doc-a', fitScore: 0.55 },
        { doctorId: 'doc-b', fitScore: 0.48 },
      ],
    });

    const result = await service.matchDoctors(familyUser, {
      packageId: 'pkg-1',
      memberCount: 4,
      careCategories: ['Chăm sóc giảm nhẹ'],
    });

    expect(result.outcome).toBe('MATCHED');
    if (result.outcome === 'MATCHED') {
      expect(result.rankingSource).toBe('AI');
      expect(result.doctor.id).toBe('doc-b');
      expect(result.alternatives).toHaveLength(1);
    }
    expect(prismaMock.matchingQueueRequest.create).not.toHaveBeenCalled();
    expect(mailerMock.sendMail).not.toHaveBeenCalled();
  });

  it('falls back to deterministic ranking when Jev AI fails or times out', async () => {
    const { service, jevClientMock, prismaMock } = createHarness();
    jevClientMock.scoreCandidates.mockResolvedValue({
      ok: false,
      modelVersion: 'jev-1.14.0',
      scores: [],
      errorReason: 'TIMEOUT',
    });

    const result = await service.matchDoctors(familyUser, {
      packageId: 'pkg-1',
      memberCount: 4,
      careCategories: ['Tim mạch · Huyết áp'],
      districtArea: 'Quận 1, TP. Hồ Chí Minh',
    });

    expect(result.outcome).toBe('MATCHED');
    if (result.outcome === 'MATCHED') {
      expect(result.rankingSource).toBe('FALLBACK');
      expect(result.doctor.id).toBe('doc-a');
      expect(result.alternatives).toHaveLength(1);
    }
    expect(prismaMock.matchingQueueRequest.create).not.toHaveBeenCalled();
  });

  it('uses progressive 2-tier query when requestedAcademicTitle has fewer than 4 candidates and returns PLATFORM_FULL when 0 open doctors exist', async () => {
    const { service, jevClientMock, prismaMock } = createHarness();
    prismaMock.doctor.findMany
      .mockResolvedValueOnce([]) // Tier 1 (GS.TS.BS) = 0
      .mockResolvedValueOnce([candidateA, candidateB]); // Tier 2 fallback
    jevClientMock.scoreCandidates.mockResolvedValue({
      ok: true,
      modelVersion: 'jev-1.14.0',
      scores: [
        { doctorId: 'doc-a', fitScore: 0.8 },
        { doctorId: 'doc-b', fitScore: 0.85 },
      ],
    });

    const relaxedResult = await service.matchDoctors(familyUser, {
      packageId: 'pkg-1',
      memberCount: 4,
      requestedAcademicTitle: 'GS.TS.BS',
      careCategories: ['Tim mạch · Huyết áp'],
    });

    expect(relaxedResult.outcome).toBe('MATCHED');
    if (relaxedResult.outcome === 'MATCHED') {
      expect(relaxedResult.relaxedAcademicTitle).toBe(true);
      expect(relaxedResult.requestedAcademicTitle).toBe('GS.TS.BS');
      expect(relaxedResult.doctor.id).toBe('doc-b');
    }

    // Toàn sàn hết slot -> PLATFORM_FULL
    prismaMock.doctor.findMany.mockResolvedValue([]);
    const fullResult = await service.matchDoctors(familyUser, {
      packageId: 'pkg-1',
      memberCount: 4,
      careCategories: ['Tim mạch'],
    });

    expect(fullResult.outcome).toBe('PLATFORM_FULL');
    if (fullResult.outcome === 'PLATFORM_FULL') {
      expect(fullResult.hotline).toBe('1900 8821');
    }
  });

  it('allows family to cancel QUEUED request and expires overdue requests via SLA', async () => {
    const { service, prismaMock } = createHarness();
    prismaMock.matchingQueueRequest.findUnique.mockResolvedValue({
      id: 'queue-1',
      userId: 'user-fam-1',
      familyId: 'fam-1',
      status: MatchingQueueStatus.QUEUED,
    });

    const cancelled = await service.cancelQueueRequest(familyUser, 'queue-1', {
      reason: 'Đã chọn bác sĩ khác',
    });
    expect(cancelled.status).toBe(MatchingQueueStatus.CANCELLED);

    prismaMock.matchingQueueRequest.findMany.mockResolvedValueOnce([
      { id: 'queue-overdue', userId: 'user-fam-1' },
      {
        id: 'queue-overdue-fallback',
        userId: null,
        familyUnit: {
          representativeUserId: 'user-fam-rep-2',
          representativeUser: { id: 'user-fam-rep-2' },
        },
      },
    ]);
    const expired = await service.expireSlaQueueRequests(new Date());
    expect(expired.expired).toBe(2);
    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'user-fam-1',
          type: 'MATCHING_QUEUE_EXPIRED',
          referenceId: 'queue-overdue',
        }),
      }),
    );
    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'user-fam-rep-2',
          type: 'MATCHING_QUEUE_EXPIRED',
          referenceId: 'queue-overdue-fallback',
        }),
      }),
    );
  });

  it('allows Admin to assign an open-slot doctor, infers facilityId, and sends Notification + Email; blocks full doctor with 409', async () => {
    const { service, prismaMock, mailerMock } = createHarness();
    prismaMock.matchingQueueRequest.findUnique.mockResolvedValue({
      id: 'queue-1',
      userId: 'user-fam-1',
      familyId: 'fam-1',
      status: MatchingQueueStatus.QUEUED,
      slaExpiresAt: new Date(Date.now() + 3600_000),
      servicePackage: { id: 'pkg-1', packageName: 'Gói Đồng Hành' },
      user: {
        id: 'user-fam-1',
        email: 'family@famidoc.vn',
        fullName: 'Gia đình A',
      },
      familyUnit: null,
    });

    // Nhánh bác sĩ kín slot -> 409 Conflict
    prismaMock.medicalContract.count.mockResolvedValueOnce(30);
    await expect(
      service.assignQueueDoctor(
        adminUser,
        'queue-1',
        { doctorId: 'doc-b' },
        '127.0.0.1',
      ),
    ).rejects.toThrow(ConflictException);

    // Nhánh bác sĩ còn slot -> ASSIGNED + suy ra facilityId + gửi thông báo & email
    prismaMock.medicalContract.count.mockResolvedValueOnce(3);
    const assigned = await service.assignQueueDoctor(
      adminUser,
      'queue-1',
      { doctorId: 'doc-b', adminNote: 'Phân công bác sĩ phù hợp' },
      '127.0.0.1',
    );
    expect(assigned.status).toBe(MatchingQueueStatus.ASSIGNED);
    expect(assigned.assignedFacilityId).toBe('fac-b');
    expect(prismaMock.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'user-fam-1',
          type: 'MATCHING_QUEUE_ASSIGNED',
        }),
      }),
    );
    expect(mailerMock.sendMail).toHaveBeenCalledTimes(1);
    expect(mailerMock.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'family@famidoc.vn',
        subject:
          'FamiDoc - Đã phân công bác sĩ gia đình, mời xác nhận hợp đồng',
        text: expect.stringContaining('BS. B (Nhiều slot trống)'),
        html: expect.stringContaining('BS. B (Nhiều slot trống)'),
      }),
    );
  });

  describe('Hạng CSYT + trình độ bác sĩ gia đình chọn (tính vào giá)', () => {
    it('lọc bắt buộc theo hạng ở cả 2 lượt truy vấn và lưu hạng vào phiên ghép', async () => {
      const { service, jevClientMock, prismaMock } = createHarness();
      prismaMock.doctor.findMany
        .mockResolvedValueOnce([candidateB]) // lượt 1 < 4 ứng viên → chạy lượt 2
        .mockResolvedValueOnce([candidateB]);
      jevClientMock.scoreCandidates.mockResolvedValue({
        ok: true,
        modelVersion: 'jev-1.14.0',
        scores: [{ doctorId: 'doc-b', fitScore: 0.9 }],
      });

      const result = await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        requestedAcademicTitle: 'TS.BS',
        requestedFacilityTier: 'PROVINCIAL',
        requestedDoctorGroup: 'GROUP_2',
        careCategories: ['Khám định kỳ cả nhà'],
      });

      expect(result.outcome).toBe('MATCHED');
      const tierWhere = [
        {
          facility: {
            facilityTierVerifiedAt: { not: null },
            OR: [
              { facilityTierCatalog: { is: { pricingTier: 'PROVINCIAL' } } },
              { facilityTier: 'PROVINCIAL' },
            ],
          },
        },
        {
          doctorDegree: { in: ['CKII', 'TS', 'PGS', 'GS'] },
          credentials: { some: { credentialType: 'DEGREE', platformApproved: true } },
        },
      ];
      expect(prismaMock.doctor.findMany).toHaveBeenCalledTimes(2);
      for (const call of prismaMock.doctor.findMany.mock.calls) {
        expect(call[0].where.AND).toEqual(tierWhere);
      }
      expect(prismaMock.matchingSession.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            requestedFacilityTier: 'PROVINCIAL',
            requestedDoctorGroup: 'GROUP_2',
          }),
        }),
      );
    });

    it('không chọn hạng → không thêm điều kiện lọc theo hạng', async () => {
      const { service, jevClientMock, prismaMock } = createHarness();
      jevClientMock.scoreCandidates.mockResolvedValue({
        ok: true,
        modelVersion: 'jev-1.14.0',
        scores: [
          { doctorId: 'doc-a', fitScore: 0.8 },
          { doctorId: 'doc-b', fitScore: 0.85 },
        ],
      });
      await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        careCategories: ['Tim mạch'],
      });
      expect(prismaMock.doctor.findMany.mock.calls[0][0].where.AND).toEqual([]);
    });

    it('không có bác sĩ đúng hạng → PLATFORM_FULL kèm gợi ý hạ hạng', async () => {
      const { service, prismaMock } = createHarness();
      prismaMock.doctor.findMany.mockResolvedValue([]);
      const result = await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        requestedFacilityTier: 'CENTRAL',
        requestedDoctorGroup: 'GROUP_3',
        careCategories: ['Tim mạch'],
      });
      expect(result.outcome).toBe('PLATFORM_FULL');
      if (result.outcome === 'PLATFORM_FULL') {
        expect(result.message).toContain('đúng hạng CSYT và trình độ bạn chọn');
        expect(result.hotline).toBe('1900 8821');
      }
    });

    it('Admin phân công bác sĩ không đạt hạng gia đình đã chọn → 409 PRICING_TIER_NOT_MET', async () => {
      const { prismaMock, jevClientMock, mailerMock } = createHarness();
      const pricingPrisma: any = {
        doctor: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'doc-b',
            facilityId: 'fac-b',
            doctorDegree: 'CKI',
            facility: { facilityTier: 'STANDARD_CLINIC', facilityTierVerifiedAt: null },
            credentials: [{ id: 'cred' }],
          }),
        },
      };
      const service = new DoctorMatchingService(
        prismaMock,
        jevClientMock,
        mailerMock,
        undefined,
        new PricingPolicyService(pricingPrisma),
      );
      prismaMock.matchingQueueRequest.findUnique.mockResolvedValue({
        id: 'queue-1',
        userId: 'user-fam-1',
        familyId: 'fam-1',
        status: MatchingQueueStatus.QUEUED,
        slaExpiresAt: new Date(Date.now() + 3600_000),
        requestedFacilityTier: 'PROVINCIAL',
        requestedDoctorGroup: 'GROUP_2',
        servicePackage: { id: 'pkg-1', packageName: 'Gói Đồng Hành' },
        user: { id: 'user-fam-1', email: 'family@famidoc.vn', fullName: 'Gia đình A' },
        familyUnit: null,
      });
      prismaMock.medicalContract.count.mockResolvedValue(3);

      await expect(
        service.assignQueueDoctor(adminUser, 'queue-1', { doctorId: 'doc-b' }, '127.0.0.1'),
      ).rejects.toMatchObject({ errorCode: 'PRICING_TIER_NOT_MET' });
      expect(prismaMock.matchingQueueRequest.update).not.toHaveBeenCalled();
    });
  });

  describe('getMatchingOptions — tierAvailability', () => {
    it('trả về tierAvailability theo FacilityTier và DoctorPriceGroup chỉ tính bác sĩ còn slot', async () => {
      const { service, prismaMock } = createHarness();
      prismaMock.doctor.findMany.mockResolvedValueOnce([
        {
          id: 'doc-1',
          activePanelCount: 2,
          maxPanelCapacity: 10,
          doctorDegree: 'BS',
          credentials: [],
          facility: {
            address: 'Quận 1, TP.HCM',
            facilityTier: 'STANDARD_CLINIC',
            facilityTierVerifiedAt: new Date(),
            facilityTierCatalog: { pricingTier: 'STANDARD_CLINIC' },
          },
        },
        {
          id: 'doc-2',
          activePanelCount: 5,
          maxPanelCapacity: 10,
          doctorDegree: 'BS',
          credentials: [],
          facility: {
            address: 'Quận 3, TP.HCM',
            facilityTier: 'STANDARD_CLINIC',
            facilityTierVerifiedAt: null,
            facilityTierCatalog: null,
          },
        },
        {
          id: 'doc-3-full',
          activePanelCount: 10,
          maxPanelCapacity: 10,
          doctorDegree: 'TS',
          credentials: [{ id: 'cred-3' }],
          facility: {
            address: 'Quận 1, TP.HCM',
            facilityTier: 'CENTRAL',
            facilityTierVerifiedAt: new Date(),
            facilityTierCatalog: { pricingTier: 'CENTRAL' },
          },
        },
      ]);
      prismaMock.medicalContract.findMany.mockResolvedValueOnce([
        ...Array.from({ length: 2 }, () => ({ doctorId: 'doc-1' })),
        ...Array.from({ length: 5 }, () => ({ doctorId: 'doc-2' })),
        ...Array.from({ length: 10 }, () => ({ doctorId: 'doc-3-full' })),
      ]);

      const result: any = await service.getMatchingOptions();

      expect(result.areas.length).toBeGreaterThan(0);
      expect(result.ageGroups).toBeDefined();
      expect(result.careCategories).toBeDefined();
      expect(result.academicTitles).toBeDefined();
      expect(result.tierAvailability).toEqual({
        facilityTiers: {
          STANDARD_CLINIC: 2,
          PREMIUM_PRIVATE: 0,
          PROVINCIAL: 0,
          CENTRAL: 0,
        },
        doctorGroups: {
          BASIC: 2,
          GROUP_1: 0,
          GROUP_2: 0,
          GROUP_3: 0,
        },
      });
    });

    it('trả về matchingPolicy từ MatchingConfigService trong getMatchingOptions', async () => {
      const { prismaMock, jevClientMock, mailerMock } = createHarness();
      const configMock: any = {
        getEffectiveConfig: jest.fn().mockResolvedValue({
          defaultIncludeNearbyAreas: false,
          allowFamilyProfilePrefill: false,
        }),
      };
      const service = new DoctorMatchingService(
        prismaMock,
        jevClientMock,
        mailerMock,
        configMock,
      );
      prismaMock.doctor.findMany.mockResolvedValueOnce([]);
      prismaMock.medicalContract.findMany.mockResolvedValueOnce([]);

      const result: any = await service.getMatchingOptions();
      expect(result.matchingPolicy).toEqual({
        defaultIncludeNearbyAreas: false,
        allowFamilyProfilePrefill: false,
      });
    });
  });

  describe('getFamilyMatchingContext', () => {
    it('trả về mặc định khi chưa đăng nhập hoặc chưa có familyUnitId', async () => {
      const { service } = createHarness();

      const anon = await (service as any).getFamilyMatchingContext(undefined);
      expect(anon).toEqual({
        hasFamilyProfile: false,
        memberCount: 1,
        ageGroups: [],
        suggestedCareCategories: [],
        chronicConditionLabels: [],
        districtArea: null,
      });

      const noFamily = await (service as any).getFamilyMatchingContext({
        id: 'user-1',
        role: 'FAMILY_REP',
        familyUnitId: null,
      });
      expect(noFamily).toEqual({
        hasFamilyProfile: false,
        memberCount: 1,
        ageGroups: [],
        suggestedCareCategories: [],
        chronicConditionLabels: [],
        districtArea: null,
      });
    });

    it('trả về bối cảnh gia đình đã ẩn danh từ DB khi có familyUnitId', async () => {
      const { service, prismaMock } = createHarness();
      const nowYear = new Date().getFullYear();
      prismaMock.familyUnit = {
        findUnique: jest.fn().mockResolvedValue({
          id: 'fam-1',
          homeAddress: '123 Lê Lợi, Quận 1, TP.HCM',
          patients: [
            {
              dateOfBirth: new Date(`${nowYear - 5}-05-10`),
              chronicDiseases: null,
              chronicConditions: [],
            },
            {
              dateOfBirth: new Date(`${nowYear - 68}-02-15`),
              chronicDiseases: null,
              chronicConditions: [{ conditionName: 'Tăng huyết áp' }],
            },
          ],
        }),
      };

      const ctx = await (service as any).getFamilyMatchingContext(familyUser);

      expect(ctx.hasFamilyProfile).toBe(true);
      expect(ctx.memberCount).toBe(2);
      expect(ctx.ageGroups).toEqual(
        expect.arrayContaining([
          'Trẻ nhỏ (<12 tuổi)',
          'Người cao tuổi (≥60 tuổi)',
        ]),
      );
      expect(ctx.suggestedCareCategories).toContain('Tim mạch · Huyết áp');
      expect(ctx.chronicConditionLabels).toEqual(['Tăng huyết áp']);
      expect(ctx.districtArea).toBe('Quận 1, Hồ Chí Minh');
      expect(JSON.stringify(ctx)).not.toContain('123 Lê Lợi');
    });
  });

  describe('Nâng cấp chấm điểm AI & Fallback theo bối cảnh gia đình + khu vực lân cận', () => {
    it('nạp familyHealthSummary đã ẩn danh vào JevClient khi useFamilyHealthProfile=true', async () => {
      const { service, prismaMock, jevClientMock } = createHarness();
      const nowYear = new Date().getFullYear();
      prismaMock.familyUnit = {
        findUnique: jest.fn().mockResolvedValue({
          id: 'fam-1',
          homeAddress: '99 Nguyễn Huệ, Quận 1, TP.HCM',
          patients: [
            {
              dateOfBirth: new Date(`${nowYear - 65}-01-01`),
              chronicDiseases: null,
              chronicConditions: [{ conditionName: 'Đái tháo đường' }],
            },
          ],
        }),
      };
      jevClientMock.scoreCandidates.mockResolvedValue({
        ok: true,
        modelVersion: 'jev-1.14.0',
        scores: [
          { doctorId: 'doc-a', fitScore: 0.7 },
          { doctorId: 'doc-b', fitScore: 0.9 },
        ],
      });

      await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        careCategories: ['Tiểu đường · Nội tiết'],
        useFamilyHealthProfile: true,
      } as any);

      const sentInput = jevClientMock.scoreCandidates.mock.calls[0][0];
      expect(sentInput.familyHealthSummary).toContain('Đái tháo đường');
      expect(sentInput.familyHealthSummary).not.toContain('99 Nguyễn Huệ');
    });

    it('fallback ưu tiên bác sĩ Nhi khoa khi chọn Trẻ nhỏ hoặc mô tả bé ho sốt', async () => {
      const { service, prismaMock, jevClientMock } = createHarness();
      const pediatricDoc = {
        ...candidateA,
        id: 'doc-nhi',
        specialty: 'Nhi khoa',
        bio: 'Chăm sóc trẻ nhỏ và dinh dưỡng',
        activePanelCount: 15,
        maxPanelCapacity: 30,
        treatedCases: [],
      };
      const dermDoc = {
        ...candidateB,
        id: 'doc-da',
        specialty: 'Da liễu',
        bio: 'Khám các bệnh ngoài da',
        activePanelCount: 15,
        maxPanelCapacity: 30,
        treatedCases: [],
      };
      prismaMock.doctor.findMany.mockResolvedValueOnce([dermDoc, pediatricDoc]);
      prismaMock.medicalContract.findMany.mockResolvedValueOnce([
        ...Array.from({ length: 15 }, () => ({ doctorId: 'doc-nhi' })),
        ...Array.from({ length: 15 }, () => ({ doctorId: 'doc-da' })),
      ]);
      jevClientMock.scoreCandidates.mockResolvedValue({
        ok: false,
        modelVersion: 'jev-1.14.0',
        scores: [],
        errorReason: 'DISABLED',
      });

      const result = await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        ageGroups: ['Trẻ nhỏ (<12 tuổi)'],
        careDescription: 'bé hay ho sốt',
      });

      expect(result.outcome).toBe('MATCHED');
      if (result.outcome === 'MATCHED') {
        expect(result.doctor.id).toBe('doc-nhi');
        expect(result.scores.jevFitScore).toBeGreaterThan(
          result.alternatives[0]!.scores.jevFitScore,
        );
      }
    });

    it('includeNearbyAreas=true giữ điểm khu vực cao hơn cho bác sĩ cùng TP/lân cận so với includeNearbyAreas=false', async () => {
      const { service, prismaMock, jevClientMock } = createHarness();
      const sameCityDoc = {
        ...candidateB,
        id: 'doc-q7',
        facility: {
          ...candidateB.facility,
          address: 'Quận 7, TP.HCM',
        },
        activePanelCount: 10,
        maxPanelCapacity: 30,
      };
      prismaMock.doctor.findMany.mockResolvedValue([sameCityDoc]);
      prismaMock.medicalContract.findMany.mockResolvedValue(
        Array.from({ length: 10 }, () => ({ doctorId: 'doc-q7' })),
      );
      jevClientMock.scoreCandidates.mockResolvedValue({
        ok: false,
        modelVersion: 'jev-1.14.0',
        scores: [],
        errorReason: 'DISABLED',
      });

      const strictRes = await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        districtArea: 'Quận 1, TP.HCM',
        includeNearbyAreas: false,
      } as any);
      const nearbyRes = await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        districtArea: 'Quận 1, TP.HCM',
        includeNearbyAreas: true,
      } as any);

      expect(strictRes.outcome).toBe('MATCHED');
      expect(nearbyRes.outcome).toBe('MATCHED');
      if (strictRes.outcome === 'MATCHED' && nearbyRes.outcome === 'MATCHED') {
        expect(nearbyRes.scores.jevFitScore).toBeGreaterThan(
          strictRes.scores.jevFitScore,
        );
      }
    });
  });

  describe('Admin MatchingConfig integration & FIT_AND_AREA_FIRST ranking', () => {
    function createConfiguredService(configOverrides: Record<string, unknown> = {}) {
      const harness = createHarness();
      const configMock: any = {
        getEffectiveConfig: jest.fn().mockResolvedValue({
          enabled: true,
          endpointUrl: 'http://localhost:11434/v1/systemone',
          modelName: 'd3:4b',
          questionType: 'score',
          apiKey: '',
          apiKeySource: 'none',
          timeoutMs: 25000,
          maxCandidates: 10,
          minFitThreshold: 0.6,
          fitWeight: 1.0,
          vacancyWeight: 0.0,
          tieBreakerMode: 'FIT_AND_AREA_FIRST',
          defaultIncludeNearbyAreas: true,
          fallbackAreaWeight: 0.5,
          maxAlternatives: 3,
          sessionTtlHours: 24,
          minCandidatesBeforeRelax: 4,
          allowFamilyProfilePrefill: true,
          promptInstruction: '',
          scoreCriteriaDescriptions: ['0', '1', '2', '3', '4'],
          updatedAt: null,
          ...configOverrides,
        }),
      };
      const service = new DoctorMatchingService(
        harness.prismaMock,
        harness.jevClientMock,
        harness.mailerMock,
        configMock,
      );
      return { ...harness, service, configMock };
    }

    it('ranks higher-rated/better-fit doctor above high-vacancy doctor under FIT_AND_AREA_FIRST', async () => {
      const { service, prismaMock, jevClientMock } = createConfiguredService({
        fitWeight: 1.0,
        vacancyWeight: 0.0,
        tieBreakerMode: 'FIT_AND_AREA_FIRST',
      });
      const docLowVacancy = {
        ...candidateA,
        id: 'doc-a-low-vac',
        ratingAvg: 4.9,
        activePanelCount: 9,
        maxPanelCapacity: 10,
      };
      const docHighVacancy = {
        ...candidateB,
        id: 'doc-b-high-vac',
        ratingAvg: 4.5,
        activePanelCount: 1,
        maxPanelCapacity: 10,
      };
      prismaMock.doctor.findMany.mockResolvedValue([docHighVacancy, docLowVacancy]);
      prismaMock.medicalContract.findMany.mockResolvedValue([
        ...Array.from({ length: 9 }, () => ({ doctorId: 'doc-a-low-vac' })),
        { doctorId: 'doc-b-high-vac' },
      ]);
      jevClientMock.scoreCandidates.mockResolvedValue({
        ok: true,
        modelVersion: 'd3:4b',
        scores: [
          { doctorId: 'doc-a-low-vac', fitScore: 0.9 },
          { doctorId: 'doc-b-high-vac', fitScore: 0.9 },
        ],
      });

      const res = await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        careCategories: ['Y học gia đình'],
        districtArea: 'Quận 1, TP.HCM',
      });

      expect(res.outcome).toBe('MATCHED');
      if (res.outcome === 'MATCHED') {
        expect(res.doctor.id).toBe('doc-a-low-vac');
      }
    });

    it('prioritizes higher vacancyScore on tie when tieBreakerMode is LOAD_BALANCE', async () => {
      const { service, prismaMock, jevClientMock } = createConfiguredService({
        fitWeight: 1.0,
        vacancyWeight: 0.0,
        tieBreakerMode: 'LOAD_BALANCE',
      });
      const docLowVacancy = {
        ...candidateA,
        id: 'doc-a-low-vac',
        ratingAvg: 4.9,
        activePanelCount: 9,
        maxPanelCapacity: 10,
      };
      const docHighVacancy = {
        ...candidateB,
        id: 'doc-b-high-vac',
        ratingAvg: 4.5,
        activePanelCount: 1,
        maxPanelCapacity: 10,
      };
      prismaMock.doctor.findMany.mockResolvedValue([docLowVacancy, docHighVacancy]);
      prismaMock.medicalContract.findMany.mockResolvedValue([
        ...Array.from({ length: 9 }, () => ({ doctorId: 'doc-a-low-vac' })),
        { doctorId: 'doc-b-high-vac' },
      ]);
      jevClientMock.scoreCandidates.mockResolvedValue({
        ok: true,
        modelVersion: 'd3:4b',
        scores: [
          { doctorId: 'doc-a-low-vac', fitScore: 0.9 },
          { doctorId: 'doc-b-high-vac', fitScore: 0.9 },
        ],
      });

      const res = await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        careCategories: ['Y học gia đình'],
        districtArea: 'Quận 1, TP.HCM',
      });

      expect(res.outcome).toBe('MATCHED');
      if (res.outcome === 'MATCHED') {
        expect(res.doctor.id).toBe('doc-b-high-vac');
      }
    });

    it('passes areaMatchLabel for each candidate to jevClient.scoreCandidates', async () => {
      const { service, prismaMock, jevClientMock } = createConfiguredService();
      const docSameDistrict = {
        ...candidateA,
        id: 'doc-q1',
        facility: { ...candidateA.facility, address: 'Quận 1, TP.HCM' },
      };
      const docSameCity = {
        ...candidateB,
        id: 'doc-q7',
        facility: { ...candidateB.facility, address: 'Quận 7, TP.HCM' },
      };
      const docOtherCity = {
        ...candidateB,
        id: 'doc-hn',
        facility: { ...candidateB.facility, address: 'Quận Cầu Giấy, Hà Nội' },
      };
      prismaMock.doctor.findMany.mockResolvedValue([
        docSameDistrict,
        docSameCity,
        docOtherCity,
      ]);
      jevClientMock.scoreCandidates.mockResolvedValue({
        ok: true,
        modelVersion: 'd3:4b',
        scores: [
          { doctorId: 'doc-q1', fitScore: 0.9 },
          { doctorId: 'doc-q7', fitScore: 0.7 },
          { doctorId: 'doc-hn', fitScore: 0.4 },
        ],
      });

      await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        careCategories: ['Y học gia đình'],
        districtArea: 'Quận 1, TP.HCM',
      });

      const sentCandidates = jevClientMock.scoreCandidates.mock.calls[0][0].candidates;
      const byId = new Map(sentCandidates.map((c: any) => [c.id, c]));
      expect((byId.get('doc-q1') as any).areaMatchLabel).toBe('Cùng quận/phường');
      expect((byId.get('doc-q7') as any).areaMatchLabel).toBe('Quận lân cận / Cùng thành phố');
      expect((byId.get('doc-hn') as any).areaMatchLabel).toBe('Khác khu vực');
    });

    it('enforces maxAlternatives, sessionTtlHours, minCandidatesBeforeRelax, fallbackAreaWeight, and allowFamilyProfilePrefill=false', async () => {
      const { service, prismaMock, jevClientMock } = createConfiguredService({
        maxAlternatives: 1,
        sessionTtlHours: 48,
        minCandidatesBeforeRelax: 1,
        fallbackAreaWeight: 0.8,
        allowFamilyProfilePrefill: false,
      });
      prismaMock.familyUnit = {
        findUnique: jest.fn().mockResolvedValue({
          id: 'fam-1',
          homeAddress: 'Quận 1, TP.HCM',
          patients: [
            {
              dateOfBirth: new Date('1960-01-01'),
              chronicDiseases: 'Tăng huyết áp',
              chronicConditions: [],
            },
          ],
        }),
      };
      const doc3 = { ...candidateB, id: 'doc-c' };
      prismaMock.doctor.findMany.mockResolvedValueOnce([candidateA, candidateB, doc3]);
      jevClientMock.scoreCandidates.mockResolvedValue({
        ok: false,
        modelVersion: 'd3:4b',
        scores: [],
        errorReason: 'DISABLED',
      });

      const beforeCall = Date.now();
      const res = await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        requestedAcademicTitle: 'ThS.BS',
        careCategories: ['Tim mạch'],
        districtArea: 'Quận 1, TP.HCM',
        useFamilyHealthProfile: true,
      } as any);

      // minCandidatesBeforeRelax=1 & tier1Rows=3 >= 1 => không query tier 2
      expect(prismaMock.doctor.findMany).toHaveBeenCalledTimes(1);
      // allowFamilyProfilePrefill=false => không nạp familyHealthSummary
      const sentInput = jevClientMock.scoreCandidates.mock.calls[0][0];
      expect(sentInput.familyHealthSummary).toBeNull();

      expect(res.outcome).toBe('MATCHED');
      if (res.outcome === 'MATCHED') {
        expect(res.alternatives).toHaveLength(1);
        const ttlHours = (new Date(res.expiresAt).getTime() - beforeCall) / 3_600_000;
        expect(ttlHours).toBeGreaterThan(47.9);
        expect(ttlHours).toBeLessThan(48.1);
      }
    });

    it('ghép provinceName/wardName với facility.address để nhận diện đúng Cùng tỉnh/TP cho dữ liệu cũ', async () => {
      const { service, prismaMock, jevClientMock } = createConfiguredService();
      const legacyFacilityDoc = {
        ...candidateA,
        id: 'doc-duc-giang',
        doctorName: 'GS.TS.BS olodo',
        facility: {
          id: 'fac-duc-giang',
          facilityName: 'Bệnh Viên Đa Khoa Đức GiangB',
          address: 'Gia Lâm',
          wardName: null,
          provinceName: 'Thành phố Hà Nội',
          hotline: '1900 1111',
        },
      };
      prismaMock.doctor.findMany.mockResolvedValue([legacyFacilityDoc]);
      prismaMock.medicalContract.findMany.mockResolvedValue([]);
      jevClientMock.scoreCandidates.mockResolvedValue({
        ok: false,
        modelVersion: 'd3:4b',
        scores: [],
        errorReason: 'DISABLED',
      });

      const res = await service.matchDoctors(familyUser, {
        packageId: 'pkg-1',
        memberCount: 4,
        districtArea: 'Xã Thạch Thất, Thành phố Hà Nội',
        includeNearbyAreas: true,
      } as any);

      const sentCandidate = jevClientMock.scoreCandidates.mock.calls[0][0].candidates[0];
      expect(sentCandidate.facilityAddress).toBe('Gia Lâm, Thành phố Hà Nội');
      expect(sentCandidate.areaMatchLabel).toBe('Quận lân cận / Cùng thành phố');

      expect(res.outcome).toBe('MATCHED');
      if (res.outcome === 'MATCHED') {
        expect(res.facility.address).toBe('Gia Lâm, Thành phố Hà Nội');
        const areaRow = res.comparisonRows.find((r) => r.criterion === 'Khu vực sống');
        expect(areaRow?.isMatched).toBe(true);
        expect(areaRow?.doctorMatch).toContain('Cùng tỉnh/TP');
        expect(areaRow?.doctorMatch).toContain('Gia Lâm, Thành phố Hà Nội');
      }
    });
  });
});
