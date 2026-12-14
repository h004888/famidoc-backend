import {
  DOCUMENSO_FIELD_NAMES,
  loadMasterContractTemplateHtml,
} from './documenso-contract-template.schema';
import type { DocumensoContractFieldValues } from './documenso-contract-template.schema';
import { resolvePlatformLegalIdentity } from './platform-legal-identity';

/** Mã hoá ký tự HTML để chống XSS khi nội suy giá trị vào template. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export interface BuildDocumensoContractHtmlInput {
  contractNumber: string;
  createdAt?: Date;
  durationMonths: number;
  pkg: {
    packageName: string;
    lineageCode: string;
    includedMembers: number;
    maxMembers?: number | null;
    periodicVisitsQuota: number;
    telehealthQuota: number;
    videoQuotaPolicy?: string | null;
    homeVisitUnitPrice?: number | string | { toString(): string } | null;
    description?: string | null;
  };
  pricing: {
    basePriceVnd: number;
    additionalMemberTotalVnd: number;
    additionalMemberUnitPriceVnd?: number;
    totalPriceVnd: number;
    /** Phụ thu theo hạng CSYT + trình độ bác sĩ (theo lượt). */
    tierSurcharge?: {
      facilityTierLabel: string;
      doctorGroupLabel: string;
      homeVisits: number;
      homeVisitPerVisitVnd: number;
      videoConsultations: number;
      videoPerVisitVnd: number;
      totalVnd: number;
    };
  };
  memberCount: number;
  family: {
    familyCode?: string | null;
    address?: string | null;
    representativeUser?: {
      fullName?: string | null;
      email?: string | null;
      phone?: string | null;
      citizenId?: string | null;
    } | null;
  };
  facility: {
    facilityName: string;
    licenseNumber?: string | null;
    licenseIssuer?: string | null;
    licenseDate?: Date | string | null;
    taxCode?: string | null;
    address?: string | null;
    hotline?: string | null;
    phone?: string | null;
    email?: string | null;
    representativeName?: string | null;
    user?: {
      fullName?: string | null;
      email?: string | null;
      phone?: string | null;
    } | null;
  };
  doctor?: {
    doctorName?: string | null;
    academicTitle?: string | null;
    doctorDegree?: string | null;
    clinicalTier?: string | null;
    licenseNumber?: string | null;
    specialty?: string | null;
    credentials?: Array<{
      certificateNumber?: string | null;
      credentialType?: string | null;
    }> | null;
    user?: {
      fullName?: string | null;
      email?: string | null;
      phone?: string | null;
    } | null;
  } | null;
  admin?: {
    fullName?: string | null;
    email?: string | null;
  } | null;
  additionalTerms?: string | null;
  homeVisitAddress?: string | null;
  careGroupName?: string | null;
  isProxyRegistration?: boolean;
  onSiteContactName?: string | null;
  onSiteContactPhone?: string | null;
  onSiteContactRelation?: string | null;
  beneficiaryMembers?: Array<{
    fullName: string;
    relationshipToHead?: string | null;
    dateOfBirth?: Date | string | null;
  }>;
  isDraftPreview?: boolean;
}

function formatVnd(value: number | string | null | undefined): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return '0';
  return new Intl.NumberFormat('vi-VN').format(Math.round(num));
}

