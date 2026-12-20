import {
  DOCTOR_PRICE_GROUPS,
  type DoctorPriceGroup,
  effectiveDoctorGroup,
  effectiveFacilityTier,
  FACILITY_TIERS,
  type FacilityTier,
  groupRank,
} from '../../pricing-policy/pricing-tiers';
import {
  buildDoctorTierWhere,
  buildSpecialtyWhere,
} from '../../pricing-policy/doctor-tier-where';
import { PricingPolicyService } from '../../pricing-policy/pricing-policy.service';
import {
  normalizeCityLabel,
  VietnamAddressService,
} from '../../../core/services/vietnam-address.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import {
  DoctorClinicalTier,
  DoctorCredentialType,
  DoctorDegree,
  Prisma,
} from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { PrismaService } from '../../../core/database/prisma.service';
import { CoreMailerService } from '../../../core/mailer/core-mailer.service';
import { resolveAppPublicUrl } from '../../../core/mailer/templates/famidoc-email-layout';
import { buildMatchingQueueAssignedEmail } from '../../../core/mailer/templates/matching-email.templates';
import {
  buildActiveAndHeldWhere,
  computeQuotaMetrics,
  countActiveAndHeldLoadMap,
  countActiveAndHeldMap,
} from '../../contracts/pricing/doctor-quota.helper';
import type {
  AssignQueueDoctorDto,
  CancelMatchingQueueDto,
  ListMatchingQueueQueryDto,
  MatchDoctorsIntakeDto,
} from '../dtos/matching.dto';
import type { MatchingTieBreakerMode } from '../dtos/matching-config.dto';
import { sanitizeMatchingText } from '../utils/pii-sanitizer.util';
import { JevClientService } from './jev-client.service';
import {
  DEFAULT_ALLOW_FAMILY_PROFILE_PREFILL,
  DEFAULT_FALLBACK_AREA_WEIGHT,
  DEFAULT_FIT_WEIGHT,
  DEFAULT_INCLUDE_NEARBY_AREAS,
  DEFAULT_MAX_ALTERNATIVES,
  DEFAULT_MAX_CANDIDATES,
  DEFAULT_MIN_CANDIDATES_BEFORE_RELAX,
  DEFAULT_SESSION_TTL_HOURS,
  DEFAULT_TIE_BREAKER_MODE,
  DEFAULT_VACANCY_WEIGHT,
  MatchingConfigService,
} from './matching-config.service';
import { resolveAvatarUrl } from '../../../shared/utils/avatar-url.util';

const DEFAULT_MAX_JEV_CANDIDATES = DEFAULT_MAX_CANDIDATES;

export interface MatchedDoctorSummary {
  id: string;
  doctorName: string;
  specialty: string;
  academicTitle: string | null;
  experienceYears: number;
  clinicalTier: DoctorClinicalTier;
  ratingAvg: number;
  totalReviews: number;
  remainingSlots: number;
  maxPanelCapacity: number;
  avatarUrl: string | null;
}

export interface MatchedFacilitySummary {
  id: string;
  facilityName: string;
  address: string;
  hotline: string;
}

export interface MatchingComparisonRow {
  criterion: string;
  familyNeed: string;
  doctorMatch: string;
  isMatched: boolean;
}

export interface MatchedDoctorAlternative {
  rank: number;
  scores: {
    jevFitScore: number;
    vacancyScore: number;
    compositeScore: number;
  };
  rationale: string;
  shortReason: string;
  doctor: MatchedDoctorSummary;
  facility: MatchedFacilitySummary;
}

export interface MatchedDoctorPreview {
  outcome: 'MATCHED';
  matchingSessionId: string;
  expiresAt: Date;
  jevModelVersion: string;
  rankingSource: 'AI' | 'FALLBACK';
  relaxedAcademicTitle: boolean;
  requestedAcademicTitle: string | null;
  scores: {
    jevFitScore: number;
    vacancyScore: number;
    compositeScore: number;
  };
  rationale: string;
  comparisonRows: MatchingComparisonRow[];
  package: {
    id: string;
    packageCode: string;
    packageName: string;
    durationMonths: number;
    basePrice: number;
    includedMembers: number;
    maxMembers: number;
    additionalMemberMonthlyPrice: number;
    periodicVisitsQuota: number;
    telehealthQuota: number;
  };
  memberCount: number;
  doctor: MatchedDoctorSummary;
  facility: MatchedFacilitySummary;
  alternatives: MatchedDoctorAlternative[];
}

export interface PlatformFullMatchingResult {
  outcome: 'PLATFORM_FULL';
  packageId: string;
  memberCount: number;
  hotline: string;
  message: string;
}

const MATCHING_AGE_GROUPS = [
  { id: 'children', label: 'Trẻ nhỏ (<12 tuổi)' },
  { id: 'adults', label: 'Người lớn (12–59 tuổi)' },
  { id: 'elderly', label: 'Người cao tuổi (≥60 tuổi)' },
  { id: 'maternity', label: 'Mẹ bầu & sau sinh' },
] as const;

const MATCHING_CARE_CATEGORIES = [
  {
    id: 'routine_family',
    label: 'Khám định kỳ cả nhà',
    specialtyKeywords: ['gia đình', 'đa khoa', 'nội tổng quát'],
  },
  {
    id: 'cardiology',
    label: 'Tim mạch · Huyết áp',
    specialtyKeywords: ['tim mạch', 'nội', 'lão khoa'],
  },
  {
    id: 'endocrinology',
    label: 'Tiểu đường · Nội tiết',
    specialtyKeywords: ['nội tiết', 'nội', 'gia đình'],
  },
  {
    id: 'pediatrics',
    label: 'Nhi · Dinh dưỡng',
    specialtyKeywords: ['nhi', 'dinh dưỡng'],
  },
  {
    id: 'respiratory_ent',
    label: 'Hô hấp · Tai mũi họng',
    specialtyKeywords: ['hô hấp', 'tai mũi họng', 'nội'],
  },
  {
    id: 'musculoskeletal_rehab',
    label: 'Xương khớp · Phục hồi',
    specialtyKeywords: ['cơ xương khớp', 'phục hồi chức năng', 'chấn thương'],
  },
] as const;

const MATCHING_ACADEMIC_TITLES = [
  {
    value: 'BS',
    label: 'Bác sĩ (BS)',
    desc: 'Bác sĩ đa khoa có chứng chỉ hành nghề',
  },
  {
    value: 'BSNT',
    label: 'Bác sĩ Nội trú (BSNT)',
    desc: 'Đào tạo nội trú chuyên sâu tại bệnh viện lớn',
  },
  {
    value: 'ThS.BS',
    label: 'Thạc sĩ Bác sĩ (ThS.BS)',
    desc: 'Trình độ Thạc sĩ Y học',
  },
  {
    value: 'BS.CKI',
    label: 'Bác sĩ Chuyên khoa I (BS.CKI)',
    desc: 'Chuyên khoa cấp I thực hành lâm sàng',
  },
  {
    value: 'BS.CKII',
    label: 'Bác sĩ Chuyên khoa II (BS.CKII)',
    desc: 'Chuyên khoa cấp II chuyên sâu',
  },
  {
    value: 'TS.BS',
    label: 'Tiến sĩ Bác sĩ (TS.BS)',
    desc: 'Học vị Tiến sĩ Y học',
  },
  {
    value: 'PGS.TS.BS',
    label: 'Phó Giáo sư · Tiến sĩ (PGS.TS.BS)',
    desc: 'Học hàm Phó Giáo sư',
  },
  {
    value: 'GS.TS.BS',
    label: 'Giáo sư · Tiến sĩ (GS.TS.BS)',
    desc: 'Học hàm Giáo sư',
  },
] as const;

function normalizeWardLabel(raw: string): string {
  return raw
    .trim()
    .replace(/^(phường|xã|thị trấn|quận|huyện|thành phố|thị xã)\s+/i, '')
    .trim()
    .toLowerCase();
}

function formatFacilityDisplayAddress(facility: {
  address?: string | null;
  wardName?: string | null;
  provinceName?: string | null;
}): string {
  const base = (facility.address ?? '').trim();
  const parts: string[] = base ? [base] : [];
  const baseLower = base.toLowerCase();
  const ward = (facility.wardName ?? '').trim();
  if (ward && !baseLower.includes(ward.toLowerCase())) {
    parts.push(ward);
  }
  const province = (facility.provinceName ?? '').trim();
  if (
    province &&
    !baseLower.includes(province.toLowerCase()) &&
    !baseLower.includes(normalizeCityLabel(province).toLowerCase())
  ) {
    parts.push(province);
  }
  return parts.join(', ');
}

function computeAreaMatchScore(
  facilityAddress: string,
  districtArea: string | null,
): number {
  if (!districtArea) return 0;
  const addrLower = facilityAddress.toLowerCase();
  const rawLower = districtArea.trim().toLowerCase();
  if (addrLower.includes(rawLower)) {
    return 2;
  }

  const parts = districtArea
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length >= 2) {
    const wardNorm = normalizeWardLabel(parts[0]!);
    const cityNorm = normalizeCityLabel(parts[parts.length - 1]!).toLowerCase();
    const addrParts = facilityAddress
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    const addrCityNorm =
      addrParts.length >= 2
        ? normalizeCityLabel(addrParts[addrParts.length - 1]!).toLowerCase()
        : '';
    const hasCity =
      Boolean(cityNorm) &&
      (addrLower.includes(cityNorm) || addrCityNorm === cityNorm);
    const hasWard = Boolean(wardNorm) && addrLower.includes(wardNorm);
    if (hasCity && hasWard) return 2;
    if (hasCity) return 1;
    if (hasWard) return 1;
    return 0;
  }

  const singleCity = normalizeCityLabel(districtArea).toLowerCase();
  if (singleCity && addrLower.includes(singleCity)) return 1;
  const singleWard = normalizeWardLabel(districtArea);
  if (singleWard && addrLower.includes(singleWard)) return 1;
  return 0;
}

