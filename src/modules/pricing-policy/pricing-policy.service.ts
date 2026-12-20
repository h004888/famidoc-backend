import { HttpStatus, Injectable } from '@nestjs/common';
import { DoctorCredentialType, Prisma } from '@prisma/client';
import { PrismaService } from '../../core/database/prisma.service';
import { PricingErrorCode } from '../../core/constants/error-codes.constant';
import { BaseApiException } from '../../core/exceptions/api.exception';
import type {
  AdminSetFacilityTierDto,
  PublishPricingPolicyDto,
} from './pricing-policy.dto';
import {
  DEFAULT_BASE_DOCTOR_GROUP,
  DEFAULT_BASE_FACILITY_TIER,
  DEGREE_GROUP,
  DOCTOR_GROUP_LABELS,
  DOCTOR_PRICE_GROUPS,
  FACILITY_TIER_LABELS,
  FACILITY_TIERS,
  type DoctorGroupSurcharges,
  type DoctorPriceGroup,
  type FacilityTier,
  type FacilityTierSurcharges,
  type PricingDoctorGroupOption,
  type PricingFacilityTierOption,
  type PricingOptions,
  type PricingPolicySnapshot,
  type TierSurchargeSelection,
  effectiveDoctorGroup,
  effectiveFacilityTier,
  emptyPricingPolicy,
  groupRank,
  resolveTierSurcharge,
} from './pricing-tiers';

type PolicyRow = {
  version: number;
  facilityTierSurcharges: Prisma.JsonValue;
  doctorGroupSurcharges: Prisma.JsonValue;
  note: string | null;
  createdAt: Date;
};

/** Gộp dữ liệu JSON đã lưu với khung mặc định để luôn đủ khóa (thêm hạng mới không vỡ dữ liệu cũ). */
function toSnapshot(
  row: PolicyRow | null,
  activeFacilityCodes: string[] = FACILITY_TIERS,
  activeGroupCodes: string[] = DOCTOR_PRICE_GROUPS,
): PricingPolicySnapshot {
  const base = emptyPricingPolicy();
  for (const code of activeFacilityCodes) {
    if (!base.facilityTierSurcharges[code]) {
      base.facilityTierSurcharges[code] = { homeVisitVnd: 0, videoVnd: 0 };
    }
  }
  for (const code of activeGroupCodes) {
    if (!base.doctorGroupSurcharges[code]) {
      base.doctorGroupSurcharges[code] = { homeVisitVnd: 0, videoVnd: 0 };
    }
  }
  if (!row) return base;
  const f = (row.facilityTierSurcharges ?? {}) as Partial<FacilityTierSurcharges>;
  const d = (row.doctorGroupSurcharges ?? {}) as Partial<DoctorGroupSurcharges>;
  for (const [k, v] of Object.entries(f)) {
    if (v) base.facilityTierSurcharges[k] = v;
  }
  for (const [k, v] of Object.entries(d)) {
    if (v) base.doctorGroupSurcharges[k] = v;
  }
  return {
    ...base,
    version: row.version,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface CatalogItemDto {
  id: string;
  code: string;
  nameVi: string;
  shortName?: string;
  category?: string;
  pricingTier?: string;
  priceGroup?: string;
  sortOrder: number;
}

export interface NormalizedCatalogsResponse {
  facilityTiers: CatalogItemDto[];
  doctorClinicalTiers: CatalogItemDto[];
  doctorDegrees: CatalogItemDto[];
  doctorAcademicTitles: CatalogItemDto[];
  medicalSpecialties: CatalogItemDto[];
}

function toCatalogItemDto(row: {
  id: string;
  code: string;
  nameVi: string;
  shortName?: string | null;
  category?: string | null;
  pricingTier?: string | null;
  priceGroup?: string | null;
  sortOrder: number;
}): CatalogItemDto {
  const item: CatalogItemDto = {
    id: row.id,
    code: row.code,
    nameVi: row.nameVi,
    sortOrder: row.sortOrder,
  };
  if (row.shortName) item.shortName = row.shortName;
  if (row.category) item.category = row.category;
  if (row.pricingTier) item.pricingTier = row.pricingTier;
  if (row.priceGroup) item.priceGroup = row.priceGroup;
  return item;
}

export interface DoctorPricingProfile {
  doctorId: string;
  facilityId: string;
  facilityTier: FacilityTier;
  doctorGroup: DoctorPriceGroup;
}

export function extractMatchingCandidateDoctorIds(session: {
  matchedDoctorId?: string | null;
  candidateSnapshots?: unknown;
}): string[] {
  const ids = new Set<string>();
  if (
    typeof session.matchedDoctorId === 'string' &&
    session.matchedDoctorId.trim()
  ) {
    ids.add(session.matchedDoctorId.trim());
  }
  if (Array.isArray(session.candidateSnapshots)) {
    for (const item of session.candidateSnapshots) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as { doctorId?: unknown }).doctorId === 'string' &&
        (item as { doctorId: string }).doctorId.trim()
      ) {
        ids.add((item as { doctorId: string }).doctorId.trim());
      }
    }
  }
  return Array.from(ids);
}