function formatDateVi(date: Date): string {
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

function formatOptionalDateVi(
  value: Date | string | null | undefined,
  fallback = 'Chưa cập nhật',
): string {
  if (!value) return fallback;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return fallback;
  return formatDateVi(parsed);
}

const VND_DIGITS = [
  'không',
  'một',
  'hai',
  'ba',
  'bốn',
  'năm',
  'sáu',
  'bảy',
  'tám',
  'chín',
] as const;

const VND_SCALES = ['', 'nghìn', 'triệu', 'tỷ', 'nghìn tỷ', 'triệu tỷ'] as const;

function readThreeDigitGroup(group: number, isHighestGroup: boolean): string {
  const hundreds = Math.floor(group / 100);
  const tens = Math.floor((group % 100) / 10);
  const ones = group % 10;
  const parts: string[] = [];

  if (!isHighestGroup || hundreds > 0) {
    parts.push(`${VND_DIGITS[hundreds]} trăm`);
  }

  if (tens === 0) {
    if (ones > 0 && (hundreds > 0 || !isHighestGroup)) {
      parts.push('linh');
    }
  } else if (tens === 1) {
    parts.push('mười');
  } else {
    parts.push(`${VND_DIGITS[tens]} mươi`);
  }

  if (ones > 0) {
    if (ones === 1 && tens > 1) {
      parts.push('mốt');
    } else if (ones === 5 && tens >= 1) {
      parts.push('lăm');
    } else {
      parts.push(VND_DIGITS[ones]);
    }
  }

  return parts.join(' ');
}

/** Chuyển số tiền VNĐ (số nguyên không âm) thành chữ tiếng Việt chuẩn hợp đồng. */
export function formatVndInWords(
  value: number | string | null | undefined,
): string {
  const numeric = Math.round(Number(value ?? 0));
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return 'Không đồng';
  }

  const groups: number[] = [];
  let remaining = numeric;
  while (remaining > 0) {
    groups.push(remaining % 1000);
    remaining = Math.floor(remaining / 1000);
  }

  const parts: string[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i];
    if (group === 0) continue;
    const isHighest = i === groups.length - 1;
    const groupText = readThreeDigitGroup(group, isHighest);
    const scale = VND_SCALES[i] ?? '';
    parts.push(scale ? `${groupText} ${scale}` : groupText);
  }

  const sentence = `${parts.join(' ').trim()} đồng`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

const DOCTOR_DEGREE_LABELS: Record<string, string> = {
  BS: 'Bác sĩ',
  BSNT: 'Bác sĩ nội trú',
  THS: 'Thạc sĩ Y khoa',
  CKI: 'Bác sĩ CK I',
  CKII: 'Bác sĩ CK II',
  TS: 'Tiến sĩ Y khoa',
  PGS: 'Phó Giáo sư',
  GS: 'Giáo sư',
};

const DOCTOR_CLINICAL_TIER_LABELS: Record<string, string> = {
  JUNIOR: 'Bác sĩ trẻ (Junior)',
  STANDARD: 'Bác sĩ tiêu chuẩn (Standard)',
  SENIOR: 'Bác sĩ cao cấp (Senior)',
};

const RELATIONSHIP_LABELS_VI: Record<string, string> = {
  SELF: 'Bản thân người đại diện',
  SPOUSE: 'Vợ/Chồng',
  CHILD: 'Con',
  FATHER: 'Bố',
  MOTHER: 'Mẹ',
  PARENT: 'Bố/Mẹ',
  GRANDPARENT: 'Ông/Bà',
  SIBLING: 'Anh/Chị/Em',
  OTHER: 'Người thân',
  MEMBER: 'Thành viên',
};

function formatBeneficiaryMembersSummary(
  input: BuildDocumensoContractHtmlInput,
): string {
  const members = (input.beneficiaryMembers ?? []).filter(
    (m) => m && typeof m.fullName === 'string' && m.fullName.trim().length > 0,
  );
  if (members.length === 0) {
    return `Theo danh sách ${input.memberCount} thành viên thụ hưởng đã đăng ký gắn với hợp đồng trên nền tảng FamiDoc`;
  }
  return members
    .map((m, idx) => {
      const relKey = (m.relationshipToHead ?? '').toUpperCase();
      const relLabel =
        RELATIONSHIP_LABELS_VI[relKey] ||
        m.relationshipToHead?.trim() ||
        'Thành viên';
      return `${idx + 1}. ${m.fullName.trim()} (${relLabel})`;
    })
    .join('; ');
}