function computeSpecialtyKeywordMatch(
  doc: {
    specialty: string;
    bio: string | null;
    treatedCases: Array<{ summary: string }>;
    doctorSpecialties?: Array<{ specialty?: { nameVi?: string } | null }>;
  },
  careCategories: string[],
): number {
  if (careCategories.length === 0) return 0;
  const keywords = new Set<string>();
  for (const cat of careCategories) {
    const lowerCat = cat.toLowerCase();
    for (const token of lowerCat.split(/[·,/]+/)) {
      const cleaned = token.trim();
      if (cleaned.length >= 2) keywords.add(cleaned);
    }
    const matchedDef = MATCHING_CARE_CATEGORIES.find(
      (def) => def.label.toLowerCase() === lowerCat,
    );
    if (matchedDef) {
      for (const kw of matchedDef.specialtyKeywords) {
        keywords.add(kw.toLowerCase());
      }
    }
  }
  const specialtyNames = Array.isArray(doc.doctorSpecialties)
    ? doc.doctorSpecialties
        .map((ds) => ds?.specialty?.nameVi ?? '')
        .filter(Boolean)
    : [];
  const haystack = [
    doc.specialty,
    ...specialtyNames,
    doc.bio ?? '',
    ...doc.treatedCases.map((tc) => tc.summary),
  ]
    .join(' ')
    .toLowerCase();

  let score = 0;
  for (const kw of keywords) {
    if (haystack.includes(kw)) score += 1;
  }
  return score;
}

const AGE_GROUP_SPECIALTY_KEYWORDS: Array<{
  pattern: RegExp;
  keywords: string[];
}> = [
  { pattern: /trẻ nhỏ|trẻ em/i, keywords: ['nhi', 'dinh dưỡng', 'gia đình'] },
  { pattern: /người lớn/i, keywords: ['nội', 'đa khoa', 'gia đình'] },
  {
    pattern: /người cao tuổi|cao tuổi/i,
    keywords: ['lão khoa', 'tim mạch', 'nội', 'gia đình'],
  },
  { pattern: /mẹ bầu|sau sinh/i, keywords: ['sản', 'phụ khoa', 'dinh dưỡng'] },
];

const DESCRIPTION_SPECIALTY_RULES: Array<{
  pattern: RegExp;
  keywords: string[];
}> = [
  { pattern: /\b(bé|trẻ|sơ sinh|ho|sốt|biếng ăn)\b/i, keywords: ['nhi', 'hô hấp'] },
  { pattern: /huyết áp|tim|mạch|đau ngực/i, keywords: ['tim mạch', 'nội'] },
  { pattern: /tiểu đường|đái tháo đường|đường huyết/i, keywords: ['nội tiết', 'nội'] },
  { pattern: /ho|sốt|phổi|hen|xoang|họng|hô hấp/i, keywords: ['hô hấp', 'tai mũi họng', 'nhi'] },
  { pattern: /xương|khớp|gout|thoái hóa|cột sống/i, keywords: ['cơ xương khớp', 'phục hồi'] },
  { pattern: /da|mẩn|dị ứng|chàm/i, keywords: ['da liễu'] },
];

function computeAgeGroupAndDescriptionMatch(
  doc: {
    specialty: string;
    bio: string | null;
    treatedCases: Array<{ summary: string }>;
    doctorSpecialties?: Array<{ specialty?: { nameVi?: string } | null }>;
  },
  ageGroups: string[],
  careDescription: string,
): number {
  const keywords = new Set<string>();
  for (const ag of ageGroups) {
    for (const rule of AGE_GROUP_SPECIALTY_KEYWORDS) {
      if (rule.pattern.test(ag)) {
        for (const kw of rule.keywords) keywords.add(kw);
      }
    }
  }
  if (careDescription) {
    for (const rule of DESCRIPTION_SPECIALTY_RULES) {
      if (rule.pattern.test(careDescription)) {
        for (const kw of rule.keywords) keywords.add(kw);
      }
    }
  }
  if (keywords.size === 0) return 0;

  const specialtyNames = Array.isArray(doc.doctorSpecialties)
    ? doc.doctorSpecialties
        .map((ds) => ds?.specialty?.nameVi ?? '')
        .filter(Boolean)
    : [];
  const haystack = [
    doc.specialty,
    ...specialtyNames,
    doc.bio ?? '',
    ...doc.treatedCases.map((tc) => tc.summary),
  ]
    .join(' ')
    .toLowerCase();

  let score = 0;
  for (const kw of keywords) {
    if (haystack.includes(kw)) score += 1;
  }
  return score;
}

function formatAreaMatchLabel(areaMatch: number): string {
  if (areaMatch >= 2) return 'Cùng quận/phường';
  if (areaMatch === 1) return 'Quận lân cận / Cùng thành phố';
  return 'Khác khu vực';
}

function computeFallbackFitScore(params: {
  areaMatch: number;
  includeNearbyAreas: boolean;
  specialtyKeywordMatch: number;
  ageAndDescMatch: number;
  fallbackAreaWeight?: number;
}): number {
  const areaFactor =
    params.areaMatch >= 2
      ? 1
      : params.areaMatch === 1
        ? params.includeNearbyAreas
          ? 0.75
          : 0.4
        : 0;
  const keywordFactor = Math.min(1, params.specialtyKeywordMatch / 3);
  const ageDescFactor = Math.min(1, params.ageAndDescMatch / 2);
  const clinicalFactor =
    params.specialtyKeywordMatch > 0 && params.ageAndDescMatch > 0
      ? 0.6 * keywordFactor + 0.4 * ageDescFactor
      : Math.max(keywordFactor, ageDescFactor);
  const areaWeight = params.fallbackAreaWeight ?? DEFAULT_FALLBACK_AREA_WEIGHT;
  const clinicalWeight = 1 - areaWeight;
  return Number((areaWeight * areaFactor + clinicalWeight * clinicalFactor).toFixed(4));
}

function buildFallbackRationale(params: {
  specialty: string;
  experienceYears: number;
  facilityName: string;
  facilityAddress: string;
  areaMatch: number;
  specialtyKeywordMatch: number;
  remainingSlots: number;
  maxCapacity: number;
}): string {
  const parts: string[] = [];
  if (params.areaMatch >= 2) {
    parts.push(`Đúng khu vực bạn chọn (${params.facilityAddress})`);
  } else if (params.areaMatch === 1) {
    parts.push(`Cùng tỉnh/thành phố (${params.facilityAddress})`);
  }
  if (params.specialtyKeywordMatch > 0) {
    parts.push(`Sát nhu cầu với chuyên khoa ${params.specialty}`);
  } else {
    parts.push(
      `Chuyên khoa ${params.specialty} (${params.experienceYears} năm kinh nghiệm)`,
    );
  }
  parts.push(
    `Còn ${params.remainingSlots}/${params.maxCapacity} chỗ trống tại ${params.facilityName}`,
  );
  return parts.join(' · ');
}

function parseAddressArea(
  address: string,
): { city: string; district: string } | null {
  const parts = address
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;
  const city = normalizeCityLabel(parts[parts.length - 1]!);
  const district = parts[parts.length - 2]!;
  if (!city || !district) return null;
  return { city, district };
}

