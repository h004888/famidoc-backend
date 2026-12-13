import { DOCUMENSO_SIGNATURE_MARKERS } from './documenso-contract-template.schema';
import {
  resolvePlatformLegalIdentity,
  type PlatformAdminSignerLike,
} from './platform-legal-identity';

export const B2B_SETTLEMENT_SCHEDULE_DAYS = {
  prepareDays: '05',
  reviewDays: '05',
  disputeDays: '03',
  payoutDays: '05',
} as const;

export interface B2bAppliedPricingInput {
  policyVersion?: number | null;
  facilityTier: string;
  facilityTierLabel: string;
  facilityTierVerified: boolean;
  facilitySurchargeHomeVnd: number;
  facilitySurchargeVideoVnd: number;
  doctorGroups: Array<{
    group: string;
    label: string;
    homeVisitVnd: number;
    videoVnd: number;
  }>;
}

export interface BuildB2bStaffingContractHtmlInput {
  contractNumber: string;
  createdAt?: Date | string;
  facilityName: string;
  facilityLicenseNumber: string;
  facilityLicenseIssuer?: string | null;
  facilityLicenseDate?: Date | string | null;
  facilityTaxCode: string;
  facilityAddress: string;
  facilityRepresentativeName: string;
  facilityEmail: string;
  facilityPhone: string;
  facilityHotline?: string | null;
  facilityBankName: string;
  facilityBankAccountNumber: string;
  facilityBankAccountHolder: string;
  platformCommissionRate: number;
  facilityRevenueRate: number;
  startDate: Date | string;
  endDate: Date | string;
  contractTerms?: string | null;
  appliedPricing?: B2bAppliedPricingInput | null;
  admin?: PlatformAdminSignerLike | null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatDateVi(value: Date | string | null | undefined): string {
  if (!value) return 'Theo hồ sơ pháp lý đã thẩm định';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

const LEGACY_B2B_BOILERPLATE_PREFIX =
  'HỢP ĐỒNG NGUYÊN TẮC CUNG ỨNG NGUỒN NHÂN LỰC Y TẾ B2B';

export function normalizeB2bSupplementaryTerms(
  raw?: string | null,
): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(LEGACY_B2B_BOILERPLATE_PREFIX)) {
    return null;
  }
  return trimmed;
}

const B2B_STAFFING_CONTRACT_STYLES = `  <style>
    @page {
      size: A4;
      margin: 18mm 16mm 18mm 16mm;
    }
    body {
      font-family: 'DejaVu Serif', 'Liberation Serif', 'Times New Roman', serif;
      font-size: 11pt;
      line-height: 1.48;
      color: #111827;
      margin: 0;
      padding: 0;
    }
    .doc-container { max-width: 100%; }
    .header-quoc-hieu { text-align: center; margin-bottom: 12px; }
    .header-quoc-hieu .country {
      font-size: 11.5pt;
      font-weight: bold;
      text-transform: uppercase;
      letter-spacing: 0.3px;
    }
    .header-quoc-hieu .motto {
      font-size: 11pt;
      font-weight: bold;
      margin-top: 2px;
      text-decoration: underline;
    }
    .title-block { text-align: center; margin: 16px 0 12px 0; }
    .title-block h1 {
      font-size: 13.5pt;
      font-weight: bold;
      text-transform: uppercase;
      line-height: 1.35;
      margin: 0 auto 8px auto;
      max-width: 165mm;
    }
    .meta-row {
      display: flex;
      justify-content: center;
      flex-wrap: wrap;
      gap: 10px 28px;
      font-size: 10.5pt;
      border-top: 1px solid #d1d5db;
      border-bottom: 1px solid #d1d5db;
      padding: 6px 8px;
      background-color: #f9fafb;
    }
    .section-title {
      font-size: 11pt;
      font-weight: bold;
      text-transform: uppercase;
      margin: 14px 0 6px 0;
      border-bottom: 1px solid #d1d5db;
      padding-bottom: 2px;
    }
    .legal-basis ul { margin: 4px 0 8px 18px; padding: 0; }
    .legal-basis li { margin-bottom: 3px; }
    .glossary-box {
      border: 1px solid #cbd5e1;
      background-color: #f9fafb;
      padding: 8px 10px;
      margin: 6px 0;
      border-radius: 4px;
    }
    .party-box {
      border: 1px solid #e5e7eb;
      background-color: #f9fafb;
      padding: 8px 10px;
      margin-bottom: 8px;
      border-radius: 4px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .party-heading { font-weight: bold; margin-bottom: 4px; color: #0f172a; }
    .field-line { margin: 3px 0; }
    .field-label { font-weight: bold; }
    table.pricing-table {
      width: 100%;
      border-collapse: collapse;
      margin: 8px 0;
      font-size: 10.5pt;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    table.pricing-table th,
    table.pricing-table td {
      border: 1px solid #cbd5e1;
      padding: 6px 8px;
      text-align: left;
      vertical-align: middle;
    }
    table.pricing-table th {
      background-color: #f1f5f9;
      font-weight: bold;
      width: 42%;
    }
    p { margin: 5px 0; text-align: justify; }
    .clause-item {
      margin: 5px 0;
      padding-left: 20px;
      text-indent: -20px;
      text-align: justify;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .clause-item.sub {
      padding-left: 38px;
      text-indent: -18px;
      margin-top: 3px;
    }
    .additional-terms-box {
      border: 1px solid #cbd5e1;
      padding: 8px 10px;
      min-height: 44px;
      background-color: #ffffff;
      margin: 6px 0;
      white-space: pre-wrap;
    }
    .signature-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 14px;
      margin-top: 14px;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .signature-card {
      border: 1px solid #cbd5e1;
      padding: 10px;
      border-radius: 4px;
      text-align: center;
      background-color: #fafafa;
      min-height: 155px;
      display: flex;
      flex-direction: column;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .signature-card .sig-title {
      font-weight: bold;
      font-size: 10.5pt;
      text-transform: uppercase;
      margin-bottom: 2px;
    }
    .signature-card .sig-sub { font-size: 9.5pt; color: #475569; margin-bottom: 8px; }
    .signature-card .sig-space {
      height: 106px;
      flex: 0 0 auto;
      display: flex;
      align-items: flex-start;
      justify-content: flex-start;
      padding: 8px 0 0 15.72mm;
      box-sizing: border-box;
    }
    .signature-card .sig-note {
      font-size: 9pt;
      color: #334155;
      border-top: 1px dotted #94a3b8;
      padding-top: 4px;
      margin-top: 6px;
    }
    .sig-footer-note {
      font-size: 9.5pt;
      color: #334155;
      margin-top: 8px;
      text-align: justify;
      break-inside: avoid;
      page-break-inside: avoid;
    }
  </style>`;