export function buildDocumensoContractFieldValues(
  input: BuildDocumensoContractHtmlInput,
): DocumensoContractFieldValues {
  const now = input.createdAt ?? new Date();
  const extraMembers = Math.max(
    0,
    input.memberCount - input.pkg.includedMembers,
  );
  const extraUnitPrice =
    input.pricing.additionalMemberUnitPriceVnd ??
    (extraMembers > 0
      ? Math.round(input.pricing.additionalMemberTotalVnd / extraMembers)
      : 0);
  const rep = input.family.representativeUser;
  const facUser = input.facility.user;
  const docUser = input.doctor?.user;
  const platformLegal = resolvePlatformLegalIdentity(input.admin);
  const repName =
    rep?.fullName || `Đại diện hộ ${input.family.familyCode || ''}`.trim();
  const repPhone = rep?.phone || 'Theo tài khoản FamiDoc';
  const hasSeparateOnSiteContact = Boolean(
    input.onSiteContactName?.trim() && input.onSiteContactPhone?.trim(),
  );
  const onSiteContactSummary = hasSeparateOnSiteContact
    ? `${input.onSiteContactName!.trim()}${input.onSiteContactRelation?.trim() ? ` (${input.onSiteContactRelation.trim()})` : ''} — SĐT: ${input.onSiteContactPhone!.trim()}`
    : `Chính Bên A (${repName} — SĐT: ${repPhone})`;

  const extraHomeVisitUnitPriceNum = Number(
    input.pkg.homeVisitUnitPrice ?? 0,
  );
  const extraHomeVisitUnitPriceLabel =
    Number.isFinite(extraHomeVisitUnitPriceNum) && extraHomeVisitUnitPriceNum > 0
      ? `${formatVnd(extraHomeVisitUnitPriceNum)} VNĐ / lượt`
      : 'Theo bảng giá niêm yết';
  const durationMonths = Math.max(1, input.durationMonths);
  const maxMembers = Math.max(
    input.pkg.maxMembers ?? input.pkg.includedMembers,
    input.memberCount,
  );
  const telehealthQuotaLabel =
    input.pkg.videoQuotaPolicy === 'CONTRACT'
      ? 'Không giới hạn lượt tư vấn từ xa (Video)'
      : `${input.pkg.telehealthQuota} lượt tư vấn từ xa (Video)`;
  const doctorAcademicTitleDegree = (() => {
    const academic = input.doctor?.academicTitle?.trim();
    const degreeKey = input.doctor?.doctorDegree?.trim();
    const degreeLabel = degreeKey
      ? DOCTOR_DEGREE_LABELS[degreeKey] || degreeKey
      : '';
    if (academic && degreeLabel && academic !== degreeLabel) {
      return `${academic} / ${degreeLabel}`;
    }
    return academic || degreeLabel || 'Bác sĩ';
  })();
  const doctorClinicalTier = (() => {
    const tierKey = input.doctor?.clinicalTier?.trim();
    if (tierKey && DOCTOR_CLINICAL_TIER_LABELS[tierKey]) {
      return DOCTOR_CLINICAL_TIER_LABELS[tierKey];
    }
    return tierKey || 'Theo phân cấp chuyên môn FamiDoc';
  })();

  return {
    contract_number: input.contractNumber,
    created_date_vi: formatDateVi(now),
    party_a_name: repName,
    party_a_citizen_id: rep?.citizenId?.trim() || 'Chưa cập nhật',
    party_a_registration_role: input.isProxyRegistration
      ? 'Đăng ký hộ cho người thân & chịu trách nhiệm pháp lý, thanh toán và xác nhận dịch vụ (Bên A không nằm trong danh sách thụ hưởng của gói này)'
      : 'Trực tiếp tham gia thụ hưởng dịch vụ và đại diện pháp lý cho các thành viên trong gói',
    care_group_name: input.careGroupName?.trim() || input.pkg.packageName,
    party_a_address:
      input.homeVisitAddress?.trim() ||
      input.family.address ||
      'Theo hồ sơ hộ gia đình trên FamiDoc',
    party_a_phone: repPhone,
    party_a_email: rep?.email || 'Chưa cập nhật',
    on_site_contact_summary: onSiteContactSummary,
    beneficiary_members_summary: formatBeneficiaryMembersSummary(input),
    party_b_facility_name: input.facility.facilityName,
    party_b_license_number:
      input.facility.licenseNumber || 'Theo hồ sơ GPHĐ Bộ/Sở Y tế',
    party_b_license_issuer:
      input.facility.licenseIssuer?.trim() || 'Bộ Y tế / Sở Y tế có thẩm quyền',
    party_b_license_date: formatOptionalDateVi(input.facility.licenseDate),
    party_b_tax_code: input.facility.taxCode?.trim() || 'Chưa cập nhật',
    party_b_address: input.facility.address || 'Theo hồ sơ cơ sở y tế',
    party_b_representative:
      input.facility.representativeName ||
      facUser?.fullName ||
      input.facility.facilityName,
    party_b_contact:
      [
        input.facility.hotline || input.facility.phone || facUser?.phone,
        input.facility.email || facUser?.email,
      ]
        .filter(Boolean)
        .join(' | ') || 'Theo hồ sơ cơ sở y tế',
    party_c_doctor_name:
      input.doctor?.doctorName ||
      docUser?.fullName ||
      'Chờ cơ sở y tế phân công',
    party_c_academic_title_degree: doctorAcademicTitleDegree,
    party_c_clinical_tier: doctorClinicalTier,
    party_c_license_number:
      input.doctor?.licenseNumber ||
      input.doctor?.credentials?.[0]?.certificateNumber ||
      'Theo chứng chỉ hành nghề xác thực trên FamiDoc',
    party_c_specialty: input.doctor?.specialty || 'Y học gia đình',
    party_c_contact:
      [docUser?.email, docUser?.phone].filter(Boolean).join(' | ') ||
      'Liên hệ qua nền tảng FamiDoc',
    party_d_company_name: platformLegal.companyName,
    party_d_tax_code: platformLegal.taxCode,
    party_d_address: platformLegal.address,
    party_d_representative: platformLegal.representative,
    party_d_contact: platformLegal.supportContact,
    package_name: input.pkg.packageName,
    package_code: input.pkg.lineageCode,
    billing_cycle_label: `Chu kỳ ${durationMonths} tháng`,
    duration_months: String(durationMonths),
    duration_days: String(Math.max(1, durationMonths * 30)),
    home_visits_quota: String(input.pkg.periodicVisitsQuota),
    telehealth_quota_label: telehealthQuotaLabel,
    package_entitlements_summary: `${input.pkg.periodicVisitsQuota} lượt khám, theo dõi tại nhà và ${input.pkg.telehealthQuota} lượt tư vấn khám chữa bệnh từ xa (telemedicine)`,
    member_count: String(input.memberCount),
    included_members: String(input.pkg.includedMembers),
    max_members: String(maxMembers),
    base_price_vnd: formatVnd(input.pricing.basePriceVnd),
    extra_members: String(extraMembers),
    extra_member_unit_price_vnd: formatVnd(extraUnitPrice),
    extra_member_total_vnd: formatVnd(input.pricing.additionalMemberTotalVnd),
    extra_home_visit_unit_price_vnd: extraHomeVisitUnitPriceLabel,
    tier_surcharge_summary: input.pricing.tierSurcharge
      ? `${input.pricing.tierSurcharge.facilityTierLabel} · ${input.pricing.tierSurcharge.doctorGroupLabel}: ${input.pricing.tierSurcharge.homeVisits} lượt tại nhà x ${formatVnd(input.pricing.tierSurcharge.homeVisitPerVisitVnd)} VNĐ + ${input.pricing.tierSurcharge.videoConsultations} lượt video x ${formatVnd(input.pricing.tierSurcharge.videoPerVisitVnd)} VNĐ`
      : 'Mức cơ bản (không phụ thu)',
    tier_surcharge_total_vnd: formatVnd(
      input.pricing.tierSurcharge?.totalVnd ?? 0,
    ),
    total_price_vnd: formatVnd(input.pricing.totalPriceVnd),
    total_price_words: formatVndInWords(input.pricing.totalPriceVnd),
    payment_window_hours: '24',
    service_area:
      input.homeVisitAddress?.trim() ||
      input.family.address ||
      input.facility.address ||
      'Việt Nam (Theo phạm vi CSYT)',
    additional_terms:
      input.additionalTerms?.trim() || 'Không có thỏa thuận bổ sung nào khác.',
  };
}