export function deriveAgeGroupFromDob(
  dob: Date | string | null | undefined,
): string | null {
  if (!dob) return null;
  const birth = dob instanceof Date ? dob : new Date(dob);
  if (Number.isNaN(birth.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - birth.getFullYear();
  const monthDiff = now.getMonth() - birth.getMonth();
  if (
    monthDiff < 0 ||
    (monthDiff === 0 && now.getDate() < birth.getDate())
  ) {
    age -= 1;
  }
  if (age < 0) return null;
  if (age < 12) return 'Trẻ nhỏ (<12 tuổi)';
  if (age >= 60) return 'Người cao tuổi (≥60 tuổi)';
  return 'Người lớn (12–59 tuổi)';
}

const CHRONIC_CATEGORY_RULES: Array<{
  pattern: RegExp;
  categoryLabel: string;
}> = [
  {
    pattern: /huyết áp|tim mạch|mạch vành|rối loạn nhịp|suy tim/i,
    categoryLabel: 'Tim mạch · Huyết áp',
  },
  {
    pattern: /tiểu đường|đái tháo đường|nội tiết|tuyến giáp|mỡ máu|lipid/i,
    categoryLabel: 'Tiểu đường · Nội tiết',
  },
  {
    pattern: /nhi|dinh dưỡng|suy dinh dưỡng|biếng ăn/i,
    categoryLabel: 'Nhi · Dinh dưỡng',
  },
  {
    pattern: /hô hấp|hen|phổi|copd|viêm xoang|tai mũi họng|viêm họng/i,
    categoryLabel: 'Hô hấp · Tai mũi họng',
  },
  {
    pattern: /xương|khớp|gout|thoái hóa|loãng xương|phục hồi|cột sống/i,
    categoryLabel: 'Xương khớp · Phục hồi',
  },
];

export function mapChronicConditionsToCareCategories(
  conditions: string[],
): string[] {
  const matched = new Set<string>();
  for (const cond of conditions) {
    for (const rule of CHRONIC_CATEGORY_RULES) {
      if (rule.pattern.test(cond)) {
        matched.add(rule.categoryLabel);
      }
    }
  }
  return Array.from(matched);
}

export interface FamilyMatchingContextDto {
  hasFamilyProfile: boolean;
  memberCount: number;
  ageGroups: string[];
  suggestedCareCategories: string[];
  chronicConditionLabels: string[];
  districtArea: string | null;
}

function computeTierAvailability(
  openDoctors: Array<{
    doctorDegree?: DoctorDegree | null;
    credentials?: Array<{ id: string }>;
    facility?: {
      facilityTier?: FacilityTier | null;
      facilityTierVerifiedAt?: Date | string | null;
      facilityTierCatalog?: { pricingTier?: FacilityTier | null } | null;
    } | null;
  }>,
): {
  facilityTiers: Record<FacilityTier, number>;
  doctorGroups: Record<DoctorPriceGroup, number>;
} {
  const facilityTiers = Object.fromEntries(
    FACILITY_TIERS.map((tier) => [tier, 0]),
  ) as Record<FacilityTier, number>;
  const doctorGroups = Object.fromEntries(
    DOCTOR_PRICE_GROUPS.map((group) => [group, 0]),
  ) as Record<DoctorPriceGroup, number>;

  for (const doc of openDoctors) {
    const resolvedFacilityTier =
      doc.facility?.facilityTierVerifiedAt &&
      doc.facility?.facilityTierCatalog?.pricingTier
        ? doc.facility.facilityTierCatalog.pricingTier
        : effectiveFacilityTier(doc.facility);
    facilityTiers[resolvedFacilityTier] += 1;

    const docGroup = effectiveDoctorGroup({
      doctorDegree: doc.doctorDegree,
      degreeVerified:
        Array.isArray(doc.credentials) && doc.credentials.length > 0,
    });
    const docRank = groupRank(docGroup);
    for (const group of DOCTOR_PRICE_GROUPS) {
      if (docRank >= groupRank(group)) {
        doctorGroups[group] += 1;
      }
    }
  }

  return { facilityTiers, doctorGroups };
}

@Injectable()
export class DoctorMatchingService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: NodeJS.Timeout;
  private readonly logger = new Logger(DoctorMatchingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jevClient: JevClientService,
    @Optional() private readonly mailer?: CoreMailerService,
    @Optional() private readonly matchingConfig?: MatchingConfigService,
    @Optional() private readonly pricingPolicy?: PricingPolicyService,
    @Optional() private readonly vietnamAddressService?: VietnamAddressService,
  ) {}

  onApplicationBootstrap() {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.MATCHING_SLA_CLEANUP_ENABLED === 'false'
    ) {
      return;
    }
    const run = () => {
      void this.expireSlaQueueRequests().catch((err) =>
        this.logger.error(
          `Xử lý hết hạn SLA hàng chờ thất bại: ${(err as Error)?.message ?? err}`,
        ),
      );
    };
    this.timer = setInterval(run, 15 * 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private resolveNumberEnv(key: string, fallback: number): number {
    const num = Number(process.env[key]);
    return Number.isFinite(num) && num >= 0 ? num : fallback;
  }

  async getMatchingOptions() {
    const v2Areas = this.vietnamAddressService
      ? await this.vietnamAddressService.getAreas()
      : null;

    const activeDoctors = await this.prisma.doctor.findMany({
      where: {
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        facility: { verificationStatus: 'ACTIVE' },
      },
      select: {
        id: true,
        activePanelCount: true,
        maxPanelCapacity: true,
        doctorDegree: true,
        credentials: {
          where: {
            credentialType: DoctorCredentialType.DEGREE,
            platformApproved: true,
          },
          select: { id: true },
          take: 1,
        },
        facility: {
          select: {
            address: true,
            facilityTier: true,
            facilityTierVerifiedAt: true,
            facilityTierCatalog: {
              select: { pricingTier: true },
            },
          },
        },
      },
    });

    const activeHeldMap = await countActiveAndHeldMap(
      this.prisma,
      activeDoctors.map((d) => d.id),
    );

    const openDoctors = activeDoctors.filter((doc) => {
      const heldCount = activeHeldMap.get(doc.id) ?? doc.activePanelCount ?? 0;
      return !computeQuotaMetrics(doc.maxPanelCapacity, heldCount).isQuotaFull;
    });

    const tierAvailability = computeTierAvailability(openDoctors);
    const effectiveConfig = this.matchingConfig
      ? await this.matchingConfig.getEffectiveConfig()
      : null;
    const matchingPolicy = {
      defaultIncludeNearbyAreas:
        effectiveConfig?.defaultIncludeNearbyAreas ??
        DEFAULT_INCLUDE_NEARBY_AREAS,
      allowFamilyProfilePrefill:
        effectiveConfig?.allowFamilyProfilePrefill ??
        DEFAULT_ALLOW_FAMILY_PROFILE_PREFILL,
    };

    if (v2Areas && v2Areas.length > 0) {
      return {
        areas: v2Areas,
        ageGroups: MATCHING_AGE_GROUPS,
        careCategories: MATCHING_CARE_CATEGORIES,
        academicTitles: MATCHING_ACADEMIC_TITLES,
        tierAvailability,
        matchingPolicy,
      };
    }

    const cityDistrictMap = new Map<string, Set<string>>();
    for (const doc of openDoctors) {
      const parsed = parseAddressArea(doc.facility.address);
      if (!parsed) continue;

      if (!cityDistrictMap.has(parsed.city)) {
        cityDistrictMap.set(parsed.city, new Set());
      }
      cityDistrictMap.get(parsed.city)!.add(parsed.district);
    }

    const areas = Array.from(cityDistrictMap.entries())
      .map(([city, districts]) => ({
        city,
        districts: Array.from(districts).sort((a, b) =>
          a.localeCompare(b, 'vi'),
        ),
      }))
      .sort((a, b) => a.city.localeCompare(b.city, 'vi'));

    return {
      areas,
      ageGroups: MATCHING_AGE_GROUPS,
      careCategories: MATCHING_CARE_CATEGORIES,
      academicTitles: MATCHING_ACADEMIC_TITLES,
      tierAvailability,
      matchingPolicy,
    };
  }

  async getFamilyMatchingContext(
    actor?: AuthenticatedUser,
  ): Promise<FamilyMatchingContextDto> {
    const empty: FamilyMatchingContextDto = {
      hasFamilyProfile: false,
      memberCount: 1,
      ageGroups: [],
      suggestedCareCategories: [],
      chronicConditionLabels: [],
      districtArea: null,
    };

    if (!actor?.familyUnitId) {
      return empty;
    }

    const familyUnit = await this.prisma.familyUnit.findUnique({
      where: { id: actor.familyUnitId },
      select: {
        id: true,
        homeAddress: true,
        patients: {
          where: { status: 'ACTIVE' },
          select: {
            dateOfBirth: true,
            chronicDiseases: true,
            chronicConditions: {
              where: { clinicalStatus: 'ACTIVE' },
              select: { conditionName: true },
            },
          },
        },
      },
    });

    if (!familyUnit || familyUnit.patients.length === 0) {
      return empty;
    }

    const ageGroupSet = new Set<string>();
    const conditionSet = new Set<string>();

    for (const patient of familyUnit.patients) {
      const ag = deriveAgeGroupFromDob(patient.dateOfBirth);
      if (ag) ageGroupSet.add(ag);

      for (const cond of patient.chronicConditions ?? []) {
        const cleaned = sanitizeMatchingText(cond.conditionName);
        if (cleaned) conditionSet.add(cleaned);
      }

      if (patient.chronicDiseases) {
        for (const rawPart of patient.chronicDiseases.split(/[,;]+/)) {
          const cleaned = sanitizeMatchingText(rawPart);
          if (cleaned) conditionSet.add(cleaned);
        }
      }
    }

    const chronicConditionLabels = Array.from(conditionSet);
    const suggestedCareCategories = mapChronicConditionsToCareCategories(
      chronicConditionLabels,
    );
    const parsedArea = familyUnit.homeAddress
      ? parseAddressArea(familyUnit.homeAddress)
      : null;

    return {
      hasFamilyProfile: true,
      memberCount: familyUnit.patients.length,
      ageGroups: Array.from(ageGroupSet),
      suggestedCareCategories,
      chronicConditionLabels,
      districtArea: parsedArea
        ? `${parsedArea.district}, ${parsedArea.city}`
        : null,
    };
  }

  private async validateMatchingIntake(dto: MatchDoctorsIntakeDto) {
    const pkg = await this.prisma.servicePackage.findUnique({
      where: { id: dto.packageId },
    });
    if (!pkg || pkg.status !== 'ACTIVE' || pkg.deletedAt !== null) {
      throw new NotFoundException(
        'Gói chăm sóc sức khỏe không tồn tại hoặc đã ngừng áp dụng',
      );
    }

    if (
      dto.memberCount < pkg.includedMembers ||
      dto.memberCount > pkg.maxMembers
    ) {
      throw new BadRequestException(
        `Số lượng thành viên phải nằm trong khoảng từ ${pkg.includedMembers} đến ${pkg.maxMembers} người cho gói ${pkg.packageName}`,
      );
    }

    const ageGroups = (dto.ageGroups ?? [])
      .map((s) => s.trim())
      .filter(Boolean);
    const careCategories = (dto.careCategories ?? [])
      .map((s) => s.trim())
      .filter(Boolean);
    const districtArea = sanitizeMatchingText(dto.districtArea) || null;
    const sanitizedDescription = sanitizeMatchingText(dto.careDescription);

    if (
      ageGroups.length === 0 &&
      careCategories.length === 0 &&
      !districtArea &&
      !sanitizedDescription
    ) {
      throw new BadRequestException(
        'Vui lòng chọn ít nhất một nhóm nhu cầu hoặc mô tả tình trạng sức khỏe gia đình',
      );
    }

    return {
      pkg,
      ageGroups,
      careCategories,
      districtArea,
      sanitizedDescription,
    };
  }

  private async loadOpenMatchingCandidates(
    dto: MatchDoctorsIntakeDto,
    requestedAcademicTitle: string | null,
    districtArea: string | null,
    careCategories: string[],
    options?: {
      minCandidatesBeforeRelax?: number;
      tieBreakerMode?: MatchingTieBreakerMode;
      includeNearbyAreas?: boolean;
    },
  ) {
    const doctorInclude = {
      facility: {
        select: {
          id: true,
          facilityName: true,
          address: true,
          wardName: true,
          provinceName: true,
          hotline: true,
        },
      },
      user: { select: { avatarUrl: true } },
      doctorSpecialties: { include: { specialty: true } },
      treatedCases: {
        where: { status: 'APPROVED' as const },
        take: 3,
        orderBy: { createdAt: 'desc' as const },
        select: { summary: true },
      },
    };

    // Hạng CSYT/trình độ gia đình chọn đã tính vào giá → điều kiện BẮT BUỘC, không nới lỏng.
    let rankMap: Record<string, number> | undefined;
    let eligibleDoctorGroups: string[] | undefined;
    if (
      dto.requestedDoctorGroup &&
      typeof this.pricingPolicy?.getDoctorGroupRankMap === 'function'
    ) {
      rankMap = await this.pricingPolicy.getDoctorGroupRankMap();
      const minRank = groupRank(dto.requestedDoctorGroup, rankMap);
      eligibleDoctorGroups = Object.entries(rankMap)
        .filter(([, r]) => r >= minRank)
        .map(([code]) => code);
    }
    const pricingTierWhere = buildDoctorTierWhere(
      dto.requestedFacilityTier,
      dto.requestedDoctorGroup,
      { includeCatalog: true, eligibleDoctorGroups, rankMap },
    );
    const specialtyWhere = buildSpecialtyWhere(dto.requestedSpecialtyId);
    const tier1Rows = await this.prisma.doctor.findMany({
      where: {
        AND: pricingTierWhere,
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        facility: { verificationStatus: 'ACTIVE' },
        ...(dto.requestedTier ? { clinicalTier: dto.requestedTier } : {}),
        ...(specialtyWhere ?? {}),
        ...(requestedAcademicTitle
          ? {
              academicTitle: {
                contains: requestedAcademicTitle,
                mode: 'insensitive',
              },
            }
          : {}),
      },
      include: doctorInclude,
    });

    const hasQualificationFilter = Boolean(
      requestedAcademicTitle || dto.requestedTier,
    );
    const tier1Ids = new Set(tier1Rows.map((d) => d.id));
    let relaxedAcademicTitle = false;
    let combinedRows = tier1Rows.map((doc) => ({ doc, tierRank: 1 as 1 | 2 }));

    const minCandidatesBeforeRelax =
      options?.minCandidatesBeforeRelax ?? DEFAULT_MIN_CANDIDATES_BEFORE_RELAX;
    const tieBreakerMode = options?.tieBreakerMode ?? DEFAULT_TIE_BREAKER_MODE;

    if (hasQualificationFilter && tier1Rows.length < minCandidatesBeforeRelax) {
      const tier2Rows = await this.prisma.doctor.findMany({
        where: {
          AND: pricingTierWhere,
          onboardingStatus: 'ACTIVE',
          acceptingNewContracts: true,
          facility: { verificationStatus: 'ACTIVE' },
          ...(tier1Ids.size > 0 ? { id: { notIn: Array.from(tier1Ids) } } : {}),
        },
        include: doctorInclude,
      });
      const newTier2Rows = tier2Rows.filter((d) => !tier1Ids.has(d.id));
      if (newTier2Rows.length > 0) {
        relaxedAcademicTitle = true;
        combinedRows = [
          ...combinedRows,
          ...newTier2Rows.map((doc) => ({ doc, tierRank: 2 as 1 | 2 })),
        ];
      }
    }

    const activeLoadMap = await countActiveAndHeldLoadMap(
      this.prisma,
      combinedRows.map((c) => c.doc.id),
    );

    const rawOpen = combinedRows
      .map(({ doc, tierRank }) => {
        const load = activeLoadMap.get(doc.id);
        const heldCount = load?.activeAndHeldCount ?? doc.activePanelCount ?? 0;
        const quota = computeQuotaMetrics(doc.maxPanelCapacity, heldCount);
        const vacancyScore =
          quota.maxCapacity > 0 ? quota.remainingSlots / quota.maxCapacity : 0;
        const areaMatch = computeAreaMatchScore(
          formatFacilityDisplayAddress(doc.facility),
          districtArea,
        );
        const specialtyKeywordMatch = computeSpecialtyKeywordMatch(
          doc,
          careCategories,
        );
        return {
          doc,
          tierRank,
          quota,
          vacancyScore,
          areaMatch,
          specialtyKeywordMatch,
        };
      })
      .filter((item) => !item.quota.isQuotaFull);

    const hasInRegion =
      Boolean(districtArea) && rawOpen.some((item) => item.areaMatch >= 1);
    const areaFiltered =
      options?.includeNearbyAreas === false && hasInRegion
        ? rawOpen.filter((item) => item.areaMatch >= 1)
        : rawOpen;

    const openCandidates = areaFiltered.sort((a, b) => {
        if (a.tierRank !== b.tierRank) return a.tierRank - b.tierRank;
        if (a.areaMatch !== b.areaMatch) return b.areaMatch - a.areaMatch;
        if (a.specialtyKeywordMatch !== b.specialtyKeywordMatch) {
          return b.specialtyKeywordMatch - a.specialtyKeywordMatch;
        }
        if (tieBreakerMode === 'LOAD_BALANCE') {
          if (a.vacancyScore !== b.vacancyScore) {
            return b.vacancyScore - a.vacancyScore;
          }
          return Number(b.doc.ratingAvg) - Number(a.doc.ratingAvg);
        }
        if (Number(b.doc.ratingAvg) !== Number(a.doc.ratingAvg)) {
          return Number(b.doc.ratingAvg) - Number(a.doc.ratingAvg);
        }
        return b.vacancyScore - a.vacancyScore;
      });

    if (
      hasQualificationFilter &&
      openCandidates.some((c) => c.tierRank === 2)
    ) {
      relaxedAcademicTitle = true;
    }

    return { openCandidates, relaxedAcademicTitle };
  }

  private rankMatchedCandidates<
    T extends {
      doc: any;
      tierRank: 1 | 2;
      quota: ReturnType<typeof computeQuotaMetrics>;
      vacancyScore: number;
      areaMatch: number;
      specialtyKeywordMatch: number;
    },
  >(
    shortlisted: T[],
    jevResult: Awaited<ReturnType<JevClientService['scoreCandidates']>>,
    fitWeight: number,
    vacancyWeight: number,
    context?: {
      ageGroups?: string[];
      careDescription?: string;
      includeNearbyAreas?: boolean;
      tieBreakerMode?: MatchingTieBreakerMode;
      fallbackAreaWeight?: number;
    },
  ) {
    let rankingSource: 'AI' | 'FALLBACK' = 'AI';
    let jevModelVersion = jevResult.modelVersion || 'deterministic-fallback';
    const tieBreakerMode = context?.tieBreakerMode ?? DEFAULT_TIE_BREAKER_MODE;

    if (jevResult.ok) {
      const scoreMap = new Map(
        jevResult.scores.map((item) => [item.doctorId, item]),
      );
      const ranked = shortlisted
        .map((candidate) => {
          const jevEntry = scoreMap.get(candidate.doc.id);
          const jevFitScore = jevEntry?.fitScore ?? 0;
          const compositeScore =
            fitWeight * jevFitScore + vacancyWeight * candidate.vacancyScore;
          const fitPercent = Math.round(jevFitScore * 100);
          const rationale =
            jevEntry?.rationale ||
            `Độ phù hợp ${fitPercent}% với chuyên khoa ${candidate.doc.specialty} (${candidate.doc.experienceYears} năm kinh nghiệm), còn ${candidate.quota.remainingSlots}/${candidate.quota.maxCapacity} slot hộ gia đình tại ${candidate.doc.facility.facilityName}.`;
          return {
            ...candidate,
            jevFitScore,
            compositeScore,
            rationale,
          };
        })
        .sort((a, b) => {
          if (tieBreakerMode === 'FIT_AND_AREA_FIRST') {
            const aInRegion = a.areaMatch >= 1 ? 1 : 0;
            const bInRegion = b.areaMatch >= 1 ? 1 : 0;
            if (aInRegion !== bInRegion && Math.abs(b.jevFitScore - a.jevFitScore) < 0.15) {
              return bInRegion - aInRegion;
            }
          }
          if (Math.abs(b.compositeScore - a.compositeScore) > 1e-9) {
            return b.compositeScore - a.compositeScore;
          }
          if (b.areaMatch !== a.areaMatch) {
            return b.areaMatch - a.areaMatch;
          }
          if (tieBreakerMode === 'LOAD_BALANCE') {
            if (b.vacancyScore !== a.vacancyScore) {
              return b.vacancyScore - a.vacancyScore;
            }
            return Number(b.doc.ratingAvg) - Number(a.doc.ratingAvg);
          }
          if (Math.abs(b.jevFitScore - a.jevFitScore) > 1e-9) {
            return b.jevFitScore - a.jevFitScore;
          }
          if (Number(b.doc.ratingAvg) !== Number(a.doc.ratingAvg)) {
            return Number(b.doc.ratingAvg) - Number(a.doc.ratingAvg);
          }
          return b.vacancyScore - a.vacancyScore;
        });
      return { rankingSource, jevModelVersion, ranked };
    }

    rankingSource = 'FALLBACK';
    jevModelVersion = 'deterministic-fallback';
    const ageGroups = context?.ageGroups ?? [];
    const careDescription = context?.careDescription ?? '';
    const includeNearbyAreas =
      context?.includeNearbyAreas ?? DEFAULT_INCLUDE_NEARBY_AREAS;
    const fallbackAreaWeight =
      context?.fallbackAreaWeight ?? DEFAULT_FALLBACK_AREA_WEIGHT;

    const ranked = shortlisted
      .map((candidate) => {
        const ageAndDescMatch = computeAgeGroupAndDescriptionMatch(
          candidate.doc,
          ageGroups,
          careDescription,
        );
        const jevFitScore = computeFallbackFitScore({
          areaMatch: candidate.areaMatch,
          includeNearbyAreas,
          specialtyKeywordMatch: candidate.specialtyKeywordMatch,
          ageAndDescMatch,
          fallbackAreaWeight,
        });
        const compositeScore = Number(
          (
            fitWeight * jevFitScore +
            vacancyWeight * candidate.vacancyScore
          ).toFixed(4),
        );
        return {
          ...candidate,
          ageAndDescMatch,
          jevFitScore,
          compositeScore,
          rationale: buildFallbackRationale({
            specialty: candidate.doc.specialty,
            experienceYears: candidate.doc.experienceYears,
            facilityName: candidate.doc.facility.facilityName,
            facilityAddress: formatFacilityDisplayAddress(
              candidate.doc.facility,
            ),
            areaMatch: candidate.areaMatch,
            specialtyKeywordMatch: candidate.specialtyKeywordMatch,
            remainingSlots: candidate.quota.remainingSlots,
            maxCapacity: candidate.quota.maxCapacity,
          }),
        };
      })
      .sort((a, b) => {
        if (a.areaMatch !== b.areaMatch) return b.areaMatch - a.areaMatch;
        const aClinical = a.specialtyKeywordMatch + a.ageAndDescMatch;
        const bClinical = b.specialtyKeywordMatch + b.ageAndDescMatch;
        if (aClinical !== bClinical) return bClinical - aClinical;
        if (Math.abs(b.compositeScore - a.compositeScore) > 1e-9) {
          return b.compositeScore - a.compositeScore;
        }
        if (tieBreakerMode === 'LOAD_BALANCE') {
          if (a.vacancyScore !== b.vacancyScore) {
            return b.vacancyScore - a.vacancyScore;
          }
          return Number(b.doc.ratingAvg) - Number(a.doc.ratingAvg);
        }
        if (Number(b.doc.ratingAvg) !== Number(a.doc.ratingAvg)) {
          return Number(b.doc.ratingAvg) - Number(a.doc.ratingAvg);
        }
        return b.vacancyScore - a.vacancyScore;
      });

    return { rankingSource, jevModelVersion, ranked };
  }

  private buildMatchedDoctorPreview(params: {
    sessionRecord: { id: string; expiresAt: Date };
    jevModelVersion: string;
    rankingSource: 'AI' | 'FALLBACK';
    relaxedAcademicTitle: boolean;
    requestedAcademicTitle: string | null;
    careCategories: string[];
    districtArea: string | null;
    pkg: any;
    memberCount: number;
    maxAlternatives?: number;
    ranked: Array<{
      doc: any;
      tierRank: 1 | 2;
      quota: ReturnType<typeof computeQuotaMetrics>;
      vacancyScore: number;
      areaMatch: number;
      specialtyKeywordMatch: number;
      jevFitScore: number;
      compositeScore: number;
      rationale: string;
    }>;
  }): MatchedDoctorPreview {
    const {
      sessionRecord,
      jevModelVersion,
      rankingSource,
      relaxedAcademicTitle,
      requestedAcademicTitle,
      careCategories,
      districtArea,
      pkg,
      memberCount,
      ranked,
    } = params;
    const winner = ranked[0]!;
    const defaultRationale = winner.rationale;

    const toDoctorSummary = (
      entry: (typeof ranked)[number],
    ): MatchedDoctorSummary => ({
      id: entry.doc.id,
      doctorName: entry.doc.doctorName,
      specialty: entry.doc.specialty,
      academicTitle: entry.doc.academicTitle,
      experienceYears: entry.doc.experienceYears,
      clinicalTier: entry.doc.clinicalTier,
      ratingAvg: Number(entry.doc.ratingAvg),
      totalReviews: entry.doc.totalReviews,
      remainingSlots: entry.quota.remainingSlots,
      maxPanelCapacity: entry.quota.maxCapacity,
      avatarUrl: resolveAvatarUrl(entry.doc.user?.avatarUrl),
    });

    const toFacilitySummary = (facility: {
      id: string;
      facilityName: string;
      address: string;
      wardName?: string | null;
      provinceName?: string | null;
      hotline: string;
    }): MatchedFacilitySummary => ({
      id: facility.id,
      facilityName: facility.facilityName,
      address: formatFacilityDisplayAddress(facility),
      hotline: facility.hotline,
    });

    const winnerFacilityAddress = formatFacilityDisplayAddress(
      winner.doc.facility,
    );

    const buildAlternativeReason = (entry: (typeof ranked)[number]): string => {
      if (entry.tierRank > winner.tierRank && requestedAcademicTitle) {
        return `Kinh nghiệm tốt (${entry.doc.experienceYears} năm), nhưng khác học vị ${requestedAcademicTitle} bạn ưu tiên.`;
      }
      if (entry.areaMatch < winner.areaMatch && districtArea) {
        return `Sát chuyên môn nhưng hiện ở khác khu vực bạn chọn (${formatFacilityDisplayAddress(entry.doc.facility)}).`;
      }
      if (entry.specialtyKeywordMatch < winner.specialtyKeywordMatch) {
        return `Bác sĩ ${entry.doc.specialty} giàu kinh nghiệm, nhưng chuyên khoa ít sát nhu cầu chính hơn Top 1.`;
      }
      if (entry.vacancyScore < winner.vacancyScore) {
        return `Phù hợp nhu cầu gia đình nhưng còn ít lịch trống hơn bác sĩ Top 1.`;
      }
      return `Lựa chọn phù hợp tiếp theo tại ${entry.doc.facility.facilityName} (${entry.doc.experienceYears} năm kinh nghiệm).`;
    };

    const comparisonRows: MatchingComparisonRow[] = [
      {
        criterion: 'Nhu cầu sức khỏe',
        familyNeed:
          careCategories.length > 0
            ? careCategories.join(', ')
            : 'Chăm sóc sức khỏe gia đình',
        doctorMatch:
          winner.specialtyKeywordMatch > 0
            ? `Khớp chuyên khoa ${winner.doc.specialty}`
            : `Chuyên khoa ${winner.doc.specialty} (${winner.doc.experienceYears} năm KN)`,
        isMatched:
          winner.specialtyKeywordMatch > 0 || winner.jevFitScore >= 0.6,
      },
      {
        criterion: 'Khu vực sống',
        familyNeed: districtArea || 'Mọi khu vực',
        doctorMatch:
          winner.areaMatch >= 2
            ? `Đúng khu vực (${winnerFacilityAddress})`
            : winner.areaMatch === 1
              ? `Cùng tỉnh/TP (${winnerFacilityAddress})`
              : districtArea
                ? `Hỗ trợ từ xa (${winnerFacilityAddress})`
                : winnerFacilityAddress,
        isMatched: !districtArea || winner.areaMatch >= 1,
      },
      {
        criterion: 'Học hàm / Học vị',
        familyNeed: requestedAcademicTitle || 'Linh hoạt phù hợp nhất',
        doctorMatch:
          !requestedAcademicTitle || winner.tierRank === 1
            ? `Đúng học vị ${winner.doc.academicTitle || 'BS'}`
            : `Mở rộng sang ${winner.doc.academicTitle || 'BS'}`,
        isMatched: !requestedAcademicTitle || winner.tierRank === 1,
      },
      {
        criterion: 'Lịch nhận hộ',
        familyNeed: 'Cần tiếp nhận ngay',
        doctorMatch:
          winner.vacancyScore >= 0.5
            ? 'Đang còn nhiều lịch trống'
            : 'Đang còn lịch trống nhận gia đình',
        isMatched: true,
      },
    ];

    const maxAlternatives = params.maxAlternatives ?? DEFAULT_MAX_ALTERNATIVES;
    const alternatives: MatchedDoctorAlternative[] = ranked
      .slice(1, 1 + maxAlternatives)
      .map((entry, idx) => ({
        rank: idx + 2,
        scores: {
          jevFitScore: Number(entry.jevFitScore.toFixed(4)),
          vacancyScore: Number(entry.vacancyScore.toFixed(4)),
          compositeScore: Number(entry.compositeScore.toFixed(4)),
        },
        rationale: entry.rationale,
        shortReason: buildAlternativeReason(entry),
        doctor: toDoctorSummary(entry),
        facility: toFacilitySummary(entry.doc.facility),
      }));

    return {
      outcome: 'MATCHED',
      matchingSessionId: sessionRecord.id,
      expiresAt: sessionRecord.expiresAt,
      jevModelVersion,
      rankingSource,
      relaxedAcademicTitle,
      requestedAcademicTitle,
      scores: {
        jevFitScore: Number(winner.jevFitScore.toFixed(4)),
        vacancyScore: Number(winner.vacancyScore.toFixed(4)),
        compositeScore: Number(winner.compositeScore.toFixed(4)),
      },
      rationale: defaultRationale,
      comparisonRows,
      package: {
        id: pkg.id,
        packageCode: pkg.packageCode,
        packageName: pkg.packageName,
        durationMonths: pkg.durationMonths,
        basePrice: Number(pkg.basePrice),
        includedMembers: pkg.includedMembers,
        maxMembers: pkg.maxMembers,
        additionalMemberMonthlyPrice: Number(pkg.additionalMemberMonthlyPrice),
        periodicVisitsQuota: pkg.periodicVisitsQuota,
        telehealthQuota: pkg.telehealthQuota,
      },
      memberCount,
      doctor: toDoctorSummary(winner),
      facility: toFacilitySummary(winner.doc.facility),
      alternatives,
    };
  }

  async matchDoctors(
    actor: AuthenticatedUser | undefined,
    dto: MatchDoctorsIntakeDto,
  ): Promise<MatchedDoctorPreview | PlatformFullMatchingResult> {
    const {
      pkg,
      ageGroups,
      careCategories,
      districtArea,
      sanitizedDescription,
    } = await this.validateMatchingIntake(dto);

    const runtimeConfig = this.matchingConfig
      ? await this.matchingConfig.getEffectiveConfig()
      : null;

    const tieBreakerMode =
      runtimeConfig?.tieBreakerMode ?? DEFAULT_TIE_BREAKER_MODE;
    const minCandidatesBeforeRelax =
      runtimeConfig?.minCandidatesBeforeRelax ??
      DEFAULT_MIN_CANDIDATES_BEFORE_RELAX;
    const maxAlternatives =
      runtimeConfig?.maxAlternatives ?? DEFAULT_MAX_ALTERNATIVES;
    const allowFamilyProfilePrefill =
      runtimeConfig?.allowFamilyProfilePrefill ??
      DEFAULT_ALLOW_FAMILY_PROFILE_PREFILL;
    const defaultIncludeNearbyAreas =
      runtimeConfig?.defaultIncludeNearbyAreas ?? DEFAULT_INCLUDE_NEARBY_AREAS;
    const includeNearbyAreas =
      dto.includeNearbyAreas ?? defaultIncludeNearbyAreas;
    const fallbackAreaWeight =
      runtimeConfig?.fallbackAreaWeight ?? DEFAULT_FALLBACK_AREA_WEIGHT;

    // 1. Truy vấn nới lỏng 2 tầng (Progressive 2-Tier Query)
    const requestedAcademicTitle = dto.requestedAcademicTitle?.trim() || null;
    const { openCandidates, relaxedAcademicTitle } =
      await this.loadOpenMatchingCandidates(
        dto,
        requestedAcademicTitle,
        districtArea,
        careCategories,
        {
          minCandidatesBeforeRelax,
          tieBreakerMode,
          includeNearbyAreas,
        },
      );

    const maxJevCandidates = Math.max(
      4,
      Math.floor(
        runtimeConfig?.maxCandidates ??
          this.resolveNumberEnv(
            'MAX_JEV_CANDIDATES',
            DEFAULT_MAX_JEV_CANDIDATES,
          ),
      ),
    );
    const shortlisted = openCandidates.slice(0, maxJevCandidates);

    const now = new Date();
    const sessionTtlHours =
      runtimeConfig?.sessionTtlHours ??
      this.resolveNumberEnv(
        'MATCHING_SESSION_TTL_HOURS',
        DEFAULT_SESSION_TTL_HOURS,
      );
    const expiresAt = new Date(now.getTime() + sessionTtlHours * 3_600_000);

    if (
      shortlisted.length === 0 &&
      (dto.requestedFacilityTier || dto.requestedDoctorGroup)
    ) {
      return {
        outcome: 'PLATFORM_FULL',
        packageId: pkg.id,
        memberCount: dto.memberCount,
        hotline: '1900 8821',
        message:
          'Hiện chưa có bác sĩ còn nhận gia đình ở đúng hạng CSYT và trình độ bạn chọn. Hãy thử chọn hạng CSYT khác hoặc trình độ thấp hơn, hoặc gọi Hotline 1900 8821 để được hỗ trợ.',
      };
    }

    if (shortlisted.length === 0) {
      return {
        outcome: 'PLATFORM_FULL',
        packageId: pkg.id,
        memberCount: dto.memberCount,
        hotline: '1900 8821',
        message:
          'Hiện toàn bộ bác sĩ trên hệ thống đều đã kín lịch nhận gia đình. Vui lòng gọi Hotline 1900 8821 để được hỗ trợ hoặc xem lại danh sách bác sĩ sau.',
      };
    }

    let familyHealthSummary: string | null = null;
    if (
      allowFamilyProfilePrefill &&
      dto.useFamilyHealthProfile &&
      actor?.familyUnitId
    ) {
      const familyCtx = await this.getFamilyMatchingContext(actor);
      if (familyCtx.hasFamilyProfile) {
        const summaryParts: string[] = [];
        if (familyCtx.ageGroups.length > 0) {
          summaryParts.push(`Độ tuổi: ${familyCtx.ageGroups.join(', ')}`);
        }
        if (familyCtx.chronicConditionLabels.length > 0) {
          summaryParts.push(
            `Bệnh nền: ${familyCtx.chronicConditionLabels.join(', ')}`,
          );
        }
        familyHealthSummary =
          sanitizeMatchingText(summaryParts.join(' | ')) || null;
      }
    }

    // 2. Đánh giá phù hợp bằng TypeSafe Jev (Zero-PII)
    const jevResult = await this.jevClient.scoreCandidates({
      packageName: pkg.packageName,
      durationMonths: pkg.durationMonths,
      periodicVisitsQuota: pkg.periodicVisitsQuota,
      telehealthQuota: pkg.telehealthQuota,
      memberCount: dto.memberCount,
      requestedTier: dto.requestedTier ?? null,
      ageGroups,
      careCategories,
      districtArea,
      sanitizedDescription,
      familyHealthSummary,
      candidates: shortlisted.map(({ doc, areaMatch }) => ({
        id: doc.id,
        clinicalTier: doc.clinicalTier,
        specialty: doc.specialty,
        specialties: Array.isArray(doc.doctorSpecialties)
          ? doc.doctorSpecialties
              .map((ds: { specialty?: { nameVi?: string } | null }) =>
                ds?.specialty?.nameVi?.trim(),
              )
              .filter((s: string | undefined): s is string => Boolean(s))
          : [],
        academicTitle: doc.academicTitle,
        experienceYears: doc.experienceYears,
        bio: doc.bio,
        treatedCases: doc.treatedCases.map((tc) => tc.summary),
        facilityAddress: formatFacilityDisplayAddress(doc.facility),
        areaMatchLabel: formatAreaMatchLabel(areaMatch),
        ratingAvg: Number(doc.ratingAvg),
      })),
    });

    // 3. Xếp hạng Top 1 + Top 2-4 (AI hoặc Fallback tất định khi AI lỗi/tắt)
    const fitWeight =
      runtimeConfig?.fitWeight ??
      this.resolveNumberEnv('JEV_FIT_WEIGHT', DEFAULT_FIT_WEIGHT);
    const vacancyWeight =
      runtimeConfig?.vacancyWeight ??
      this.resolveNumberEnv('JEV_VACANCY_WEIGHT', DEFAULT_VACANCY_WEIGHT);

    const { rankingSource, jevModelVersion, ranked } =
      this.rankMatchedCandidates(
        shortlisted,
        jevResult,
        fitWeight,
        vacancyWeight,
        {
          ageGroups,
          careDescription: sanitizedDescription,
          includeNearbyAreas:
            dto.includeNearbyAreas ?? defaultIncludeNearbyAreas,
          tieBreakerMode,
          fallbackAreaWeight,
        },
      );

    const winner = ranked[0]!;
    const sessionRecord = await this.prisma.matchingSession.create({
      data: {
        userId: actor?.id ?? null,
        familyId: actor?.familyUnitId ?? null,
        packageId: pkg.id,
        memberCount: dto.memberCount,
        requestedTier: dto.requestedTier ?? null,
        requestedFacilityTier: dto.requestedFacilityTier ?? null,
        requestedDoctorGroup: dto.requestedDoctorGroup ?? null,
        ageGroups: ageGroups as unknown as Prisma.InputJsonValue,
        careCategories: careCategories as unknown as Prisma.InputJsonValue,
        districtArea,
        sanitizedDescription,
        matchedDoctorId: winner.doc.id,
        inferredFacilityId: winner.doc.facility.id,
        jevModelVersion,
        jevFitScore: winner.jevFitScore.toFixed(4),
        vacancyScore: winner.vacancyScore.toFixed(4),
        compositeScore: winner.compositeScore.toFixed(4),
        rationale: winner.rationale,
        candidateSnapshots: ranked.slice(0, 1 + maxAlternatives).map((r) => ({
          doctorId: r.doc.id,
          jevFitScore: Number(r.jevFitScore.toFixed(4)),
          vacancyScore: Number(r.vacancyScore.toFixed(4)),
          compositeScore: Number(r.compositeScore.toFixed(4)),
        })) as unknown as Prisma.InputJsonValue,
        status: 'MATCHED',
        expiresAt,
      },
    });

    return this.buildMatchedDoctorPreview({
      sessionRecord,
      jevModelVersion,
      rankingSource,
      relaxedAcademicTitle,
      requestedAcademicTitle,
      careCategories,
      districtArea,
      pkg,
      memberCount: dto.memberCount,
      maxAlternatives,
      ranked,
    });
  }

  private formatMatchingSessionResponse(
    session: any,
    remainingSlots: number,
    isQuotaFull: boolean,
  ) {
    return {
      id: session.id,
      status: session.status,
      memberCount: session.memberCount,
      ageGroups: Array.isArray(session.ageGroups) ? session.ageGroups : [],
      careCategories: Array.isArray(session.careCategories)
        ? session.careCategories
        : [],
      sanitizedDescription: session.sanitizedDescription ?? null,
      rationale: session.rationale,
      jevModelVersion: session.jevModelVersion,
      jevFitScore: session.jevFitScore ? Number(session.jevFitScore) : null,
      vacancyScore: session.vacancyScore ? Number(session.vacancyScore) : null,
      compositeScore: session.compositeScore
        ? Number(session.compositeScore)
        : null,
      expiresAt: session.expiresAt,
      contractId: session.contractId,
      package: {
        id: session.servicePackage.id,
        packageCode: session.servicePackage.packageCode,
        packageName: session.servicePackage.packageName,
        durationMonths: session.servicePackage.durationMonths,
        basePrice: Number(session.servicePackage.basePrice),
        includedMembers: session.servicePackage.includedMembers,
        maxMembers: session.servicePackage.maxMembers,
        additionalMemberMonthlyPrice: Number(
          session.servicePackage.additionalMemberMonthlyPrice,
        ),
        periodicVisitsQuota: session.servicePackage.periodicVisitsQuota,
        telehealthQuota: session.servicePackage.telehealthQuota,
      },
      doctor: session.matchedDoctor
        ? {
            id: session.matchedDoctor.id,
            doctorName: session.matchedDoctor.doctorName,
            specialty: session.matchedDoctor.specialty,
            academicTitle: session.matchedDoctor.academicTitle,
            experienceYears: session.matchedDoctor.experienceYears,
            clinicalTier: session.matchedDoctor.clinicalTier,
            ratingAvg: Number(session.matchedDoctor.ratingAvg),
            totalReviews: session.matchedDoctor.totalReviews,
            remainingSlots,
            isQuotaFull,
            maxPanelCapacity: session.matchedDoctor.maxPanelCapacity,
            avatarUrl: resolveAvatarUrl(session.matchedDoctor.user?.avatarUrl),
          }
        : null,
      facility:
        session.inferredFacility ?? session.matchedDoctor?.facility ?? null,
    };
  }

  async getMatchingSession(
    actor: AuthenticatedUser | undefined,
    sessionId: string,
  ) {
    const session = await this.prisma.matchingSession.findUnique({
      where: { id: sessionId },
      include: {
        servicePackage: true,
        matchedDoctor: {
          include: {
            facility: {
              select: {
                id: true,
                facilityName: true,
                address: true,
                hotline: true,
              },
            },
            user: { select: { avatarUrl: true } },
          },
        },
        inferredFacility: {
          select: {
            id: true,
            facilityName: true,
            address: true,
            hotline: true,
          },
        },
      },
    });

    if (!session) {
      throw new NotFoundException('Không tìm thấy phiên gợi ý bác sĩ');
    }

    if (
      session.userId &&
      actor &&
      actor.role !== 'ADMIN' &&
      session.userId !== actor.id
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền truy cập phiên gợi ý bác sĩ này',
      );
    }

    if (session.status === 'QUEUED') {
      throw new ConflictException(
        'Phiên gợi ý này đã được chuyển sang hàng chờ điều phối Admin',
      );
    }

    if (session.expiresAt <= new Date() && session.status === 'MATCHED') {
      throw new ConflictException('Phiên gợi ý bác sĩ đã hết hạn');
    }

    let remainingSlots = 0;
    let isQuotaFull = true;
    if (session.matchedDoctor) {
      const heldMap = await countActiveAndHeldMap(this.prisma, [
        session.matchedDoctor.id,
      ]);
      const held =
        heldMap.get(session.matchedDoctor.id) ??
        session.matchedDoctor.activePanelCount ??
        0;
      const quota = computeQuotaMetrics(
        session.matchedDoctor.maxPanelCapacity,
        held,
      );
      remainingSlots = quota.remainingSlots;
      isQuotaFull = quota.isQuotaFull;
    }

    return this.formatMatchingSessionResponse(
      session,
      remainingSlots,
      isQuotaFull,
    );
  }

  async listMyQueueRequests(actor: AuthenticatedUser) {
    const orFilters: Prisma.MatchingQueueRequestWhereInput[] = [
      { userId: actor.id },
    ];
    if (actor.familyUnitId) {
      orFilters.push({ familyId: actor.familyUnitId });
    }

    const items = await this.prisma.matchingQueueRequest.findMany({
      where: { OR: orFilters },
      orderBy: { createdAt: 'desc' },
      include: {
        servicePackage: {
          select: {
            id: true,
            packageCode: true,
            packageName: true,
            durationMonths: true,
            basePrice: true,
            includedMembers: true,
            maxMembers: true,
            additionalMemberMonthlyPrice: true,
          },
        },
        assignedDoctor: {
          select: {
            id: true,
            doctorName: true,
            specialty: true,
            academicTitle: true,
            experienceYears: true,
            clinicalTier: true,
          },
        },
        assignedFacility: {
          select: {
            id: true,
            facilityName: true,
            address: true,
            hotline: true,
          },
        },
      },
    });

    return { items, total: items.length };
  }

  async getQueueRequestDetail(actor: AuthenticatedUser, queueId: string) {
    const queue = await this.prisma.matchingQueueRequest.findUnique({
      where: { id: queueId },
      include: {
        servicePackage: true,
        assignedDoctor: {
          include: {
            user: { select: { avatarUrl: true } },
            facility: {
              select: {
                id: true,
                facilityName: true,
                address: true,
                hotline: true,
              },
            },
          },
        },
        assignedFacility: {
          select: {
            id: true,
            facilityName: true,
            address: true,
            hotline: true,
          },
        },
      },
    });

    if (!queue) {
      throw new NotFoundException('Không tìm thấy yêu cầu hàng chờ');
    }

    if (
      actor.role !== 'ADMIN' &&
      queue.userId !== actor.id &&
      (!actor.familyUnitId || queue.familyId !== actor.familyUnitId)
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền xem yêu cầu hàng chờ này',
      );
    }

    let remainingSlots = 0;
    let isQuotaFull = true;
    if (queue.assignedDoctor) {
      const heldMap = await countActiveAndHeldMap(this.prisma, [
        queue.assignedDoctor.id,
      ]);
      const held =
        heldMap.get(queue.assignedDoctor.id) ??
        queue.assignedDoctor.activePanelCount ??
        0;
      const quota = computeQuotaMetrics(
        queue.assignedDoctor.maxPanelCapacity,
        held,
      );
      remainingSlots = quota.remainingSlots;
      isQuotaFull = quota.isQuotaFull;
    }

    return {
      ...queue,
      package: {
        id: queue.servicePackage.id,
        packageCode: queue.servicePackage.packageCode,
        packageName: queue.servicePackage.packageName,
        durationMonths: queue.servicePackage.durationMonths,
        basePrice: Number(queue.servicePackage.basePrice),
        includedMembers: queue.servicePackage.includedMembers,
        maxMembers: queue.servicePackage.maxMembers,
        additionalMemberMonthlyPrice: Number(
          queue.servicePackage.additionalMemberMonthlyPrice,
        ),
        periodicVisitsQuota: queue.servicePackage.periodicVisitsQuota,
        telehealthQuota: queue.servicePackage.telehealthQuota,
      },
      doctor: queue.assignedDoctor
        ? {
            id: queue.assignedDoctor.id,
            doctorName: queue.assignedDoctor.doctorName,
            specialty: queue.assignedDoctor.specialty,
            academicTitle: queue.assignedDoctor.academicTitle,
            experienceYears: queue.assignedDoctor.experienceYears,
            clinicalTier: queue.assignedDoctor.clinicalTier,
            ratingAvg: Number(queue.assignedDoctor.ratingAvg),
            totalReviews: queue.assignedDoctor.totalReviews,
            remainingSlots,
            isQuotaFull,
            maxPanelCapacity: queue.assignedDoctor.maxPanelCapacity,
            avatarUrl: resolveAvatarUrl(queue.assignedDoctor.user?.avatarUrl),
          }
        : null,
      facility:
        queue.assignedFacility ?? queue.assignedDoctor?.facility ?? null,
    };
  }

  async cancelQueueRequest(
    actor: AuthenticatedUser,
    queueId: string,
    _dto: CancelMatchingQueueDto,
  ) {
    const queue = await this.prisma.matchingQueueRequest.findUnique({
      where: { id: queueId },
    });

    if (!queue) {
      throw new NotFoundException('Không tìm thấy yêu cầu hàng chờ');
    }

    if (
      actor.role !== 'ADMIN' &&
      queue.userId !== actor.id &&
      (!actor.familyUnitId || queue.familyId !== actor.familyUnitId)
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền hủy yêu cầu hàng chờ này',
      );
    }

    if (queue.status !== 'QUEUED') {
      throw new ConflictException(
        'Chỉ có thể hủy yêu cầu đang ở trạng thái chờ điều phối (QUEUED)',
      );
    }

    const updated = await this.prisma.matchingQueueRequest.update({
      where: { id: queue.id },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
      },
    });

    return updated;
  }

  async listAdminQueueRequests(
    actor: AuthenticatedUser,
    query: ListMatchingQueueQueryDto,
  ) {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên mới có quyền xem hàng chờ điều phối',
      );
    }

    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const where: Prisma.MatchingQueueRequestWhereInput = query.status
      ? { status: query.status }
      : {};

    const [total, items] = await Promise.all([
      this.prisma.matchingQueueRequest.count({ where }),
      this.prisma.matchingQueueRequest.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
        include: {
          servicePackage: {
            select: {
              id: true,
              packageCode: true,
              packageName: true,
              durationMonths: true,
            },
          },
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
              phone: true,
            },
          },
          assignedDoctor: {
            select: {
              id: true,
              doctorName: true,
              specialty: true,
              clinicalTier: true,
            },
          },
          assignedFacility: {
            select: {
              id: true,
              facilityName: true,
              address: true,
            },
          },
        },
      }),
    ]);

    return { items, total, page, limit };
  }

  private async validateAndLockQueueDoctor(
    tx: Prisma.TransactionClient,
    queueId: string,
    doctorId: string,
    now: Date,
  ) {
    const queue = await tx.matchingQueueRequest.findUnique({
      where: { id: queueId },
      include: {
        servicePackage: {
          select: { id: true, packageName: true },
        },
        user: {
          select: { id: true, email: true, fullName: true },
        },
        familyUnit: {
          select: {
            id: true,
            representativeUser: {
              select: { id: true, email: true, fullName: true },
            },
          },
        },
      },
    });

    if (!queue) {
      throw new NotFoundException('Không tìm thấy yêu cầu hàng chờ');
    }

    if (queue.status !== 'QUEUED') {
      throw new ConflictException(
        'Yêu cầu hàng chờ không ở trạng thái QUEUED để phân công',
      );
    }

    if (queue.slaExpiresAt <= now) {
      await tx.matchingQueueRequest.update({
        where: { id: queue.id },
        data: { status: 'EXPIRED' },
      });
      throw new ConflictException('Yêu cầu hàng chờ đã quá hạn SLA');
    }

    await tx.$queryRaw`SELECT id FROM doctors WHERE id=${doctorId}::uuid FOR UPDATE`;
    const doctor = await tx.doctor.findUnique({
      where: { id: doctorId },
      include: {
        facility: {
          select: {
            id: true,
            facilityName: true,
            verificationStatus: true,
          },
        },
      },
    });

    if (
      !doctor ||
      doctor.onboardingStatus !== 'ACTIVE' ||
      doctor.facility?.verificationStatus !== 'ACTIVE'
    ) {
      throw new BadRequestException(
        'Bác sĩ hoặc cơ sở y tế chưa ở trạng thái ACTIVE',
      );
    }

    if ((doctor as any).acceptingNewContracts === false) {
      throw new ConflictException(
        `Bác sĩ ${doctor.doctorName} hiện đang tạm ngừng tiếp nhận hợp đồng mới. Vui lòng chọn bác sĩ khác.`,
      );
    }

    const activeAndHeldCount = await tx.medicalContract.count({
      where: buildActiveAndHeldWhere(doctor.id, { now }),
    });
    const quota = computeQuotaMetrics(
      doctor.maxPanelCapacity,
      activeAndHeldCount,
    );

    if (quota.isQuotaFull) {
      throw new ConflictException(
        `Bác sĩ ${doctor.doctorName} đã kín slot hộ gia đình (${quota.maxCapacity}/${quota.maxCapacity}). Vui lòng chọn bác sĩ còn slot trống.`,
      );
    }

    // Gia đình đã chọn hạng (đã tính vào giá) → Admin phải phân công bác sĩ đạt hạng đó.
    if (
      this.pricingPolicy &&
      (queue.requestedFacilityTier || queue.requestedDoctorGroup)
    ) {
      const profile = await this.pricingPolicy.doctorPricingProfile(doctor.id);
      if (profile) {
        this.pricingPolicy.assertMeetsRequest(profile, {
          facilityTier: queue.requestedFacilityTier,
          doctorGroup: queue.requestedDoctorGroup,
        });
      }
    }

    return { queue, doctor };
  }

  private async recordQueueAssignmentEffects(
    tx: Prisma.TransactionClient,
    actorId: string,
    ip: string,
    now: Date,
    queue: any,
    doctor: any,
  ) {
    const targetUserId =
      queue.userId ?? queue.familyUnit?.representativeUser?.id ?? null;
    const targetEmail =
      queue.user?.email ??
      queue.familyUnit?.representativeUser?.email ??
      null;
    const targetName =
      queue.user?.fullName ??
      queue.familyUnit?.representativeUser?.fullName ??
      'Quý khách';

    if (targetUserId) {
      await tx.notification.create({
        data: {
          userId: targetUserId,
          title: 'Quản trị viên đã phân công bác sĩ cho yêu cầu của bạn',
          content: `Bác sĩ ${doctor.doctorName} (${doctor.facility.facilityName}) đã được phân công cho gói ${queue.servicePackage.packageName}. Vui lòng kiểm tra và xác nhận khởi tạo hợp đồng.`,
          type: 'MATCHING_QUEUE_ASSIGNED',
          referenceId: queue.id,
        },
      });
    }

    await tx.auditLog.create({
      data: {
        actorUserId: actorId,
        action: 'ASSIGN_MATCHING_QUEUE_DOCTOR',
        resourceName: 'MatchingQueueRequest',
        resourceId: queue.id,
        clientIp: ip || '127.0.0.1',
        timestamp: now,
      },
    });

    return { targetEmail, targetName };
  }

  async assignQueueDoctor(
    actor: AuthenticatedUser,
    queueId: string,
    dto: AssignQueueDoctorDto,
    ip: string,
  ) {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên mới có quyền phân công bác sĩ cho hàng chờ',
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const { queue, doctor } = await this.validateAndLockQueueDoctor(
        tx,
        queueId,
        dto.doctorId,
        now,
      );

      const updated = await tx.matchingQueueRequest.update({
        where: { id: queue.id },
        data: {
          status: 'ASSIGNED',
          assignedDoctorId: doctor.id,
          assignedFacilityId: doctor.facilityId,
          assignedByUserId: actor.id,
          assignedAt: now,
          adminNote: dto.adminNote?.trim() || null,
        },
        include: {
          assignedDoctor: {
            select: {
              id: true,
              doctorName: true,
              specialty: true,
              clinicalTier: true,
            },
          },
          assignedFacility: {
            select: {
              id: true,
              facilityName: true,
              address: true,
            },
          },
        },
      });

      const { targetEmail, targetName } =
        await this.recordQueueAssignmentEffects(
          tx,
          actor.id,
          ip,
          now,
          queue,
          doctor,
        );

      return {
        updated,
        targetEmail,
        targetName,
        doctorName: doctor.doctorName,
        facilityName: doctor.facility.facilityName,
        packageName: queue.servicePackage.packageName,
      };
    });

    if (result.targetEmail && this.mailer) {
      await this.sendEmailSafely({
        to: result.targetEmail,
        ...buildMatchingQueueAssignedEmail({
          recipientName: result.targetName,
          doctorName: result.doctorName,
          facilityName: result.facilityName,
          packageName: result.packageName,
          confirmUrl: resolveAppPublicUrl(
            `/booking?queueId=${result.updated.id}`,
          ),
        }),
      });
    }

    return result.updated;
  }

  async expireSlaQueueRequests(now = new Date()): Promise<{ expired: number }> {
    const overdue = await this.prisma.matchingQueueRequest.findMany({
      where: {
        status: 'QUEUED',
        slaExpiresAt: { lte: now },
      },
      select: {
        id: true,
        userId: true,
        familyUnit: {
          select: {
            representativeUserId: true,
            representativeUser: { select: { id: true } },
          },
        },
      },
      take: 100,
    });

    if (overdue.length === 0) {
      return { expired: 0 };
    }

    let expiredCount = 0;
    for (const item of overdue) {
      const updated = await this.prisma.$transaction(async (tx) => {
        const res = await tx.matchingQueueRequest.updateMany({
          where: { id: item.id, status: 'QUEUED', slaExpiresAt: { lte: now } },
          data: { status: 'EXPIRED' },
        });
        if (res.count === 0) return false;
        const recipientUserId =
          item.userId ??
          item.familyUnit?.representativeUser?.id ??
          item.familyUnit?.representativeUserId;
        if (recipientUserId) {
          await tx.notification.create({
            data: {
              userId: recipientUserId,
              title: 'Yêu cầu tìm bác sĩ trong hàng chờ đã hết hạn SLA',
              content:
                'Yêu cầu điều phối bác sĩ của bạn đã quá thời hạn xử lý SLA. Bạn có thể gửi lại yêu cầu ghép nối mới hoặc chọn trực tiếp bác sĩ đang còn slot.',
              type: 'MATCHING_QUEUE_EXPIRED',
              referenceId: item.id,
            },
          });
        }
        return true;
      });
      if (updated) expiredCount += 1;
    }

    return { expired: expiredCount };
  }

  private async sendEmailSafely(options: {
    to: string;
    subject: string;
    text: string;
    html?: string;
  }) {
    if (!this.mailer?.sendMail) return;
    try {
      await this.mailer.sendMail(options);
    } catch (err) {
      this.logger.warn(
        `Không gửi được email thông báo hàng chờ tới ${options.to}: ${(err as Error)?.message ?? err}`,
      );
    }
  }
}