@Injectable()
export class PricingPolicyService {
  constructor(private readonly prisma: PrismaService) {}

  private async loadActiveFacilityTiers() {
    if (typeof this.prisma.facilityPricingTier?.findMany === 'function') {
      const rows = await this.prisma.facilityPricingTier.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
        select: { code: true, nameVi: true, isBase: true, sortOrder: true },
      });
      if (rows.length > 0) return rows;
    }
    return FACILITY_TIERS.map((code, idx) => ({
      code,
      nameVi: FACILITY_TIER_LABELS[code] ?? code,
      isBase: code === DEFAULT_BASE_FACILITY_TIER,
      sortOrder: idx + 1,
    }));
  }

  private async loadActiveDoctorGroups() {
    if (typeof this.prisma.doctorPricingGroup?.findMany === 'function') {
      const rows = await this.prisma.doctorPricingGroup.findMany({
        where: { isActive: true },
        orderBy: [{ rankOrder: 'asc' }, { sortOrder: 'asc' }, { code: 'asc' }],
        select: {
          code: true,
          nameVi: true,
          rankOrder: true,
          isBase: true,
          sortOrder: true,
        },
      });
      if (rows.length > 0) return rows;
    }
    return DOCTOR_PRICE_GROUPS.map((code, idx) => ({
      code,
      nameVi: DOCTOR_GROUP_LABELS[code] ?? code,
      rankOrder: idx + 1,
      isBase: code === DEFAULT_BASE_DOCTOR_GROUP,
      sortOrder: idx + 1,
    }));
  }

  async getDoctorGroupRankMap(): Promise<Record<string, number>> {
    if (typeof this.prisma.doctorPricingGroup?.findMany === 'function') {
      const rows = await this.prisma.doctorPricingGroup.findMany({
        select: { code: true, rankOrder: true },
      });
      if (rows.length > 0) {
        return Object.fromEntries(rows.map((r) => [r.code, r.rankOrder]));
      }
    }
    return Object.fromEntries(
      DOCTOR_PRICE_GROUPS.map((code, idx) => [code, idx + 1]),
    );
  }

  async getTierLabelMaps(): Promise<{
    facilityLabels: Record<string, string>;
    groupLabels: Record<string, string>;
  }> {
    const [fRows, gRows] = await Promise.all([
      typeof this.prisma.facilityPricingTier?.findMany === 'function'
        ? this.prisma.facilityPricingTier.findMany({
            select: { code: true, nameVi: true },
          })
        : Promise.resolve([]),
      typeof this.prisma.doctorPricingGroup?.findMany === 'function'
        ? this.prisma.doctorPricingGroup.findMany({
            select: { code: true, nameVi: true },
          })
        : Promise.resolve([]),
    ]);
    return {
      facilityLabels: {
        ...FACILITY_TIER_LABELS,
        ...Object.fromEntries(fRows.map((r) => [r.code, r.nameVi])),
      },
      groupLabels: {
        ...DOCTOR_GROUP_LABELS,
        ...Object.fromEntries(gRows.map((r) => [r.code, r.nameVi])),
      },
    };
  }

  async getActive(): Promise<PricingPolicySnapshot> {
    const [row, facilityTiers, doctorGroups] = await Promise.all([
      this.prisma.pricingPolicy.findFirst({
        orderBy: { version: 'desc' },
      }),
      this.loadActiveFacilityTiers(),
      this.loadActiveDoctorGroups(),
    ]);
    return toSnapshot(
      row,
      facilityTiers.map((t) => t.code),
      doctorGroups.map((g) => g.code),
    );
  }

  /** Bản công khai cho gia đình: kèm nhãn để hiển thị lựa chọn. */
  async getPublic() {
    const [policy, facilityTiers, doctorGroups] = await Promise.all([
      this.getActive(),
      this.loadActiveFacilityTiers(),
      this.loadActiveDoctorGroups(),
    ]);
    return {
      version: policy.version,
      facilityTiers: facilityTiers.map((t) => ({
        tier: t.code,
        label: t.nameVi,
        isBase: t.isBase,
        sortOrder: t.sortOrder,
        ...(policy.facilityTierSurcharges[t.code] ?? {
          homeVisitVnd: 0,
          videoVnd: 0,
        }),
      })),
      doctorGroups: doctorGroups.map((g) => ({
        group: g.code,
        label: g.nameVi,
        rankOrder: g.rankOrder,
        isBase: g.isBase,
        sortOrder: g.sortOrder,
        ...(policy.doctorGroupSurcharges[g.code] ?? {
          homeVisitVnd: 0,
          videoVnd: 0,
        }),
      })),
    };
  }

  async history(limit = 20): Promise<PricingPolicySnapshot[]> {
    const rows = await this.prisma.pricingPolicy.findMany({
      orderBy: { version: 'desc' },
      take: limit,
    });
    return rows.map((r) => toSnapshot(r));
  }

  async publish(
    dto: PublishPricingPolicyDto,
    actorId: string,
  ): Promise<PricingPolicySnapshot> {
    const [activeFacilityTiers, activeDoctorGroups] = await Promise.all([
      this.loadActiveFacilityTiers(),
      this.loadActiveDoctorGroups(),
    ]);

    for (const t of activeFacilityTiers) {
      const rate = dto.facilityTierSurcharges[t.code];
      if (!rate) {
        throw new BaseApiException({
          errorCode: PricingErrorCode.PRICING_POLICY_INVALID,
          status: HttpStatus.BAD_REQUEST,
          message: `Thiếu phụ thu cho hạng CSYT "${t.nameVi}".`,
        });
      }
    }

    for (const g of activeDoctorGroups) {
      const rate = dto.doctorGroupSurcharges[g.code];
      if (!rate) {
        throw new BaseApiException({
          errorCode: PricingErrorCode.PRICING_POLICY_INVALID,
          status: HttpStatus.BAD_REQUEST,
          message: `Thiếu phụ thu cho nhóm bác sĩ "${g.nameVi}".`,
        });
      }
    }

    const facilityTierSurcharges = Object.fromEntries(
      activeFacilityTiers.map((t) => [
        t.code,
        {
          homeVisitVnd: dto.facilityTierSurcharges[t.code].homeVisitVnd,
          videoVnd: dto.facilityTierSurcharges[t.code].videoVnd,
        },
      ]),
    );
    const doctorGroupSurcharges = Object.fromEntries(
      activeDoctorGroups.map((g) => [
        g.code,
        {
          homeVisitVnd: dto.doctorGroupSurcharges[g.code].homeVisitVnd,
          videoVnd: dto.doctorGroupSurcharges[g.code].videoVnd,
        },
      ]),
    );
    const latest = await this.prisma.pricingPolicy.findFirst({
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const row = await this.prisma.pricingPolicy.create({
      data: {
        version: (latest?.version ?? 0) + 1,
        facilityTierSurcharges,
        doctorGroupSurcharges,
        note: dto.note?.trim() || null,
        createdById: actorId,
      },
    });
    return toSnapshot(
      row,
      activeFacilityTiers.map((t) => t.code),
      activeDoctorGroups.map((g) => g.code),
    );
  }

  resolve(
    policy: PricingPolicySnapshot,
    facilityTier: FacilityTier,
    doctorGroup: DoctorPriceGroup,
  ): TierSurchargeSelection {
    return resolveTierSurcharge(policy, facilityTier, doctorGroup);
  }

  /** Hạng có hiệu lực của một bác sĩ (theo CSYT đã xác nhận + văn bằng đã duyệt). */
  async doctorPricingProfile(
    doctorId: string,
  ): Promise<DoctorPricingProfile | null> {
    const doctor = await this.prisma.doctor.findUnique({
      where: { id: doctorId },
      select: {
        id: true,
        facilityId: true,
        doctorDegree: true,
        degreeCatalog: { select: { priceGroup: true } },
        academicTitleCatalog: { select: { priceGroup: true } },
        facility: {
          select: { facilityTier: true, facilityTierVerifiedAt: true },
        },
        credentials: {
          where: {
            credentialType: DoctorCredentialType.DEGREE,
            platformApproved: true,
          },
          select: { id: true },
          take: 1,
        },
      },
    });
    if (!doctor) return null;
    const rankMap = await this.getDoctorGroupRankMap();
    const candidates = [
      doctor.degreeCatalog?.priceGroup,
      doctor.academicTitleCatalog?.priceGroup,
    ].filter((g): g is string => Boolean(g));
    const resolvedPriceGroup =
      candidates.length > 0
        ? candidates.sort((a, b) => groupRank(b, rankMap) - groupRank(a, rankMap))[0]
        : doctor.doctorDegree
          ? DEGREE_GROUP[doctor.doctorDegree]
          : null;

    return {
      doctorId: doctor.id,
      facilityId: doctor.facilityId,
      facilityTier: effectiveFacilityTier(doctor.facility),
      doctorGroup: effectiveDoctorGroup({
        doctorDegree: doctor.doctorDegree,
        resolvedPriceGroup,
        degreeVerified: doctor.credentials.length > 0,
      }),
    };
  }

  /** Trích xuất toàn bộ doctorId ứng viên (ứng viên #1-#4) từ phiên gợi ý. */
  static extractMatchingCandidateDoctorIds(session: {
    matchedDoctorId?: string | null;
    candidateSnapshots?: unknown;
  }): string[] {
    return extractMatchingCandidateDoctorIds(session);
  }

  /** Hạng gia đình đã chọn khi ghép (phiên ghép hoặc hàng chờ), kèm bác sĩ đã ghép nếu có. */
  async requestedTiersFor(ctx: {
    matchingSessionId?: string;
    queueRequestId?: string;
  }): Promise<{
    facilityTier: FacilityTier | null;
    doctorGroup: DoctorPriceGroup | null;
    doctorId: string | null;
    candidateDoctorIds?: string[];
  }> {
    if (ctx.matchingSessionId) {
      const row = await this.prisma.matchingSession.findUnique({
        where: { id: ctx.matchingSessionId },
        select: {
          requestedFacilityTier: true,
          requestedDoctorGroup: true,
          matchedDoctorId: true,
          candidateSnapshots: true,
        },
      });
      if (row) {
        return {
          facilityTier: row.requestedFacilityTier,
          doctorGroup: row.requestedDoctorGroup,
          doctorId: row.matchedDoctorId,
          candidateDoctorIds: extractMatchingCandidateDoctorIds(row),
        };
      }
    }
    if (ctx.queueRequestId) {
      const row = await this.prisma.matchingQueueRequest.findUnique({
        where: { id: ctx.queueRequestId },
        select: {
          requestedFacilityTier: true,
          requestedDoctorGroup: true,
          assignedDoctorId: true,
        },
      });
      if (row) {
        return {
          facilityTier: row.requestedFacilityTier,
          doctorGroup: row.requestedDoctorGroup,
          doctorId: row.assignedDoctorId,
        };
      }
    }
    return { facilityTier: null, doctorGroup: null, doctorId: null };
  }

  async facilityEffectiveTier(facilityId: string): Promise<FacilityTier> {
    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { id: facilityId },
      select: { facilityTier: true, facilityTierVerifiedAt: true },
    });
    if (!facility) {
      throw new BaseApiException({
        errorCode: PricingErrorCode.PRICING_FACILITY_NOT_FOUND,
        status: HttpStatus.NOT_FOUND,
        message: 'Không tìm thấy cơ sở y tế để tính giá.',
      });
    }
    return effectiveFacilityTier(facility);
  }

  /**
   * Bác sĩ được ghép phải đúng hạng CSYT và đạt tối thiểu nhóm trình độ gia đình đã chọn,
   * vì phụ thu đã được tính theo lựa chọn đó.
   */
  assertMeetsRequest(
    profile: DoctorPricingProfile,
    requested: { facilityTier?: FacilityTier | null; doctorGroup?: DoctorPriceGroup | null },
    ctx?: {
      rankMap?: Record<string, number>;
      facilityLabels?: Record<string, string>;
      groupLabels?: Record<string, string>;
    },
  ): void {
    const fLabel = (code: string) =>
      ctx?.facilityLabels?.[code] ?? FACILITY_TIER_LABELS[code] ?? code;
    const gLabel = (code: string) =>
      ctx?.groupLabels?.[code] ?? DOCTOR_GROUP_LABELS[code] ?? code;

    const conditions: Array<{ code: string; condition: string; message: string }> = [];
    if (requested.facilityTier && profile.facilityTier !== requested.facilityTier) {
      conditions.push({
        code: 'TIER_FACILITY',
        condition: `Hạng CSYT = ${fLabel(requested.facilityTier)}`,
        message: `Bác sĩ thuộc ${fLabel(profile.facilityTier)}, khác hạng CSYT gia đình đã chọn.`,
      });
    }
    if (
      requested.doctorGroup &&
      groupRank(profile.doctorGroup, ctx?.rankMap) <
        groupRank(requested.doctorGroup, ctx?.rankMap)
    ) {
      conditions.push({
        code: 'TIER_DOCTOR',
        condition: `Trình độ ≥ ${gLabel(requested.doctorGroup)}`,
        message: `Bác sĩ ở mức ${gLabel(profile.doctorGroup)}, thấp hơn trình độ gia đình đã chọn.`,
      });
    }
    if (conditions.length > 0) {
      throw new BaseApiException({
        errorCode: PricingErrorCode.PRICING_TIER_NOT_MET,
        status: HttpStatus.CONFLICT,
        message: 'Bác sĩ không đạt hạng CSYT/trình độ gia đình đã chọn khi báo giá.',
        conditions,
      });
    }
  }

  // ── Hạng CSYT: CSYT tự khai → Admin xác nhận ─────────────────────────────

  private async facilityTierView(where: { id: string } | { userId: string }) {
    const facility = await this.prisma.healthcareFacility.findUnique({
      where,
      select: {
        id: true,
        facilityName: true,
        facilityTier: true,
        facilityTierId: true,
        technicalLevel: true,
        facilityTierCatalog: {
          select: {
            id: true,
            code: true,
            nameVi: true,
            hospitalGrade: true,
            technicalLevel: true,
            pricingTier: true,
          },
        },
        facilityTierVerifiedAt: true,
        facilityTierVerifiedBy: true,
      },
    });
    if (!facility) {
      throw new BaseApiException({
        errorCode: PricingErrorCode.PRICING_FACILITY_NOT_FOUND,
        status: HttpStatus.NOT_FOUND,
        message: 'Không tìm thấy cơ sở y tế.',
      });
    }
    const effective = effectiveFacilityTier(facility);
    return {
      facilityId: facility.id,
      facilityName: facility.facilityName,
      facilityTierId: facility.facilityTierId ?? null,
      technicalLevel: facility.technicalLevel ?? null,
      facilityTierCatalog: facility.facilityTierCatalog ?? null,
      declaredTier: facility.facilityTier,
      declaredTierLabel: FACILITY_TIER_LABELS[facility.facilityTier],
      verifiedAt: facility.facilityTierVerifiedAt?.toISOString() ?? null,
      verifiedBy: facility.facilityTierVerifiedBy ?? null,
      effectiveTier: effective,
      effectiveTierLabel: FACILITY_TIER_LABELS[effective],
      pendingVerification:
        facility.facilityTier !== DEFAULT_BASE_FACILITY_TIER &&
        !facility.facilityTierVerifiedAt,
    };
  }

  /** Admin đặt hạng và xác nhận (hoặc bỏ xác nhận), đồng bộ luôn facilityTierId & technicalLevel. */
  async adminSetFacilityTier(
    facilityId: string,
    dto: AdminSetFacilityTierDto,
    actorId: string,
  ) {
    await this.facilityTierView({ id: facilityId });

    let nextFacilityTier = dto.facilityTier;
    let nextFacilityTierId: string | undefined;
    let nextTechnicalLevel:
      | 'INITIAL'
      | 'BASIC'
      | 'SPECIALIZED'
      | undefined;

    if (dto.facilityTierId) {
      const catalog = await this.prisma.facilityTierCatalog.findFirst({
        where: { id: dto.facilityTierId, isActive: true },
        select: {
          id: true,
          pricingTier: true,
          technicalLevel: true,
        },
      });
      if (!catalog) {
        throw new BaseApiException({
          errorCode: PricingErrorCode.PRICING_FACILITY_NOT_FOUND,
          status: HttpStatus.BAD_REQUEST,
          message: 'Hạng cơ sở y tế không hợp lệ hoặc đã ngừng áp dụng.',
        });
      }
      nextFacilityTier = catalog.pricingTier;
      nextFacilityTierId = catalog.id;
      nextTechnicalLevel = catalog.technicalLevel;
    } else if (dto.facilityTier && this.prisma.facilityTierCatalog?.findFirst) {
      const matchedCatalog = await this.prisma.facilityTierCatalog.findFirst({
        where: { pricingTier: dto.facilityTier, isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
        select: { id: true, technicalLevel: true },
      });
      if (matchedCatalog) {
        nextFacilityTierId = matchedCatalog.id;
        nextTechnicalLevel = matchedCatalog.technicalLevel;
      }
    }

    if (!nextFacilityTier) {
      throw new BaseApiException({
        errorCode: PricingErrorCode.PRICING_FACILITY_NOT_FOUND,
        status: HttpStatus.BAD_REQUEST,
        message: 'Vui lòng chọn hạng cơ sở y tế.',
      });
    }

    await this.prisma.healthcareFacility.update({
      where: { id: facilityId },
      data: {
        facilityTier: nextFacilityTier,
        ...(nextFacilityTierId
          ? {
              facilityTierId: nextFacilityTierId,
              technicalLevel: nextTechnicalLevel,
            }
          : {}),
        facilityTierVerifiedAt: dto.verified ? new Date() : null,
        facilityTierVerifiedBy: dto.verified ? actorId : null,
      },
    });
    const effectiveNextTier = dto.verified
      ? nextFacilityTier
      : DEFAULT_BASE_FACILITY_TIER;
    await this.reconcilePendingMatchesAfterTierChange(
      facilityId,
      effectiveNextTier,
    );
    return this.facilityTierView({ id: facilityId });
  }

  /** Hủy phiên ghép dở / trả hàng chờ về QUEUED và thông báo người dùng nếu CSYT đổi sang hạng khác yêu cầu. */
  private async reconcilePendingMatchesAfterTierChange(
    facilityId: string,
    effectiveNextTier: string,
  ): Promise<void> {
    const now = new Date();
    if (this.prisma.matchingSession?.findMany) {
      const mismatchedSessions = await this.prisma.matchingSession.findMany({
        where: {
          status: { in: ['MATCHED', 'QUEUED'] },
          contractId: null,
          expiresAt: { gt: now },
          requestedFacilityTier: { not: null },
          matchedDoctor: { facilityId },
        },
        select: { id: true, userId: true, requestedFacilityTier: true },
      });
      const toExpire = mismatchedSessions.filter(
        (s) => s.requestedFacilityTier && s.requestedFacilityTier !== effectiveNextTier,
      );
      if (toExpire.length > 0 && this.prisma.matchingSession.updateMany) {
        await this.prisma.matchingSession.updateMany({
          where: { id: { in: toExpire.map((s) => s.id) } },
          data: { status: 'EXPIRED' },
        });
        if (this.prisma.notification?.createMany) {
          const notifications = toExpire
            .filter((s): s is typeof s & { userId: string } => Boolean(s.userId))
            .map((s) => ({
              userId: s.userId,
              title: 'Phiên ghép bác sĩ đã hết hiệu lực',
              content:
                'Cơ sở y tế của bác sĩ được ghép vừa thay đổi phân hạng nên phiên ghép trước đó không còn phù hợp với yêu cầu của bạn. Vui lòng thực hiện ghép bác sĩ lại.',
              type: 'MATCHING_TIER_CHANGED',
              referenceId: s.id,
            }));
          if (notifications.length > 0) {
            await this.prisma.notification.createMany({ data: notifications });
          }
        }
      }
    }

    if (this.prisma.matchingQueueRequest?.findMany) {
      const mismatchedQueues = await this.prisma.matchingQueueRequest.findMany({
        where: {
          status: 'ASSIGNED',
          contractId: null,
          assignedFacilityId: facilityId,
          requestedFacilityTier: { not: null },
        },
        select: { id: true, userId: true, requestedFacilityTier: true },
      });
      const toRequeue = mismatchedQueues.filter(
        (q) => q.requestedFacilityTier && q.requestedFacilityTier !== effectiveNextTier,
      );
      if (toRequeue.length > 0 && this.prisma.matchingQueueRequest.updateMany) {
        await this.prisma.matchingQueueRequest.updateMany({
          where: { id: { in: toRequeue.map((q) => q.id) } },
          data: {
            status: 'QUEUED',
            assignedDoctorId: null,
            assignedFacilityId: null,
            assignedByUserId: null,
            assignedAt: null,
          },
        });
        if (this.prisma.notification?.createMany) {
          const notifications = toRequeue
            .filter((q): q is typeof q & { userId: string } => Boolean(q.userId))
            .map((q) => ({
              userId: q.userId,
              title: 'Yêu cầu ghép bác sĩ đang được xếp lại',
              content:
                'Cơ sở y tế được chỉ định vừa thay đổi phân hạng nên yêu cầu của bạn đã được đưa lại vào hàng chờ để điều phối bác sĩ phù hợp.',
              type: 'MATCHING_TIER_CHANGED',
              referenceId: q.id,
            }));
          if (notifications.length > 0) {
            await this.prisma.notification.createMany({ data: notifications });
          }
        }
      }
    }
  }

  /** Danh mục hạng và cấp chuyên môn kỹ thuật CSYT đang áp dụng (chuẩn Việt Nam). */
  async listActiveFacilityTierCatalog() {
    return this.prisma.facilityTierCatalog.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: {
        id: true,
        code: true,
        nameVi: true,
        hospitalGrade: true,
        technicalLevel: true,
        facilityCategory: true,
        ownershipType: true,
        pricingTier: true,
        sortOrder: true,
        description: true,
      },
    });
  }

  /** Gom catalog đang hoạt động về 4 dòng phụ thu theo hạng CSYT (giữ thứ tự sortOrder). */
  private groupFacilityTierOptions(
    rows: Array<{ nameVi: string; pricingTier: FacilityTier }>,
  ): PricingFacilityTierOption[] {
    const grouped = new Map<FacilityTier, string[]>();
    for (const row of rows) {
      const list = grouped.get(row.pricingTier) ?? [];
      list.push(row.nameVi);
      grouped.set(row.pricingTier, list);
    }
    return Array.from(grouped.entries()).map(([tier, items]) => ({
      tier,
      label: FACILITY_TIER_LABELS[tier],
      items,
    }));
  }

  /**
   * Toàn bộ danh mục chuẩn hóa đang hoạt động cho cả Admin, Bác sĩ, CSYT và Public Portal.
   */
  async getCatalogs(): Promise<NormalizedCatalogsResponse> {
    const activeOrdered = {
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' as const }, { code: 'asc' as const }],
    };

    const [
      facilityTiers,
      doctorClinicalTiers,
      doctorDegrees,
      doctorAcademicTitles,
      medicalSpecialties,
    ] = await Promise.all([
      this.prisma.facilityTierCatalog.findMany({
        ...activeOrdered,
        select: { id: true, code: true, nameVi: true, pricingTier: true, sortOrder: true },
      }),
      this.prisma.doctorClinicalTierCatalog.findMany({
        ...activeOrdered,
        select: {
          id: true,
          code: true,
          nameVi: true,
          shortName: true,
          sortOrder: true,
        },
      }),
      this.prisma.doctorDegreeCatalog.findMany({
        ...activeOrdered,
        select: {
          id: true,
          code: true,
          nameVi: true,
          shortName: true,
          priceGroup: true,
          sortOrder: true,
        },
      }),
      this.prisma.doctorAcademicTitleCatalog.findMany({
        ...activeOrdered,
        select: {
          id: true,
          code: true,
          nameVi: true,
          shortName: true,
          priceGroup: true,
          sortOrder: true,
        },
      }),
      this.prisma.medicalSpecialty.findMany({
        ...activeOrdered,
        select: {
          id: true,
          code: true,
          nameVi: true,
          shortName: true,
          category: true,
          sortOrder: true,
        },
      }),
    ]);

    return {
      facilityTiers: facilityTiers.map(toCatalogItemDto),
      doctorClinicalTiers: doctorClinicalTiers.map(toCatalogItemDto),
      doctorDegrees: doctorDegrees.map(toCatalogItemDto),
      doctorAcademicTitles: doctorAcademicTitles.map(toCatalogItemDto),
      medicalSpecialties: medicalSpecialties.map(toCatalogItemDto),
    };
  }

  /**
   * Danh mục dòng nhập phụ thu cho trang Admin pricing-policy:
   * nạp động từ bảng facility_pricing_tiers & doctor_pricing_groups kèm các item con.
   */
  async getPricingOptions(): Promise<PricingOptions> {
    const [activeFacilityTiers, activeDoctorGroups, catalogRows] =
      await Promise.all([
        this.loadActiveFacilityTiers(),
        this.loadActiveDoctorGroups(),
        this.prisma.facilityTierCatalog.findMany({
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
          select: { nameVi: true, pricingTier: true, sortOrder: true },
        }),
      ]);

    const groupedFacility = new Map<string, string[]>();
    for (const row of catalogRows) {
      const list = groupedFacility.get(row.pricingTier) ?? [];
      list.push(row.nameVi);
      groupedFacility.set(row.pricingTier, list);
    }

    const facilityTiers: PricingFacilityTierOption[] = activeFacilityTiers.map(
      (t) => ({
        tier: t.code,
        label: t.nameVi,
        isBase: t.isBase,
        sortOrder: t.sortOrder,
        items: groupedFacility.get(t.code) ?? [],
      }),
    );

    const hasCatalogTables =
      typeof this.prisma.doctorDegreeCatalog?.findMany === 'function' &&
      typeof this.prisma.doctorAcademicTitleCatalog?.findMany === 'function';

    const groupedDoctor = new Map<string, string[]>();
    if (hasCatalogTables) {
      const [degrees, titles] = await Promise.all([
        this.prisma.doctorDegreeCatalog.findMany({
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }],
          select: { nameVi: true, shortName: true, priceGroup: true },
        }),
        this.prisma.doctorAcademicTitleCatalog.findMany({
          where: { isActive: true },
          orderBy: [{ sortOrder: 'asc' }],
          select: { nameVi: true, shortName: true, priceGroup: true },
        }),
      ]);
      for (const item of [...degrees, ...titles]) {
        const label = item.shortName || item.nameVi;
        if (!label) continue;
        const list = groupedDoctor.get(item.priceGroup) ?? [];
        list.push(label);
        groupedDoctor.set(item.priceGroup, list);
      }
    }

    const doctorGroups: PricingDoctorGroupOption[] = activeDoctorGroups.map(
      (g) => ({
        group: g.code,
        label: g.nameVi,
        rankOrder: g.rankOrder,
        isBase: g.isBase,
        sortOrder: g.sortOrder,
        items: groupedDoctor.get(g.code) ?? [],
      }),
    );

    return { facilityTiers, doctorGroups };
  }
}
