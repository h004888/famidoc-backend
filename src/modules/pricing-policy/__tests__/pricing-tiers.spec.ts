import { HttpStatus } from '@nestjs/common';
import { buildDoctorTierWhere } from '../doctor-tier-where';
import {
  degreesAtLeast,
  doctorPricingTierView,
  effectiveDoctorGroup,
  effectiveFacilityTier,
  emptyPricingPolicy,
  parseDoctorDegree,
  resolveTierSurcharge,
} from '../pricing-tiers';
import { PricingPolicyService } from '../pricing-policy.service';

describe('pricing-tiers', () => {
  it.each([
    ['', null],
    ['BS', 'BS'],
    ['Bác sĩ', 'BS'],
    ['BSNT', 'BSNT'],
    ['Bác sĩ nội trú', 'BSNT'],
    ['ThS.BS', 'THS'],
    ['Thạc sĩ', 'THS'],
    ['BS.CKI', 'CKI'],
    ['BSCK1', 'CKI'],
    ['BS.CKII', 'CKII'],
    ['Chuyên khoa 2', 'CKII'],
    ['TS.BS', 'TS'],
    ['Tiến sĩ', 'TS'],
    ['PGS.TS.BS', 'PGS'],
    ['Phó giáo sư', 'PGS'],
    ['GS.TS', 'GS'],
  ])('nhận diện học hàm "%s" → %s', (title, degree) => {
    expect(parseDoctorDegree(title)).toBe(degree);
  });

  it('nhóm giá: BS cơ bản, ThS/CKI nhóm 1, CKII/TS nhóm 2, PGS/GS nhóm 3', () => {
    expect(degreesAtLeast('GROUP_2')).toEqual(['CKII', 'TS', 'PGS', 'GS']);
    expect(degreesAtLeast('GROUP_3')).toEqual(['PGS', 'GS']);
  });

  it('trình độ chưa có văn bằng được duyệt thì tính mức cơ bản', () => {
    expect(effectiveDoctorGroup({ doctorDegree: 'TS', degreeVerified: false })).toBe('BASIC');
    expect(effectiveDoctorGroup({ doctorDegree: 'TS', degreeVerified: true })).toBe('GROUP_2');
    expect(effectiveDoctorGroup({ doctorDegree: null, degreeVerified: true })).toBe('BASIC');
  });

  it('hạng CSYT chưa được Admin xác nhận thì coi là phòng khám thông thường', () => {
    expect(effectiveFacilityTier({ facilityTier: 'CENTRAL', facilityTierVerifiedAt: null })).toBe(
      'STANDARD_CLINIC',
    );
    expect(
      effectiveFacilityTier({ facilityTier: 'CENTRAL', facilityTierVerifiedAt: new Date() }),
    ).toBe('CENTRAL');
  });

  it('phụ thu mỗi lượt = phụ thu hạng CSYT + phụ thu nhóm trình độ', () => {
    const policy = emptyPricingPolicy();
    policy.version = 4;
    policy.facilityTierSurcharges.PROVINCIAL = { homeVisitVnd: 100_000, videoVnd: 30_000 };
    policy.doctorGroupSurcharges.GROUP_3 = { homeVisitVnd: 250_000, videoVnd: 80_000 };
    expect(resolveTierSurcharge(policy, 'PROVINCIAL', 'GROUP_3')).toEqual({
      facilityTier: 'PROVINCIAL',
      doctorGroup: 'GROUP_3',
      homeVisitVnd: 350_000,
      videoVnd: 110_000,
      policyVersion: 4,
    });
  });

  it('doctorPricingTierView trả hạng có hiệu lực kèm nhãn', () => {
    expect(
      doctorPricingTierView({
        doctorDegree: 'PGS',
        facility: { facilityTier: 'CENTRAL', facilityTierVerifiedAt: new Date() },
        credentials: [{ credentialType: 'DEGREE', platformApproved: true }],
      }),
    ).toMatchObject({ facilityTier: 'CENTRAL', doctorGroup: 'GROUP_3' });
  });
});

describe('buildDoctorTierWhere (lọc bác sĩ khi ghép)', () => {
  it('không chọn hạng thì không lọc', () => {
    expect(buildDoctorTierWhere(undefined, undefined)).toEqual([]);
    expect(buildDoctorTierWhere(null, 'BASIC')).toEqual([]);
  });

  it('hạng phòng khám thường gồm cả CSYT chưa được xác nhận hạng', () => {
    expect(buildDoctorTierWhere('STANDARD_CLINIC')).toEqual([
      {
        facility: {
          OR: [{ facilityTier: 'STANDARD_CLINIC' }, { facilityTierVerifiedAt: null }],
        },
      },
    ]);
  });

  it('hạng cao chỉ lấy CSYT đã được xác nhận đúng hạng; trình độ cần văn bằng đã duyệt', () => {
    expect(buildDoctorTierWhere('CENTRAL', 'GROUP_2')).toEqual([
      { facility: { facilityTier: 'CENTRAL', facilityTierVerifiedAt: { not: null } } },
      {
        doctorDegree: { in: ['CKII', 'TS', 'PGS', 'GS'] },
        credentials: { some: { credentialType: 'DEGREE', platformApproved: true } },
      },
    ]);
  });
});