/**
 * Xây dựng HTML hợp đồng hoàn chỉnh từ đầu vào:
 * 1. Escape toàn bộ giá trị để chống XSS
 * 2. Nội suy đủ 35 biến placeholder vào template HTML
 * 3. Trả về HTML chuỗi đã sẵn sàng cho Puppeteer xuất PDF
 */
export function buildDocumensoContractHtml(
  input: BuildDocumensoContractHtmlInput,
): string {
  const values = buildDocumensoContractFieldValues(input);
  let html = loadMasterContractTemplateHtml();

  // Escape và nội suy từng placeholder {{field_name}}
  for (const fieldName of DOCUMENSO_FIELD_NAMES) {
    const escaped = escapeHtml(values[fieldName]);
    const placeholder = `{{${fieldName}}}`;
    html = html.split(placeholder).join(escaped);
  }

  if (input.isDraftPreview) {
    const watermarkHtml = `<div style="position:fixed;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;z-index:9999;opacity:0.12;transform:rotate(-32deg);font-size:72px;font-weight:800;letter-spacing:10px;color:#0f172a;text-transform:uppercase;">BẢN NHÁP</div>`;
    html = html.includes('</body>')
      ? html.replace('</body>', `${watermarkHtml}</body>`)
      : `${html}${watermarkHtml}`;
  }

  return html;
}