function buildB2bHeaderAndPartiesHtml(
  input: BuildB2bStaffingContractHtmlInput,
  platformLegal: ReturnType<typeof resolvePlatformLegalIdentity>,
  dates: {
    createdDateStr: string;
    startDateStr: string;
    endDateStr: string;
    licenseIssuer: string;
    licenseDateStr: string;
    facilityHotline: string;
  },
): string {
  return `    <div class="header-quoc-hieu">
      <div class="country">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>
      <div class="motto">Độc lập - Tự do - Hạnh phúc</div>
    </div>

    <div class="title-block">
      <h1>HỢP ĐỒNG NGUYÊN TẮC HỢP TÁC<br/>DỊCH VỤ CHĂM SÓC SỨC KHỎE GIA ĐÌNH</h1>
      <div class="meta-row">
        <span><strong>Số:</strong> ${escapeHtml(input.contractNumber)}/HĐNT-FAMIDOC</span>
        <span><strong>Ngày lập:</strong> ${escapeHtml(dates.createdDateStr)}</span>
        <span><strong>Thời hạn:</strong> ${escapeHtml(dates.startDateStr)} &ndash; ${escapeHtml(dates.endDateStr)}</span>
      </div>
    </div>

    <div class="legal-basis">
      <ul>
        <li>Căn cứ Bộ luật Dân sự số 91/2015/QH13 ngày 24/11/2015;</li>
        <li>Căn cứ Luật Thương mại số 36/2005/QH11 ngày 14/06/2005;</li>
        <li>Căn cứ Luật Khám bệnh, chữa bệnh số 15/2023/QH15 ngày 09/01/2023 và Nghị định số 96/2023/NĐ-CP ngày 30/12/2023 của Chính phủ;</li>
        <li>Căn cứ Thông tư số 21/2019/TT-BYT về hoạt động y học gia đình, Thông tư số 32/2023/TT-BYT, Thông tư số 26/2025/TT-BYT ngày 30/06/2025 của Bộ Y tế về đơn thuốc và việc kê đơn thuốc hóa dược, sinh phẩm trong điều trị ngoại trú và các văn bản sửa đổi, bổ sung có liên quan;</li>
        <li>Căn cứ Luật Giao dịch điện tử số 20/2023/QH15 ngày 22/06/2023 về chữ ký điện tử và hợp đồng điện tử;</li>
        <li>Căn cứ Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15 ngày 26/06/2025 và Nghị định số 356/2025/NĐ-CP ngày 31/12/2025 của Chính phủ quy định chi tiết một số điều và biện pháp thi hành Luật Bảo vệ dữ liệu cá nhân;</li>
        <li>Căn cứ nhu cầu, năng lực pháp lý và sự tự nguyện thỏa thuận của Hai (02) Bên thông qua Nền tảng FamiDoc.</li>
      </ul>
    </div>

    <p>
      Hôm nay, ngày ${escapeHtml(dates.createdDateStr)}, Hai (02) Bên dưới đây tự nguyện giao kết Hợp đồng nguyên tắc hợp tác dịch vụ chăm sóc sức khỏe gia đình thông qua hệ thống ký điện tử của Nền tảng FamiDoc:
    </p>

    <div class="party-box">
      <div class="party-heading">BÊN A: ĐƠN VỊ VẬN HÀNH NỀN TẢNG FAMIDOC</div>
      <div class="field-line"><span class="field-label">Tên doanh nghiệp:</span> ${escapeHtml(platformLegal.companyName)}</div>
      <div class="field-line"><span class="field-label">Mã số doanh nghiệp / MST:</span> ${escapeHtml(platformLegal.taxCode)}</div>
      <div class="field-line"><span class="field-label">Địa chỉ trụ sở chính:</span> ${escapeHtml(platformLegal.address)}</div>
      <div class="field-line"><span class="field-label">Người đại diện:</span> ${escapeHtml(platformLegal.representative)}</div>
      <div class="field-line"><span class="field-label">Email / Hotline hỗ trợ:</span> ${escapeHtml(platformLegal.supportContact)}</div>
      <div class="field-line"><em>(Sau đây gọi tắt là "Bên A")</em></div>
    </div>

    <div class="party-box">
      <div class="party-heading">BÊN B: CƠ SỞ KHÁM BỆNH, CHỮA BỆNH ĐỐI TÁC</div>
      <div class="field-line"><span class="field-label">Tên cơ sở y tế:</span> ${escapeHtml(input.facilityName)}</div>
      <div class="field-line"><span class="field-label">Giấy phép hoạt động KBCB:</span> Số: ${escapeHtml(input.facilityLicenseNumber)} (Cơ quan cấp: ${escapeHtml(dates.licenseIssuer)}; Ngày cấp: ${escapeHtml(dates.licenseDateStr)})</div>
      <div class="field-line"><span class="field-label">Mã số thuế / Mã số doanh nghiệp:</span> ${escapeHtml(input.facilityTaxCode)}</div>
      <div class="field-line"><span class="field-label">Địa chỉ trụ sở chính:</span> ${escapeHtml(input.facilityAddress)}</div>
      <div class="field-line"><span class="field-label">Người đại diện:</span> ${escapeHtml(input.facilityRepresentativeName)}</div>
      <div class="field-line"><span class="field-label">Email / SĐT / Hotline:</span> ${escapeHtml(input.facilityEmail)} / ${escapeHtml(input.facilityPhone)} / ${escapeHtml(dates.facilityHotline)}</div>
      <div class="field-line"><span class="field-label">Tài khoản thụ hưởng quyết toán:</span> Ngân hàng: ${escapeHtml(input.facilityBankName)} &mdash; STK: ${escapeHtml(input.facilityBankAccountNumber)} &mdash; Chủ tài khoản: ${escapeHtml(input.facilityBankAccountHolder)}</div>
      <div class="field-line"><em>(Sau đây gọi tắt là "Bên B")</em></div>
    </div>

    <p>
      Bên A vận hành Nền tảng công nghệ FamiDoc; Bên B là cơ sở khám bệnh, chữa bệnh hợp pháp tổ chức cung cấp dịch vụ chăm sóc sức khỏe cho các hộ gia đình. Hai (02) Bên thống nhất phạm vi hợp tác, cơ chế chia sẻ doanh thu, quyết toán hằng tháng và trách nhiệm khi chấm dứt hợp tác theo các điều khoản sau:
    </p>`;
}

