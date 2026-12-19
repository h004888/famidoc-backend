import { HttpStatus, Injectable } from '@nestjs/common';
import {
  DoctorCredentialType,
  DoctorPriceGroup,
  FacilityTier,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../core/database/prisma.service';
import { PricingErrorCode } from '../../core/constants/error-codes.constant';
import { BaseApiException } from '../../core/exceptions/api.exception';
import type {
  AdminSetFacilityTierDto,
  DeclareFacilityTierDto,
  PublishPricingPolicyDto,
} from './pricing-policy.dto';
import {
  DOCTOR_GROUP_LABELS,
  DOCTOR_PRICE_GROUPS,
  FACILITY_TIER_LABELS,
  FACILITY_TIERS,
  type DoctorGroupSurcharges,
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
function toSnapshot(row: PolicyRow | null): PricingPolicySnapshot {
  const base = emptyPricingPolicy();
  if (!row) return base;
  const f = (row.facilityTierSurcharges ?? {}) as Partial<FacilityTierSurcharges>;
  const d = (row.doctorGroupSurcharges ?? {}) as Partial<DoctorGroupSurcharges>;
  for (const t of FACILITY_TIERS) if (f[t]) base.facilityTierSurcharges[t] = f[t];
  for (const g of DOCTOR_PRICE_GROUPS) if (d[g]) base.doctorGroupSurcharges[g] = d[g];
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

  async getActive(): Promise<PricingPolicySnapshot> {
    const row = await this.prisma.pricingPolicy.findFirst({
      orderBy: { version: 'desc' },
    });
    return toSnapshot(row);
  }

  /** Bản công khai cho gia đình: kèm nhãn để hiển thị lựa chọn. */
  async getPublic() {
    const policy = await this.getActive();
    return {
      version: policy.version,
      facilityTiers: FACILITY_TIERS.map((tier) => ({
        tier,
        label: FACILITY_TIER_LABELS[tier],
        ...policy.facilityTierSurcharges[tier],
      })),
      doctorGroups: DOCTOR_PRICE_GROUPS.map((group) => ({
        group,
        label: DOCTOR_GROUP_LABELS[group],
        ...policy.doctorGroupSurcharges[group],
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
    const facilityTierSurcharges = Object.fromEntries(
      FACILITY_TIERS.map((t) => [
        t,
        {
          homeVisitVnd: dto.facilityTierSurcharges[t].homeVisitVnd,
          videoVnd: dto.facilityTierSurcharges[t].videoVnd,
        },
      ]),
    );
    const doctorGroupSurcharges = Object.fromEntries(
      DOCTOR_PRICE_GROUPS.map((g) => [
        g,
        {
          homeVisitVnd: dto.doctorGroupSurcharges[g].homeVisitVnd,
          videoVnd: dto.doctorGroupSurcharges[g].videoVnd,
        },
      ]),
    );
    // Version tăng dần; trùng version (2 Admin lưu cùng lúc) sẽ bị unique index chặn.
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
    return toSnapshot(row);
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
    return {
      doctorId: doctor.id,
      facilityId: doctor.facilityId,
      facilityTier: effectiveFacilityTier(doctor.facility),
      doctorGroup: effectiveDoctorGroup({
        doctorDegree: doctor.doctorDegree,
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
  ): void {
    const conditions: Array<{ code: string; condition: string; message: string }> = [];
    if (requested.facilityTier && profile.facilityTier !== requested.facilityTier) {
      conditions.push({
        code: 'TIER_FACILITY',
        condition: `Hạng CSYT = ${FACILITY_TIER_LABELS[requested.facilityTier]}`,
        message: `Bác sĩ thuộc ${FACILITY_TIER_LABELS[profile.facilityTier]}, khác hạng CSYT gia đình đã chọn.`,
      });
    }
    if (
      requested.doctorGroup &&
      groupRank(profile.doctorGroup) < groupRank(requested.doctorGroup)
    ) {
      conditions.push({
        code: 'TIER_DOCTOR',
        condition: `Trình độ ≥ ${DOCTOR_GROUP_LABELS[requested.doctorGroup]}`,
        message: `Bác sĩ ở mức ${DOCTOR_GROUP_LABELS[profile.doctorGroup]}, thấp hơn trình độ gia đình đã chọn.`,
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
        facility.facilityTier !== FacilityTier.STANDARD_CLINIC &&
        !facility.facilityTierVerifiedAt,
    };
  }

  getFacilityTierForUser(userId: string) {
    return this.facilityTierView({ userId });
  }

  getFacilityTierById(facilityId: string) {
    return this.facilityTierView({ id: facilityId });
  }

  /** CSYT khai/đổi hạng: xóa xác nhận cũ, chờ Admin xác nhận lại. */
  async declareFacilityTier(userId: string, dto: DeclareFacilityTierDto) {
    const current = await this.facilityTierView({ userId });
    if (current.declaredTier === dto.facilityTier) return current;
    await this.prisma.healthcareFacility.update({
      where: { id: current.facilityId },
      data: {
        facilityTier: dto.facilityTier,
        facilityTierVerifiedAt: null,
        facilityTierVerifiedBy: null,
      },
    });
    return this.facilityTierView({ userId });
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
    return this.facilityTierView({ id: facilityId });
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
        select: { id: true, code: true, nameVi: true, sortOrder: true },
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
   * 4 hạng CSYT gộp từ bảng facility_tiers + các nhóm trình độ từ bảng danh mục học vị/học hàm.
   */
  async getPricingOptions(): Promise<PricingOptions> {
    const rows = await this.prisma.facilityTierCatalog.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: { nameVi: true, pricingTier: true, sortOrder: true },
    });

    let doctorGroups: PricingDoctorGroupOption[];
    const hasCatalogTables =
      typeof this.prisma.doctorDegreeCatalog?.findMany === 'function' &&
      typeof this.prisma.doctorAcademicTitleCatalog?.findMany === 'function';

    if (hasCatalogTables) {
      const [degrees, titles] = await Promise.all([
        this.prisma.doctorDegreeCatalog.findMany({
          where: { isActive: true },
          select: { priceGroup: true },
        }),
        this.prisma.doctorAcademicTitleCatalog.findMany({
          where: { isActive: true },
          select: { priceGroup: true },
        }),
      ]);
      const presentGroups = new Set<DoctorPriceGroup>([
        ...degrees.map((d) => d.priceGroup),
        ...titles.map((t) => t.priceGroup),
      ]);
      doctorGroups = DOCTOR_PRICE_GROUPS.filter((g) => presentGroups.has(g)).map(
        (group) => ({ group, label: DOCTOR_GROUP_LABELS[group] }),
      );
    } else {
      const enumRows = await this.prisma.$queryRaw<Array<{ enumlabel: string }>>`
        SELECT enumlabel FROM pg_enum
        WHERE enumtypid = '"DoctorPriceGroup"'::regtype
        ORDER BY enumsortorder
      `;
      doctorGroups = enumRows
        .map((row) => row.enumlabel)
        .filter((label): label is DoctorPriceGroup => label in DOCTOR_GROUP_LABELS)
        .map((group) => ({ group, label: DOCTOR_GROUP_LABELS[group] }));
    }

    return { facilityTiers: this.groupFacilityTierOptions(rows), doctorGroups };
  }

  /** CSYT khai hạng cao hơn phòng khám thường đang chờ Admin xác nhận. */
  async listPendingFacilityTiers() {
    const rows = await this.prisma.healthcareFacility.findMany({
      where: {
        facilityTier: { not: FacilityTier.STANDARD_CLINIC },
        facilityTierVerifiedAt: null,
      },
      select: { id: true },
      take: 100,
    });
    return Promise.all(rows.map((r) => this.facilityTierView({ id: r.id })));
  }
}