describe('PricingPolicyService', () => {
  const makePrisma = () => ({
    pricingPolicy: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
    },
    doctor: { findUnique: jest.fn() },
    healthcareFacility: { findUnique: jest.fn(), update: jest.fn(), findMany: jest.fn() },
  });

  it('chưa có chính sách thì mọi phụ thu bằng 0', async () => {
    const prisma = makePrisma();
    prisma.pricingPolicy.findFirst.mockResolvedValue(null);
    const service = new PricingPolicyService(prisma as never);
    const policy = await service.getActive();
    expect(policy.version).toBe(0);
    expect(policy.facilityTierSurcharges.CENTRAL).toEqual({ homeVisitVnd: 0, videoVnd: 0 });
  });

  it('lưu phiên bản mới tăng version', async () => {
    const prisma = makePrisma();
    prisma.pricingPolicy.findFirst.mockResolvedValue({ version: 2 });
    prisma.pricingPolicy.create.mockImplementation(({ data }) =>
      Promise.resolve({ ...data, createdAt: new Date('2026-12-05T00:00:00Z') }),
    );
    const service = new PricingPolicyService(prisma as never);
    const rate = { homeVisitVnd: 10_000, videoVnd: 5_000 };
    const zero = { homeVisitVnd: 0, videoVnd: 0 };
    const result = await service.publish(
      {
        facilityTierSurcharges: {
          STANDARD_CLINIC: zero,
          PREMIUM_PRIVATE: rate,
          PROVINCIAL: rate,
          CENTRAL: rate,
        },
        doctorGroupSurcharges: { BASIC: zero, GROUP_1: rate, GROUP_2: rate, GROUP_3: rate },
        note: '  Áp dụng từ 01/2027 ',
      },
      'admin-1',
    );
    expect(prisma.pricingPolicy.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ version: 3, note: 'Áp dụng từ 01/2027', createdById: 'admin-1' }),
      }),
    );
    expect(result.version).toBe(3);
  });

  it('bác sĩ không đạt hạng gia đình đã chọn → 409 PRICING_TIER_NOT_MET', () => {
    const service = new PricingPolicyService(makePrisma() as never);
    try {
      service.assertMeetsRequest(
        { doctorId: 'd', facilityId: 'f', facilityTier: 'PROVINCIAL', doctorGroup: 'GROUP_1' },
        { facilityTier: 'CENTRAL', doctorGroup: 'GROUP_2' },
      );
      fail('phải ném lỗi');
    } catch (error: any) {
      expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
      expect(error.errorCode).toBe('PRICING_TIER_NOT_MET');
      expect(error.conditions.map((c: { code: string }) => c.code)).toEqual([
        'TIER_FACILITY',
        'TIER_DOCTOR',
      ]);
    }
  });

  it('bác sĩ trình độ cao hơn yêu cầu vẫn hợp lệ', () => {
    const service = new PricingPolicyService(makePrisma() as never);
    expect(() =>
      service.assertMeetsRequest(
        { doctorId: 'd', facilityId: 'f', facilityTier: 'CENTRAL', doctorGroup: 'GROUP_3' },
        { facilityTier: 'CENTRAL', doctorGroup: 'GROUP_1' },
      ),
    ).not.toThrow();
  });

  it('Admin xác nhận hạng → có hiệu lực tính giá', async () => {
    const prisma = makePrisma();
    const verifiedAt = new Date();
    prisma.healthcareFacility.findUnique
      .mockResolvedValueOnce({ id: 'f1', facilityName: 'PK A', facilityTier: 'CENTRAL', facilityTierVerifiedAt: null })
      .mockResolvedValueOnce({
        id: 'f1',
        facilityName: 'PK A',
        facilityTier: 'CENTRAL',
        facilityTierVerifiedAt: verifiedAt,
        facilityTierVerifiedBy: 'admin-1',
      });
    const service = new PricingPolicyService(prisma as never);
    const view = await service.adminSetFacilityTier('f1', { facilityTier: 'CENTRAL', verified: true }, 'admin-1');
    expect(prisma.healthcareFacility.update).toHaveBeenCalledWith({
      where: { id: 'f1' },
      data: expect.objectContaining({ facilityTier: 'CENTRAL', facilityTierVerifiedBy: 'admin-1' }),
    });
    expect(view.effectiveTier).toBe('CENTRAL');
  });

  it('khi đổi hạng CSYT làm lệch hạng đã yêu cầu → hết hạn phiên ghép dở, trả hàng chờ về QUEUED và thông báo người dùng', async () => {
    const verifiedAt = new Date();
    const prisma = {
      ...makePrisma(),
      matchingSession: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'ms-1', userId: 'u-1', requestedFacilityTier: 'CENTRAL' },
          { id: 'ms-2', userId: 'u-2', requestedFacilityTier: 'STANDARD_CLINIC' },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      matchingQueueRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'mq-1', userId: 'u-3', requestedFacilityTier: 'CENTRAL' },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      notification: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    prisma.healthcareFacility.findUnique
      .mockResolvedValueOnce({
        id: 'f1',
        facilityName: 'PK A',
        facilityTier: 'CENTRAL',
        facilityTierVerifiedAt: verifiedAt,
      })
      .mockResolvedValueOnce({
        id: 'f1',
        facilityName: 'PK A',
        facilityTier: 'STANDARD_CLINIC',
        facilityTierVerifiedAt: verifiedAt,
        facilityTierVerifiedBy: 'admin-1',
      });

    const service = new PricingPolicyService(prisma as never);
    await service.adminSetFacilityTier(
      'f1',
      { facilityTier: 'STANDARD_CLINIC', verified: true },
      'admin-1',
    );

    expect(prisma.matchingSession.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['ms-1'] } },
      data: { status: 'EXPIRED' },
    });
    expect(prisma.matchingQueueRequest.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['mq-1'] } },
      data: {
        status: 'QUEUED',
        assignedDoctorId: null,
        assignedFacilityId: null,
        assignedByUserId: null,
        assignedAt: null,
      },
    });
    expect(prisma.notification.createMany).toHaveBeenCalledTimes(2);
  });

  it('publish() từ chối khi thiếu key hạng CSYT đang active trong DB', async () => {
    const prisma = {
      ...makePrisma(),
      facilityPricingTier: {
        findMany: jest.fn().mockResolvedValue([
          { code: 'STANDARD_CLINIC', nameVi: 'Phòng khám thông thường', isBase: true, sortOrder: 1 },
          { code: 'INTL', nameVi: 'Bệnh viện Quốc tế', isBase: false, sortOrder: 2 },
        ]),
      },
      doctorPricingGroup: {
        findMany: jest.fn().mockResolvedValue([
          { code: 'BASIC', nameVi: 'Bác sĩ đa khoa (BS)', rankOrder: 1, isBase: true, sortOrder: 1 },
        ]),
      },
    };
    const service = new PricingPolicyService(prisma as never);
    await expect(
      service.publish(
        {
          facilityTierSurcharges: { STANDARD_CLINIC: { homeVisitVnd: 0, videoVnd: 0 } },
          doctorGroupSurcharges: { BASIC: { homeVisitVnd: 0, videoVnd: 0 } },
        },
        'admin-1',
      ),
    ).rejects.toThrow(/Thiếu phụ thu cho hạng CSYT/);
  });

  it('publish() chấp nhận bậc isBase tùy biến hoặc mặc định có phụ thu > 0 đ (bội số 1.000)', async () => {
    const prisma = {
      ...makePrisma(),
      facilityPricingTier: {
        findMany: jest.fn().mockResolvedValue([
          { code: 'CUSTOM_BASE', nameVi: 'Mức cơ bản mới', isBase: true, sortOrder: 1 },
        ]),
      },
      doctorPricingGroup: {
        findMany: jest.fn().mockResolvedValue([
          { code: 'BASIC', nameVi: 'Bác sĩ đa khoa (BS)', rankOrder: 1, isBase: true, sortOrder: 1 },
        ]),
      },
    };
    prisma.pricingPolicy.findFirst.mockResolvedValue({ version: 1 });
    prisma.pricingPolicy.create.mockImplementation(({ data }) =>
      Promise.resolve({ ...data, createdAt: new Date('2026-12-20T00:00:00Z') }),
    );
    const service = new PricingPolicyService(prisma as never);
    const result = await service.publish(
      {
        facilityTierSurcharges: { CUSTOM_BASE: { homeVisitVnd: 10_000, videoVnd: 0 } },
        doctorGroupSurcharges: { BASIC: { homeVisitVnd: 0, videoVnd: 20_000 } },
      },
      'admin-1',
    );
    expect(prisma.pricingPolicy.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          version: 2,
          facilityTierSurcharges: { CUSTOM_BASE: { homeVisitVnd: 10_000, videoVnd: 0 } },
          doctorGroupSurcharges: { BASIC: { homeVisitVnd: 0, videoVnd: 20_000 } },
        }),
      }),
    );
    expect(result.version).toBe(2);
  });
});