function formatVndPdf(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.max(0, Math.round(amount)) : 0;
  return safe === 0 ? '0 VNĐ (Mức cơ bản)' : `+${safe.toLocaleString('vi-VN')} VNĐ`;
}

function buildB2bAppliedPricingHtml(
  appliedPricing?: B2bAppliedPricingInput | null,
): string {
  if (!appliedPricing) return '';
  const tierStatusText = appliedPricing.facilityTierVerified
    ? 'Đã được Nền tảng xác nhận'
    : 'Áp dụng mức mặc định (Phòng khám thông thường)';
  const versionText = appliedPricing.policyVersion
    ? ` (Chính sách giá phiên bản v${appliedPricing.policyVersion})`
    : '';
  const doctorRows = (appliedPricing.doctorGroups ?? [])
    .map(
      (g) => `      <tr>
        <td>${escapeHtml(g.label)}</td>
        <td>${escapeHtml(formatVndPdf(g.homeVisitVnd))} / lượt</td>
        <td>${escapeHtml(formatVndPdf(g.videoVnd))} / lượt</td>
      </tr>`,
    )
    .join('\n');

  return `
    <div class="section-title">II.B. PHÂN HẠNG CƠ SỞ Y TẾ &amp; BIỂU PHỤ THU ÁP DỤNG${escapeHtml(versionText)}</div>
    <table class="pricing-table">
      <tr>
        <th>Hạng Cơ sở Y tế (Bên B)</th>
        <td><strong>${escapeHtml(appliedPricing.facilityTierLabel)}</strong> — ${escapeHtml(tierStatusText)}</td>
      </tr>
      <tr>
        <th>Phụ thu hạng CSYT (Khám tại nhà)</th>
        <td><strong>${escapeHtml(formatVndPdf(appliedPricing.facilitySurchargeHomeVnd))}</strong> / lượt khám tại nhà</td>
      </tr>
      <tr>
        <th>Phụ thu hạng CSYT (Tư vấn Video)</th>
        <td><strong>${escapeHtml(formatVndPdf(appliedPricing.facilitySurchargeVideoVnd))}</strong> / lượt tư vấn video</td>
      </tr>
    </table>
    ${
      doctorRows
        ? `<table class="pricing-table">
      <tr>
        <th style="width:40%">Phân hạng trình độ Bác sĩ</th>
        <th style="width:30%">Phụ thu khám tại nhà</th>
        <th style="width:30%">Phụ thu tư vấn video</th>
      </tr>
${doctorRows}
    </table>`
        : ''
    }`;
}