/** Từ khóa dữ liệu thử nghiệm, khớp theo ranh giới từ (DEMO -, DEMO-NOT-A-...). */
const DEMO_KEYWORD_PATTERN = /\bDEMO\b/i;

/** Email có tên miền thử nghiệm `.invalid` (vd: admin@demo.famidoc.invalid). */
const INVALID_EMAIL_PATTERN = /@[^@\s]+\.invalid\b/i;

export interface RealPartyContractRecipientLike {
  role?: string | null;
  name?: string | null;
  email?: string | null;
}

export interface RealPartyContractValidationResult {
  valid: boolean;
  issues: string[];
}

/**
 * Kiểm tra thông tin định danh/liên hệ của 4 bên trước khi kết xuất PDF hợp đồng thật.
 * Phát hiện chuỗi `DEMO` (tên/mã/địa chỉ) và email tên miền `.invalid` trong thông tin
 * các bên ký hoặc danh sách người ký (recipients) gửi lên Documenso.
 * Hàm thuần: chỉ trả về danh sách vấn đề, việc chặn hay cho phép do guard ở tầng service quyết định.
 */
export function validateRealPartyContractData(
  values: DocumensoContractFieldValues,
  recipients?: ReadonlyArray<RealPartyContractRecipientLike>,
): RealPartyContractValidationResult {
  const issues: string[] = [];

  const checkField = (label: string, raw: string | null | undefined) => {
    const value = (raw ?? '').trim();
    if (!value) return;
    if (INVALID_EMAIL_PATTERN.test(value)) {
      issues.push(
        `${label}: "${value}" chứa email tên miền thử nghiệm .invalid`,
      );
      return;
    }
    if (DEMO_KEYWORD_PATTERN.test(value)) {
      issues.push(`${label}: "${value}" chứa dữ liệu thử nghiệm (DEMO)`);
    }
  };

  const checkParty = (
    label: string,
    fields: Array<{ field: string; value: string | null | undefined }>,
  ) => {
    for (const field of fields) {
      checkField(`${label} - ${field.field}`, field.value);
    }
  };

  checkParty('Bên A (Đại diện Hộ gia đình)', [
    { field: 'Họ và tên', value: values.party_a_name },
    { field: 'Địa chỉ', value: values.party_a_address },
    { field: 'Điện thoại', value: values.party_a_phone },
    { field: 'Email', value: values.party_a_email },
  ]);
  checkParty('Bên B (Cơ sở y tế)', [
    { field: 'Tên cơ sở', value: values.party_b_facility_name },
    { field: 'Giấy phép KBCB', value: values.party_b_license_number },
    { field: 'Địa chỉ', value: values.party_b_address },
    { field: 'Người đại diện', value: values.party_b_representative },
    { field: 'Liên hệ', value: values.party_b_contact },
  ]);
  checkParty('Bên C (Bác sĩ phụ trách)', [
    { field: 'Họ và tên', value: values.party_c_doctor_name },
    { field: 'Số CCHN/GPHN', value: values.party_c_license_number },
    { field: 'Chuyên khoa', value: values.party_c_specialty },
    { field: 'Liên hệ', value: values.party_c_contact },
  ]);
  checkParty('Bên D (Nền tảng FamiDoc)', [
    { field: 'Tên doanh nghiệp', value: values.party_d_company_name },
    { field: 'Mã số DN', value: values.party_d_tax_code },
    { field: 'Địa chỉ', value: values.party_d_address },
    { field: 'Người đại diện', value: values.party_d_representative },
    { field: 'Liên hệ', value: values.party_d_contact },
  ]);

  for (const recipient of recipients ?? []) {
    const label = `Người ký ${recipient.role || 'không rõ vai trò'}`;
    checkField(`${label} - Tên`, recipient.name);
    checkField(`${label} - Email`, recipient.email);
  }

  return { valid: issues.length === 0, issues };
}

/**
 * Chế độ kiểm tra chủ thể thực tế nghiêm ngặt:
 * - Bật khi `CONTRACT_STRICT_REAL_PARTIES === 'true'`
 * - Hoặc ở production khi `CONTRACT_STRICT_REAL_PARTIES` không đặt `'false'`
 * Khi bật, hệ thống từ chối khởi tạo hợp đồng nếu thông tin các bên còn dữ liệu demo.
 */
export function isStrictRealPartyMode(): boolean {
  const flag = process.env.CONTRACT_STRICT_REAL_PARTIES;
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return process.env.NODE_ENV === 'production';
}