function buildB2bClausesAndSignaturesHtml(
  input: BuildB2bStaffingContractHtmlInput,
  platformLegal: ReturnType<typeof resolvePlatformLegalIdentity>,
  startDateStr: string,
  endDateStr: string,
  supplementaryTerms: string,
): string {
  const appliedPricingHtml = buildB2bAppliedPricingHtml(input.appliedPricing);
  return `    <div class="section-title">ĐIỀU 1: PHẠM VI VÀ ĐIỀU KIỆN HỢP TÁC</div>
    <div class="clause-item">
      <strong>1.1. Phạm vi dịch vụ hợp tác.</strong> Bên B là cơ sở khám bệnh, chữa bệnh đã được xác minh và đủ điều kiện hoạt động theo pháp luật. Bên B bố trí bác sĩ thuộc quyền quản lý chuyên môn của mình thực hiện dịch vụ chăm sóc sức khỏe cho hộ gia đình theo đúng hai (02) hình thức trên FamiDoc là Khám tại nhà và Tư vấn từ xa qua video, trong phạm vi hành nghề và quyền lợi ghi tại Hợp đồng 04 Bên (không bao gồm dịch vụ khám trực tiếp tại cơ sở y tế).
    </div>
    <div class="clause-item">
      <strong>1.2. Ủy quyền tiếp nhận và đối chiếu thanh toán.</strong> Bên A vận hành hạ tầng đặt lịch, ký điện tử và đối chiếu giao dịch. Theo ủy quyền hợp pháp của Bên B, Bên A tiếp nhận khoản thanh toán của hộ gia đình thông qua mã VietQR công bố trên FamiDoc, đối chiếu tự động qua SePay và lập bảng quyết toán hằng tháng theo Điều 3. Hai Bên xác nhận thông tin tài khoản thụ hưởng và phạm vi ủy quyền bằng văn bản/hồ sơ điện tử trước khi áp dụng.
    </div>
    <div class="clause-item">
      <strong>1.3. Điều kiện tham gia mạng lưới.</strong> Bên B phải duy trì Hợp đồng nguyên tắc này ở trạng thái Đang hiệu lực để được phép cấp tài khoản bác sĩ và tham gia ký kết các Hợp đồng 04 Bên mới trên FamiDoc.
    </div>
    <div class="clause-item">
      <strong>1.4. Phân định trách nhiệm độc lập và ranh giới buổi khám hợp lệ.</strong> Bên B chịu trách nhiệm tổ chức dịch vụ y tế và quản lý chuyên môn đối với toàn bộ đội ngũ bác sĩ trực thuộc; các bác sĩ không phải là nhân viên, người lao động hay đại lý của Bên A (FamiDoc). Việc Bên A thẩm định cấp 2 chỉ giới hạn ở kiểm tra tính hợp lệ hình thức hồ sơ tại thời điểm phê duyệt, không phải là sự bảo lãnh cho hành vi cá nhân hay hoạt động ngoài hệ thống của bác sĩ. Một buổi khám/tư vấn chỉ được công nhận thuộc phạm vi FamiDoc khi có đầy đủ mã buổi khám đã xác nhận, nhật ký xác nhận tiếp đón/phiên Video và hồ sơ bệnh án SOAP phát hành trên hệ thống. Khi phát sinh sự cố liên quan đến cả Hai Bên trong buổi khám hợp lệ, mỗi Bên chịu trách nhiệm xử lý phần việc của mình và phối hợp thông báo kịp thời cho hộ gia đình.
    </div>

    <div class="section-title">ĐIỀU 2: BÁC SĨ, THẨM ĐỊNH HAI CẤP VÀ PHÂN CÔNG</div>
    <div class="clause-item">
      <strong>2.1. Cấp tài khoản bác sĩ.</strong> Trong thời gian Hợp đồng có hiệu lực, Bên B chủ động tạo từng tài khoản bác sĩ hoặc nhập danh sách hàng loạt qua tệp Excel trên Cổng Cơ sở y tế của FamiDoc.
    </div>
    <div class="clause-item">
      <strong>2.2. Hồ sơ hành nghề và thẩm định hai (02) cấp.</strong> Bên B chịu trách nhiệm kiểm tra giấy phép/chứng chỉ hành nghề còn hiệu lực, bằng cấp chuyên môn và chứng nhận đào tạo y học gia đình theo tiêu chuẩn mạng lưới FamiDoc. Bên B thực hiện thẩm định cấp 1; Bên A kiểm tra hồ sơ và phê duyệt cấp 2. Bác sĩ chỉ được phép tiếp nhận hộ gia đình sau khi hoàn tất cả hai cấp thẩm định và được kích hoạt.
    </div>
    <div class="clause-item">
      <strong>2.3. Hạn mức tiếp nhận hộ gia đình và ca trực.</strong> Mặc định mỗi bác sĩ phụ trách tối đa 05 hộ gia đình cùng thời điểm. Khi có nhu cầu điều chỉnh hạn mức, Bên B gửi đề nghị để Bên A xem xét phê duyệt. Bên B cập nhật lịch ca trực/khung làm việc của bác sĩ để hệ thống đối chiếu tránh trùng lịch.
    </div>
    <div class="clause-item">
      <strong>2.4. Xử lý khi bác sĩ không thể tiếp tục phụ trách.</strong> Bên B có nghĩa vụ thông báo ngay cho Bên A khi bác sĩ nghỉ việc, tạm đình chỉ hoặc mất điều kiện hành nghề. Bên A phối hợp tạm khóa tiếp nhận Hợp đồng 04 Bên mới đối với bác sĩ đó; Hai Bên rà soát các buổi khám còn mở, thông báo cho hộ gia đình, bảo toàn hồ sơ bệnh án và đề xuất phương án chuyển tiếp bác sĩ thay thế theo Hợp đồng 04 Bên.
    </div>

    <div class="section-title">ĐIỀU 3: TỶ LỆ CHIA DOANH THU VÀ QUYẾT TOÁN HẰNG THÁNG</div>
    <table class="pricing-table">
      <tr>
        <th>Thông số tài chính &amp; thời hạn</th>
        <td><strong>Nội dung áp dụng</strong></td>
      </tr>
      <tr>
        <th>Phí nền tảng FamiDoc (Bên A)</th>
        <td><strong>${input.platformCommissionRate}%</strong> trên số tiền thực thu của hóa đơn đủ điều kiện, làm tròn xuống đến đồng</td>
      </tr>
      <tr>
        <th>Phần doanh thu của Cơ sở y tế (Bên B)</th>
        <td>Phần còn lại (tương ứng <strong>${input.facilityRevenueRate}%</strong> số tiền thực thu)</td>
      </tr>
      <tr>
        <th>Thời hạn hiệu lực Hợp đồng</th>
        <td>Ngày bắt đầu: <strong>${escapeHtml(startDateStr)}</strong> &mdash; Mốc kết thúc: <strong>${escapeHtml(endDateStr)}</strong> (theo giờ Việt Nam)</td>
      </tr>
      <tr>
        <th>Nguyên tắc ghi nhận &amp; quyết toán</th>
        <td>Phân bổ theo số ngày phục vụ thực tế trong từng tháng dương lịch đã kết thúc</td>
      </tr>
    </table>${appliedPricingHtml}
    <div class="clause-item">
      <strong>3.1. Tỷ lệ phân chia doanh thu.</strong> Trên tổng số tiền thực thu của mỗi hóa đơn đủ điều kiện (gồm hóa đơn gói dịch vụ gốc và hóa đơn phụ lục có phí), Bên A hưởng phí nền tảng <strong>${input.platformCommissionRate}%</strong>, làm tròn xuống đến đồng; Bên B hưởng phần còn lại, tương ứng <strong>${input.facilityRevenueRate}%</strong>. Phí chuyển khoản ngân hàng hoặc phí dịch vụ cổng thanh toán (nếu có) được xử lý theo thỏa thuận riêng và không khấu trừ trước khi tính tỷ lệ phân chia.
    </div>
    <div class="clause-item">
      <strong>3.2. Công thức phân bổ theo số ngày phục vụ:</strong> Hai Bên xác định tổng phần hưởng của từng Bên trên toàn bộ hóa đơn trước, sau đó phân bổ từng phần theo số ngày phục vụ thực tế của mỗi tháng dương lịch:
      <div class="clause-item sub"><strong>a) Ngày bắt đầu phân bổ.</strong> Là ngày muộn nhất giữa: ngày bắt đầu gói dịch vụ, ngày hệ thống ghi nhận thanh toán và ngày kích hoạt phụ lục (đối với hóa đơn phụ lục). Mọi mốc ngày được xác định theo giờ Việt Nam.</div>
      <div class="clause-item sub"><strong>b) Tổng số ngày làm mẫu số phân bổ.</strong> Là tổng số ngày tính từ ngày bắt đầu phân bổ đến mốc kết thúc gốc của Hợp đồng gia đình. Trường hợp Hợp đồng gia đình chấm dứt sớm, việc ghi nhận doanh thu dừng tại ngày chấm dứt, nhưng tổng số ngày làm mẫu số vẫn giữ theo mốc kết thúc gốc.</div>
      <div class="clause-item sub"><strong>c) Tính theo hiệu lũy kế.</strong> Tiền lũy kế của mỗi Bên đến cuối kỳ bằng: (Tổng phần hưởng của Bên đó trên hóa đơn &times; Số ngày phục vụ lũy kế) / Tổng số ngày phân bổ, làm tròn xuống đến đồng. Số tiền ghi nhận trong tháng bằng tiền lũy kế đến hết tháng này trừ đi tiền lũy kế đến hết tháng trước.</div>
      <div class="clause-item sub"><strong>d) Bảo toàn tổng và tính nhất quán.</strong> Khi hộ gia đình sử dụng trọn kỳ hạn, tổng số tiền qua các tháng của mỗi Bên luôn khớp chính xác phần hưởng trên hóa đơn. Hóa đơn đã phát sinh bảng kê kỳ trước tiếp tục giữ nhất quán cơ sở ghi nhận đã áp dụng. Phần giá trị chưa ghi nhận khi chấm dứt sớm được xử lý theo biên bản đối chiếu giữa các Bên (nếu có).</div>
    </div>
    <div class="clause-item">
      <strong>3.3. Đối soát, xác nhận bảng quyết toán và chuyển khoản:</strong>
      <div class="clause-item sub"><strong>a) Quy trình và mốc thời hạn.</strong> Sau khi kết thúc mỗi tháng dương lịch, Bên A lập bảng quyết toán trong vòng ${B2B_SETTLEMENT_SCHEDULE_DAYS.prepareDays} ngày làm việc. Bên B kiểm tra, bấm xác nhận hoặc gửi phản hồi sai lệch kèm lý do trong vòng ${B2B_SETTLEMENT_SCHEDULE_DAYS.reviewDays} ngày làm việc kể từ ngày nhận bảng. Hai Bên phối hợp xử lý sai lệch (nếu có) trong vòng ${B2B_SETTLEMENT_SCHEDULE_DAYS.disputeDays} ngày làm việc. Bên A chuyển khoản về tài khoản thụ hưởng của Bên B và tải mã giao dịch cùng chứng từ lên FamiDoc trong vòng ${B2B_SETTLEMENT_SCHEDULE_DAYS.payoutDays} ngày làm việc kể từ khi bảng được xác nhận.</div>
      <div class="clause-item sub"><strong>b) Xử lý khi Bên B chậm phản hồi.</strong> Trường hợp quá thời hạn phản hồi nêu tại điểm (a) mà Bên B không bấm xác nhận và cũng không gửi thông báo sai lệch có căn cứ, Bên A gửi thông báo nhắc lần cuối; nếu sau 03 ngày làm việc tiếp theo Bên B vẫn không phản hồi, bảng quyết toán được coi là tạm thống nhất theo số liệu hệ thống để không làm gián đoạn chu kỳ đối soát, và mọi điều chỉnh phát sinh về sau (nếu có) sẽ xử lý theo điểm (c).</div>
      <div class="clause-item sub"><strong>c) Điều chỉnh sau khi đã chi trả.</strong> Bảng quyết toán đã chi trả được lưu cố định làm căn cứ đối chiếu. Hóa đơn đối soát bổ sung, khoản hoàn trả ngoài hệ thống hoặc sai lệch phát hiện sau kỳ chi trả được lập biên bản điều chỉnh riêng, ghi rõ số tiền, lý do, kỳ hạch toán bù trừ và chứng từ đính kèm.</div>
    </div>
    <div class="clause-item">
      <strong>3.4. Thuế và hóa đơn, chứng từ.</strong> Hai Bên phân biệt rõ hóa đơn dịch vụ y tế (do Bên B cung cấp cho hộ gia đình), hóa đơn phí nền tảng (do Bên A xuất cho Bên B tương ứng <strong>${input.platformCommissionRate}%</strong>) và chứng từ chuyển khoản chi trả thu hộ. Mỗi Bên tự thực hiện nghĩa vụ lập hóa đơn, kê khai và nộp thuế theo quy định pháp luật; việc lập hóa đơn thay (nếu có) phải có văn bản ủy nhiệm hợp lệ. Khoản phí nền tảng <strong>${input.platformCommissionRate}%</strong> đã bao gồm thuế GTGT (nếu phát sinh); khoản <strong>${input.facilityRevenueRate}%</strong> chi trả cho Bên B được ghi nhận trước khi xử lý nghĩa vụ thuế của Bên B, trừ trường hợp pháp luật quy định khác.
    </div>

    <div class="section-title">ĐIỀU 4: QUYỀN VÀ NGHĨA VỤ CỦA HAI BÊN</div>
    <div class="clause-item">
      <strong>4.1. Quyền và nghĩa vụ của Bên A.</strong> Vận hành ổn định Nền tảng FamiDoc, phòng tư vấn từ xa, kho lưu trữ hồ sơ sức khỏe và nhật ký phục vụ đối chiếu; thực hiện thẩm định bác sĩ cấp 2; hỗ trợ tra soát thanh toán, lập bảng quyết toán và chuyển khoản đúng hạn theo Điều 3. Bên A không can thiệp vào quyết định chuyên môn y khoa thuộc thẩm quyền của Bên B và bác sĩ.
    </div>
    <div class="clause-item">
      <strong>4.2. Quyền và nghĩa vụ của Bên B.</strong> Duy trì đầy đủ giấy phép hoạt động KBCB và điều kiện hành nghề của bác sĩ; thực hiện thẩm định cấp 1; cập nhật chính xác lịch trực và tài khoản thụ hưởng quyết toán; chủ trì xác minh phản ánh chuyên môn và phối hợp điều phối thay thế khi xảy ra sự cố buổi khám.
    </div>
    <div class="clause-item">
      <strong>4.3. Phối hợp xử lý sự cố.</strong> Bên B xử lý các vấn đề về tổ chức khám và chuyên môn y khoa; Bên A xử lý lỗi kỹ thuật hệ thống và đối chiếu thanh toán thuộc phạm vi vận hành. Hai Bên phối hợp khắc phục sự cố và chịu trách nhiệm tương ứng theo nguyên nhân, thiệt hại thực tế và pháp luật áp dụng.
    </div>

    <div class="section-title">ĐIỀU 5: BẢO MẬT THÔNG TIN VÀ BẢO VỆ DỮ LIỆU CÁ NHÂN</div>
    <div class="clause-item">
      <strong>5.1. Mục đích và nguyên tắc xử lý dữ liệu.</strong> Hai Bên chỉ thu thập, lưu trữ và xử lý thông tin định danh, giao dịch và hồ sơ sức khỏe đúng mục đích thực hiện Hợp đồng này và Hợp đồng 04 Bên, tuân thủ Luật Bảo vệ dữ liệu cá nhân số 91/2025/QH15 và Nghị định số 356/2025/NĐ-CP. Hồ sơ sức khỏe được bảo vệ nghiêm ngặt theo tiêu chuẩn dữ liệu cá nhân nhạy cảm.
    </div>
    <div class="clause-item">
      <strong>5.2. Phân quyền và giới hạn truy cập.</strong> Bên B quản lý hồ sơ phục vụ KBCB và phân quyền cho nhân sự đúng nhiệm vụ; Bên A chỉ xử lý dữ liệu trong phạm vi cần thiết để vận hành kỹ thuật, lưu trữ, hỗ trợ tra soát và quyết toán. Hai Bên bảo mật tuyệt đối thông tin tài khoản, khóa truy cập và dữ liệu khách hàng.
    </div>
    <div class="clause-item">
      <strong>5.3. Sự cố an toàn dữ liệu và bàn giao khi kết thúc.</strong> Bên phát hiện sự cố rò rỉ hoặc xâm phạm dữ liệu có nghĩa vụ thông báo ngay cho Bên kia, lưu giữ nhật ký cần thiết và phối hợp khắc phục, báo cáo cơ quan chức năng theo luật định. Khi kết thúc hợp tác, Hai Bên cử đầu mối bàn giao, rà soát thu hồi quyền truy cập và lưu trữ hồ sơ theo đúng thời hạn pháp luật quy định.
    </div>

    <div class="section-title">ĐIỀU 6: KÝ ĐIỆN TỬ, THỜI HẠN VÀ HIỆU LỰC TỒN LƯU</div>
    <div class="clause-item">
      <strong>6.1. Giao kết bằng chữ ký điện tử và giá trị chứng cứ.</strong> Hai Bên sử dụng hệ thống ký điện tử Documenso tích hợp trên FamiDoc để giao kết Hợp đồng này. Email và tài khoản ký phải trùng khớp với thông tin đại diện tại phần Thông tin Hai Bên. Hai Bên thừa nhận chữ ký điện tử gắn với nhật ký xác thực của Documenso và FamiDoc (IP, thời gian, mã định danh người ký, mã băm PDF) có giá trị ràng buộc pháp lý đầy đủ theo Luật Giao dịch điện tử số 20/2023/QH15 và không phủ nhận hiệu lực Hợp đồng chỉ vì hình thức điện tử.
    </div>
    <div class="clause-item">
      <strong>6.2. Thứ tự ký điện tử.</strong> Đại diện có thẩm quyền của Bên B kiểm tra nội dung và ký xác nhận trước (Bước 1). Sau khi Bên B ký xong, đại diện có thẩm quyền của Bên A ký chốt hiệu lực (Bước 2).
    </div>
    <div class="clause-item">
      <strong>6.3. Thời hạn hiệu lực, không tự động gia hạn và hiệu lực tồn lưu.</strong> Trước khi Bên B ký Bước 1, Bên B có thể đề nghị chỉnh sửa dự thảo kèm lý do để Bên A cập nhật; nếu nội dung thay đổi sau khi đã có chữ ký, Hai Bên lập và ký bản mới. Thời hạn hợp tác tính từ mốc muộn hơn giữa ngày bắt đầu dự kiến và thời điểm hoàn tất đủ hai (02) chữ ký cho đến mốc kết thúc tại Điều 3, và Hợp đồng không tự động gia hạn. Trường hợp Hợp đồng này hết hạn nhưng vẫn còn các Hợp đồng 04 Bên đang trong thời gian phục vụ, các điều khoản về nghĩa vụ cung cấp dịch vụ, bảo mật dữ liệu (Điều 5) và phân chia/quyết toán doanh thu <strong>${input.platformCommissionRate}%&ndash;${input.facilityRevenueRate}%</strong> (Điều 3) vẫn tiếp tục có hiệu lực tồn lưu cho đến khi hoàn tất phục vụ và tất toán toàn bộ các Hợp đồng 04 Bên đó.
    </div>

    <div class="section-title">ĐIỀU 7: CHẤM DỨT HỢP TÁC VÀ BÀN GIAO</div>
    <div class="clause-item">
      <strong>7.1. Đề nghị chấm dứt sớm và hủy dự thảo:</strong>
      <div class="clause-item sub"><strong>a)</strong> Bên B có thể gửi đề nghị chấm dứt hợp tác sớm trên FamiDoc kèm lý do cụ thể để Bên A xem xét xử lý.</div>
      <div class="clause-item sub"><strong>b)</strong> Bên A có quyền hủy bản dự thảo chưa kích hoạt hoặc xử lý đề nghị chấm dứt của Bên B. Trường hợp một Bên vi phạm nghiêm trọng nghĩa vụ, Bên B bị thu hồi/hết hạn giấy phép hoạt động KBCB hoặc có căn cứ chấm dứt theo pháp luật, Bên thực hiện thông báo bằng văn bản/hình thức lưu trữ được, nêu rõ lý do và tiến hành chấm dứt theo Hợp đồng và pháp luật.</div>
    </div>
    <div class="clause-item">
      <strong>7.2. Kiểm tra điều kiện trước khi chấm dứt.</strong> Hai Bên rà soát danh sách Hợp đồng 04 Bên đang hiệu lực, các buổi khám chưa hoàn tất, khiếu nại đang xử lý và công nợ quyết toán. Hệ thống mặc định chặn thao tác chấm dứt thông thường nếu còn Hợp đồng gia đình hoặc buổi khám thuộc nhóm đang mở. Trường hợp buộc phải chấm dứt ngay do mất điều kiện hành nghề hoặc sự kiện bắt buộc, Bên A ghi nhận phương án bàn giao, đầu mối và mốc thời hạn xử lý; mọi khiếu nại và công nợ được đưa vào biên bản bàn giao.
    </div>
    <div class="clause-item">
      <strong>7.3. Nghĩa vụ sau khi kết thúc hợp tác.</strong> Kể từ thời điểm Hợp đồng hết hạn hoặc chấm dứt, Bên B ngừng tạo tài khoản bác sĩ mới và ngừng tiếp nhận Hợp đồng 04 Bên mới theo Hợp đồng này. Hai Bên phối hợp rà soát danh sách hộ gia đình và lịch khám đang mở để tiếp tục phục vụ trọn kỳ hoặc chuyển tiếp sang cơ sở/bác sĩ thay thế, hoàn tất quyết toán công nợ, xử lý khiếu nại và bảo quản hồ sơ bệnh án đúng quy định.
    </div>

    <div class="section-title">ĐIỀU 8: BẤT KHẢ KHÁNG, CHỐNG GIAO DỊCH VÒNG NGOÀI, VI PHẠM VÀ TRANH CHẤP</div>
    <div class="clause-item">
      <strong>8.1. Sự kiện bất khả kháng.</strong> Bên bị ảnh hưởng bởi sự kiện bất khả kháng phải thông báo kịp thời bằng hình thức có thể lưu trữ, nêu rõ nghĩa vụ bị ảnh hưởng và biện pháp khắc phục. Hai Bên phối hợp giảm thiểu thiệt hại và điều chỉnh nghĩa vụ tương ứng theo thực tế và pháp luật.
    </div>
    <div class="clause-item">
      <strong>8.2. Nghiêm cấm giao dịch vòng ngoài, sự cố ngoài hệ thống, bồi hoàn ngược và chế tài vi phạm.</strong> Trong thời hạn Hợp đồng, Bên B cam kết quán triệt đội ngũ bác sĩ trực thuộc chỉ sử dụng thông tin liên hệ của hộ gia đình để điều phối lịch khám đã chốt trên FamiDoc; không tự ý lôi kéo hoặc tiếp nhận hộ gia đình sang thăm khám, tư vấn, bán thuốc, thực hiện thủ thuật xâm lấn ngoài phạm vi gói, kê đơn giấy hoặc thu tiền mặt/chuyển khoản riêng ngoài nền tảng. Mọi hoạt động khám, tư vấn, bán thuốc, kê đơn hoặc can thiệp y tế do Bên B hoặc bác sĩ trực thuộc thực hiện không thông qua quy trình đặt lịch và ghi nhận trên FamiDoc (kể cả khi hộ gia đình chủ động liên hệ riêng, hoặc việc tự ý bán thuốc/tiêm truyền ngoài đơn thuốc điện tử trong buổi khám), nếu xảy ra sự cố y khoa, tai biến, biến chứng, ảnh hưởng đến sức khỏe, tính mạng người bệnh hoặc tranh chấp pháp lý, thì Bên B và/hoặc bác sĩ trực tiếp thực hiện phải tự chịu hoàn toàn trách nhiệm chuyên môn, bồi thường dân sự và trách nhiệm trước pháp luật; Bên A (FamiDoc) được miễn trừ hoàn toàn mọi trách nhiệm liên đới. Khi có bằng chứng xác thực về hành vi vi phạm, Bên A có quyền đơn phương tạm khóa tài khoản bác sĩ/CSYT, đình chỉ tiếp nhận hộ mới hoặc chấm dứt Hợp đồng ngay lập tức. Bên vi phạm phải trực tiếp giải quyết và bồi hoàn toàn bộ thiệt hại, chi phí pháp lý hợp lý nếu hành vi vi phạm làm phát sinh khiếu kiện đối với Bên A, đồng thời chịu phạt vi phạm tối đa 08% giá trị phần nghĩa vụ bị vi phạm theo Điều 301 Luật Thương mại số 36/2005/QH11. Đối với sự cố kỹ thuật vận hành thuộc về Bên A, biện pháp khắc phục ưu tiên là sửa lỗi kỹ thuật và khôi phục quyền lợi lịch khám; Bên A không chịu trách nhiệm đối với thiệt hại gián tiếp và (trừ trường hợp pháp luật không cho phép giới hạn) tổng trách nhiệm bồi thường thiệt hại trực tiếp có chứng cứ của Bên A chỉ giới hạn tối đa trong phần phí nền tảng <strong>${input.platformCommissionRate}%</strong> thực nhận từ các hóa đơn liên quan trong kỳ phát sinh sự cố.
    </div>
    <div class="clause-item">
      <strong>8.3. Thông báo và sửa đổi Hợp đồng.</strong> Mọi thông báo chính thức được gửi qua FamiDoc hoặc đầu mối email đã đăng ký. Thông báo liên quan đến tài khoản thụ hưởng, tỷ lệ chia tiền, thời hạn hoặc chấm dứt Hợp đồng phải ở hình thức có thể lưu trữ và xác minh. Mọi sửa đổi Hợp đồng đang có hiệu lực phải được đại diện có thẩm quyền của Hai Bên xác nhận bằng phụ lục/văn bản.
    </div>
    <div class="clause-item">
      <strong>8.4. Giải quyết tranh chấp.</strong> Hai Bên ưu tiên giải quyết mọi tranh chấp thông qua thương lượng, hòa giải. Trường hợp không đạt được thỏa thuận, Bên có quyền có thể yêu cầu Tòa án có thẩm quyền tại Việt Nam giải quyết theo pháp luật Việt Nam.
    </div>
    <div class="clause-item">
      <strong>8.5. Thỏa thuận riêng (nếu có):</strong>
      <div class="additional-terms-box">${escapeHtml(supplementaryTerms)}</div>
    </div>
    <div class="clause-item">
      <strong>8.6. Lưu trữ bản Hợp đồng hoàn tất.</strong> Mỗi Bên có quyền tải xuống bản PDF hoàn chỉnh đã có đủ hai (02) chữ ký điện tử. Khi phát sinh đối chiếu, bản PDF hoàn tất kèm nhật ký ký điện tử lưu trên FamiDoc/Documenso là căn cứ pháp lý chính thức.
    </div>

    <div class="section-title">XÁC NHẬN GIAO KẾT CỦA HAI (02) BÊN</div>
    <div class="signature-grid">
      <div class="signature-card">
        <div class="sig-title">ĐẠI DIỆN BÊN A (NỀN TẢNG FAMIDOC)</div>
        <div class="sig-sub">(Ký điện tử chốt hiệu lực &ndash; Bước 2)</div>
        <div class="sig-space">
          <p style="font-family: monospace; font-size: 2px; color: #ffffff; margin: 0; line-height: 1;">${DOCUMENSO_SIGNATURE_MARKERS.ADMIN}</p>
        </div>
        <div class="sig-note">Họ và tên: ${escapeHtml(platformLegal.representative)}</div>
      </div>
      <div class="signature-card">
        <div class="sig-title">ĐẠI DIỆN BÊN B (CƠ SỞ Y TẾ ĐỐI TÁC)</div>
        <div class="sig-sub">(Ký điện tử xác nhận &ndash; Bước 1)</div>
        <div class="sig-space">
          <p style="font-family: monospace; font-size: 2px; color: #ffffff; margin: 0; line-height: 1;">${DOCUMENSO_SIGNATURE_MARKERS.HEALTHCARE_FACILITY}</p>
        </div>
        <div class="sig-note">Họ và tên: ${escapeHtml(input.facilityRepresentativeName)}</div>
      </div>
    </div>
    <p class="sig-footer-note">
      Nhật ký ký điện tử trên hệ thống Documenso và FamiDoc là một phần không tách rời dùng để đối chiếu bản Hợp đồng hoàn tất.
    </p>`;
}

export function buildB2bStaffingContractHtml(
  input: BuildB2bStaffingContractHtmlInput,
): string {
  const platformLegal = resolvePlatformLegalIdentity(input.admin);
  const createdDateStr = formatDateVi(input.createdAt ?? new Date());
  const startDateStr = formatDateVi(input.startDate);
  const endDateStr = formatDateVi(input.endDate);
  const supplementaryTerms =
    normalizeB2bSupplementaryTerms(input.contractTerms) ||
    'Không có thỏa thuận bổ sung nào khác.';

  const licenseIssuer =
    input.facilityLicenseIssuer?.trim() || 'Bộ Y tế / Sở Y tế có thẩm quyền';
  const licenseDateStr = formatDateVi(input.facilityLicenseDate);
  const facilityHotline = input.facilityHotline?.trim() || input.facilityPhone;

  const headerAndParties = buildB2bHeaderAndPartiesHtml(input, platformLegal, {
    createdDateStr,
    startDateStr,
    endDateStr,
    licenseIssuer,
    licenseDateStr,
    facilityHotline,
  });
  const clausesAndSignatures = buildB2bClausesAndSignaturesHtml(
    input,
    platformLegal,
    startDateStr,
    endDateStr,
    supplementaryTerms,
  );

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>Hợp đồng Nguyên tắc Hợp tác B2B - ${escapeHtml(input.contractNumber)}</title>
${B2B_STAFFING_CONTRACT_STYLES}
</head>
<body>
  <div class="doc-container">
${headerAndParties}

${clausesAndSignatures}
  </div>
</body>
</html>`;
}
