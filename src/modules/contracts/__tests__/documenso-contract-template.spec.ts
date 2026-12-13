import {
  DOCUMENSO_FIELD_NAMES,
  DOCUMENSO_PARALLEL_ROLES_AFTER_FAMILY,
  DOCUMENSO_RECIPIENT_ROLES,
  DOCUMENSO_SIGNATURE_MARKERS,
  loadMasterContractTemplateHtml,
} from '../templates/documenso-contract-template.schema';
import {
  buildDocumensoContractFieldValues,
  buildDocumensoContractHtml,
  escapeHtml,
  formatVndInWords,
  validateRealPartyContractData,
} from '../templates/build-documenso-contract-html';
import type { BuildDocumensoContractHtmlInput } from '../templates/build-documenso-contract-html';

describe('Documenso Four-Party Master Contract Template (VN Legal Standard)', () => {
  const html = loadMasterContractTemplateHtml();

  it('nạp được file HTML mẫu và chứa đầy đủ thông tin 4 bên đúng quy ước A/B/C/D', () => {
    expect(html).toContain('CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM');
    expect(html).toContain('BÊN A: ĐẠI DIỆN HỘ GIA ĐÌNH');
    expect(html).toContain('BÊN B: CƠ SỞ KHÁM BỆNH, CHỮA BỆNH');
    expect(html).toContain('BÊN C: BÁC SĨ GIA ĐÌNH PHỤ TRÁCH');
    expect(html).toContain('BÊN D: ĐƠN VỊ VẬN HÀNH NỀN TẢNG FAMIDOC');
  });

  it('khai báo đầy đủ căn cứ pháp luật Việt Nam bắt buộc cho hợp đồng y tế điện tử 4 bên', () => {
    expect(html).toContain('91/2015/QH13');
    expect(html).toContain('19/2023/QH15');
    expect(html).toContain('15/2023/QH15');
    expect(html).toContain('96/2023/NĐ-CP');
    expect(html).toContain('21/2019/TT-BYT');
    expect(html).toContain('32/2023/TT-BYT');
    expect(html).toContain('26/2025/TT-BYT');
    expect(html).toContain('20/2023/QH15');
    expect(html).toContain('91/2025/QH15');
    expect(html).toContain('356/2025/NĐ-CP');
  });

  it('không còn thẻ text-field hay signature-field của DocuSeal', () => {
    expect(html).not.toContain('<text-field');
    expect(html).not.toContain('</text-field>');
    expect(html).not.toContain('<signature-field');
    expect(html).not.toContain('</signature-field>');
  });

  it('chứa đầy đủ các placeholder mới và không còn ........ hay <!-- NEW_FIELD: -->', () => {
    expect(DOCUMENSO_FIELD_NAMES).not.toContain('party_a_id_number');
    expect(html).not.toContain('{{party_a_id_number}}');
    expect(html).not.toContain('<!-- NEW_FIELD:');
    expect(html).not.toContain('........');
    const requiredTemplateFields = [
      'contract_number',
      'created_date_vi',
      'party_a_name',
      'party_a_citizen_id',
      'party_a_registration_role',
      'care_group_name',
      'party_a_address',
      'party_a_phone',
      'party_a_email',
      'on_site_contact_summary',
      'beneficiary_members_summary',
      'party_b_facility_name',
      'party_b_license_number',
      'party_b_license_issuer',
      'party_b_license_date',
      'party_b_tax_code',
      'party_b_address',
      'party_b_representative',
      'party_b_contact',
      'party_c_doctor_name',
      'party_c_academic_title_degree',
      'party_c_clinical_tier',
      'party_c_license_number',
      'party_c_specialty',
      'party_c_contact',
      'party_d_company_name',
      'party_d_tax_code',
      'party_d_address',
      'party_d_representative',
      'party_d_contact',
      'package_name',
      'package_code',
      'billing_cycle_label',
      'duration_months',
      'duration_days',
      'home_visits_quota',
      'telehealth_quota_label',
      'member_count',
      'included_members',
      'max_members',
      'base_price_vnd',
      'extra_members',
      'extra_member_unit_price_vnd',
      'extra_member_total_vnd',
      'extra_home_visit_unit_price_vnd',
      'tier_surcharge_summary',
      'tier_surcharge_total_vnd',
      'total_price_vnd',
      'total_price_words',
      'payment_window_hours',
      'additional_terms',
    ];
    for (const fieldName of requiredTemplateFields) {
      expect(html).toContain(`{{${fieldName}}}`);
    }
  });

  it('bố cục đánh số phân cấp dùng div.clause-item kèm break-inside: avoid', () => {
    expect(html).not.toContain('clause-list');
    expect(html).not.toContain('<ul class="clause-');
    expect(html).toContain('class="clause-item"');
    expect(html).toContain('class="clause-item sub"');
    expect(html).toContain('break-inside: avoid');
    expect(html).toContain('<strong>1.1.');
    expect(html).toContain('<strong>1.2.');
    expect(html).toContain('<strong>2.1.');
    expect(html).toContain('<strong>2.2.');
    expect(html).toContain('<strong>2.3.');
  });

  it('đủ 4 marker chữ ký ASCII [[SIG_*]] xuất hiện đúng 1 lần với styling vô hình', () => {
    for (const role of DOCUMENSO_RECIPIENT_ROLES) {
      const marker = DOCUMENSO_SIGNATURE_MARKERS[role];
      const matches = html.split(marker).length - 1;
      expect(matches).toBe(1);
    }
    expect(html).toContain(
      'font-family: monospace; font-size: 2px; color: #ffffff;',
    );
  });

  it('bảng chữ ký 2x2 có chiều cao khoảng trống vùng ký chuẩn (106px) và ghi chú nhật ký Documenso', () => {
    expect(html).toContain('table.signature-table');
    expect(html).toContain('height: 106px');
    expect(html).toContain('class="sig-space"');
    expect(html).toContain(
      'Nhật ký ký điện tử trên hệ thống Documenso và FamiDoc là một phần không tách rời',
    );
  });

  it('Điều 1.1 dùng quy tắc ngày bắt đầu/kết thúc theo kích hoạt ACTIVE (Option A) và Điều 1.2 hỗ trợ nhiều hợp đồng theo nhóm chăm sóc', () => {
    expect(html).toContain(
      'Kể từ thời điểm Hợp đồng được kích hoạt (ACTIVE) sau khi đủ 04 chữ ký và thanh toán hợp lệ',
    );
    expect(html).toContain(
      'Sau đủ {{duration_months}} tháng ({{duration_days}} ngày) kể từ ngày kích hoạt (theo giờ Việt Nam)',
    );
    expect(html).not.toContain(
      'Mỗi hộ gia đình chỉ có duy nhất một (01) Hợp đồng',
    );
    expect(html).toContain(
      'Mỗi hộ gia đình có thể đăng ký và duy trì nhiều Hợp đồng chăm sóc sức khỏe gia đình độc lập',
    );
  });

  it('Điều 2–9 bao quát quy trình thanh toán VietQR/SePay, chống giao dịch ngoài hệ thống, phụ lục, bảo vệ dữ liệu và ký Documenso', () => {
    expect(html).toContain('ĐIỀU 2: GIÁ GÓI, THANH TOÁN VÀ KÍCH HOẠT');
    expect(html).toContain('ĐIỀU 3: LỊCH KHÁM, HỒ SƠ Y KHOA VÀ GIỚI HẠN PHẠM VI DỊCH VỤ');
    expect(html).toContain('ĐIỀU 4: PHỤ LỤC, NÂNG CẤP VÀ GIA HẠN');
    expect(html).toContain('ĐIỀU 5: QUYỀN VÀ NGHĨA VỤ CỦA CÁC BÊN');
    expect(html).toContain('ĐIỀU 6: BẢO VỆ DỮ LIỆU CÁ NHÂN VÀ HỒ SƠ SỨC KHỎE');
    expect(html).toContain('ĐIỀU 7: THỜI HẠN, CHẤM DỨT VÀ XỬ LÝ TÀI CHÍNH NGOÀI HỆ THỐNG');
    expect(html).toContain('ĐIỀU 8: HỖ TRỢ, KHIẾU NẠI VÀ GIẢI QUYẾT TRANH CHẤP');
    expect(html).toContain('ĐIỀU 9: KÝ ĐIỆN TỬ, THÔNG BÁO VÀ ĐIỀU KHOẢN THI HÀNH');
    expect(html).not.toContain('ĐIỀU 10');
    expect(html).not.toContain('ĐIỀU 11');
  });

  it('bảng giá hiển thị rõ giá gốc, phụ phí vượt mức, phụ thu cấp bậc bác sĩ và tổng bằng chữ', () => {
    expect(html).toContain('{{base_price_vnd}} VNĐ');
    expect(html).toContain('{{extra_member_total_vnd}} VNĐ');
    expect(html).toContain('{{tier_surcharge_summary}}');
    expect(html).toContain('{{tier_surcharge_total_vnd}} VNĐ');
    expect(html).toContain('{{total_price_vnd}} VNĐ');
    expect(html).toContain('{{total_price_words}}');
  });

  it('phần mở đầu hiển thị tiêu đề hợp đồng, số hợp đồng và căn cứ pháp lý đúng thứ tự', () => {
    const titleIdx = html.indexOf(
      'HỢP ĐỒNG DỊCH VỤ CHĂM SÓC SỨC KHỎE GIA ĐÌNH',
    );
    const contractNoIdx = html.indexOf('Số: {{contract_number}}/HĐDV-FAMIDOC');
    const legalBasisIdx = html.indexOf('class="legal-basis"');
    expect(titleIdx).toBeGreaterThan(-1);
    expect(contractNoIdx).toBeGreaterThan(titleIdx);
    expect(legalBasisIdx).toBeGreaterThan(contractNoIdx);
  });

  it('tham chiếu điều 9 dùng tên "Documenso" thay "DocuSeal"', () => {
    expect(html).toContain('Documenso');
    expect(html.toLowerCase()).not.toContain('docuseal');
  });

  it('không còn tham chiếu "docuseal" (case-insensitive) trong template', () => {
    expect(html.toLowerCase()).not.toContain('docuseal');
  });

  it('escapeHtml mã hóa đúng các ký tự đặc biệt HTML/XML', () => {
    expect(escapeHtml('<script>alert("xss")</script>')).toBe(
      '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;',
    );
    expect(escapeHtml('A & B')).toBe('A &amp; B');
    expect(escapeHtml("O'Reilly")).toBe('O&#039;Reilly');
  });

  it('buildDocumensoContractHtml tạo ra chuỗi HTML chứa đầy đủ giá trị tiếng Việt và 4 marker chữ ký', () => {
    const htmlOutput = buildDocumensoContractHtml({
      contractNumber: 'FD-2026-00001',
      createdAt: new Date('2026-06-15'),
      durationMonths: 12,
      pkg: {
        packageName: 'Gói Chăm sóc Sức khỏe Toàn diện',
        lineageCode: 'PACK-001',
        includedMembers: 3,
        periodicVisitsQuota: 8,
        telehealthQuota: 12,
        description: 'Khám tại nhà + telemedicine',
      },
      pricing: {
        basePriceVnd: 12000000,
        additionalMemberTotalVnd: 3000000,
        additionalMemberUnitPriceVnd: 1500000,
        totalPriceVnd: 15000000,
      },
      memberCount: 5,
      family: {
        familyCode: 'HU-DINH-01',
        address: '123 Nguyễn Huệ, Quận 1, TP.HCM',
        representativeUser: {
          fullName: 'Nguyễn Văn An',
          email: 'an.nguyen@example.com',
          phone: '0901234567',
          citizenId: '060234567890',
        },
      },
      facility: {
        facilityName: 'Trung tâm Y tế Quận 1',
        licenseNumber: '48/GPHĐ-BYT',
        address: '45 Lê Lợi, Quận 1, TP.HCM',
        phone: '02838223344',
        email: 'contact@ytedanh1.vn',
        representativeName: 'GS. BS. Trần Văn Bảo',
        user: {
          fullName: 'GS. BS. Trần Văn Bảo',
          email: 'bao.tv@ytedanh1.vn',
          phone: '0908765432',
        },
      },
      doctor: {
        doctorName: 'BS. Lê Thị Mai',
        licenseNumber: '12345-GCN-BYT',
        specialty: 'Nội tổng quát',
        user: {
          fullName: 'BS. Lê Thị Mai',
          email: 'mai.ls@famidoc.online',
          phone: '0912345678',
        },
      },
      admin: {
        fullName: 'Ban Quản trị FamiDoc',
        email: 'admin@famidoc.online',
      },
      additionalTerms: 'Bên B ưu tiên lịch hẹn vào buổi sáng.',
    });

    // Kiểm tra giá trị tiếng Việt không bị escape sai
    expect(htmlOutput).toContain('Nguyễn Văn An');
    expect(htmlOutput).toContain('Trung tâm Y tế Quận 1');
    expect(htmlOutput).toContain('123 Nguyễn Huệ, Quận 1, TP.HCM');
    expect(htmlOutput).toContain('Gói Chăm sóc Sức khỏe Toàn diện');

    // Kiểm tra marker chữ ký vẫn giữ nguyên (escape áp dụng cho giá trị trường, không phải marker)
    expect(htmlOutput).toContain('[[SIG_FAMILY_REP]]');
    expect(htmlOutput).toContain('[[SIG_HEALTHCARE_FACILITY]]');
    expect(htmlOutput).toContain('[[SIG_ASSIGNED_DOCTOR]]');
    expect(htmlOutput).toContain('[[SIG_ADMIN]]');

    // Không còn tag text-field hay signature-field
    expect(htmlOutput).not.toContain('<text-field');
    expect(htmlOutput).not.toContain('<signature-field');

    // Placeholder đã được thay thế (không còn {{field_name}} nào nữa)
    for (const fieldName of DOCUMENSO_FIELD_NAMES) {
      expect(htmlOutput).not.toContain(`{{${fieldName}}}`);
    }

    // Không có nội dung docuseal trong output
    expect(htmlOutput.toLowerCase()).not.toContain('docuseal');
  });

  it('XSS: escape đúng khi additionalTerms chứa script tag độc hại', () => {
    const htmlOutput = buildDocumensoContractHtml({
      contractNumber: 'FD-TEST-XSS',
      createdAt: new Date(),
      durationMonths: 3,
      pkg: {
        packageName: 'Gói cơ bản',
        lineageCode: 'PKG-BASIC',
        includedMembers: 1,
        periodicVisitsQuota: 2,
        telehealthQuota: 4,
      },
      pricing: {
        basePriceVnd: 3000000,
        additionalMemberTotalVnd: 0,
        totalPriceVnd: 3000000,
      },
      memberCount: 1,
      family: {
        address: 'Hà Nội',
        representativeUser: {
          fullName: 'Trần Minh Đức',
          email: 'duc@test.com',
          phone: '0987654321',
        },
      },
      facility: {
        facilityName: 'BV Bạch Mai',
        licenseNumber: '123/GPHĐ',
        address: 'Hà Nội',
        representativeName: 'TS. BS. Phạm Hùng',
      },
      additionalTerms: '<script>alert("XSS attack")</script>',
    });

    // Script tag đã được escape → không thể execute
    expect(htmlOutput).toContain(
      '&lt;script&gt;alert(&quot;XSS attack&quot;)&lt;/script&gt;',
    );
    expect(htmlOutput).not.toContain('<script>alert("XSS attack")</script>');
  });

  it('DOCUMENSO_SUBMITTER_ROLES gồm đủ 4 vai trò ký chuẩn', () => {
    expect(DOCUMENSO_RECIPIENT_ROLES).toEqual([
      'FAMILY_REP',
      'HEALTHCARE_FACILITY',
      'ASSIGNED_DOCTOR',
      'ADMIN',
    ]);
  });

  it('DOCUMENSO_PARALLEL_ROLES_AFTER_FAMILY bỏ qua FAMILY_REP, chỉ giữ 3 bên còn lại', () => {
    expect(DOCUMENSO_PARALLEL_ROLES_AFTER_FAMILY).toEqual([
      'HEALTHCARE_FACILITY',
      'ASSIGNED_DOCTOR',
      'ADMIN',
    ]);
  });

  // ===== Task 2.2: nạp dữ liệu thật Bên B/C/D và guard chặn dữ liệu demo =====

  const buildMinimalContractInput = (
    overrides: Partial<BuildDocumensoContractHtmlInput> = {},
  ): BuildDocumensoContractHtmlInput => ({
    contractNumber: 'FD-2026-00002',
    createdAt: new Date('2026-06-15'),
    durationMonths: 12,
    pkg: {
      packageName: 'Gói Chăm sóc Sức khỏe Toàn diện',
      lineageCode: 'PACK-001',
      includedMembers: 3,
      periodicVisitsQuota: 8,
      telehealthQuota: 12,
    },
    pricing: {
      basePriceVnd: 12000000,
      additionalMemberTotalVnd: 3000000,
      additionalMemberUnitPriceVnd: 1500000,
      totalPriceVnd: 15000000,
    },
    memberCount: 5,
    family: {
      familyCode: 'HU-DINH-01',
      address: '123 Nguyễn Huệ, Quận 1, TP.HCM',
      representativeUser: {
        fullName: 'Nguyễn Văn An',
        email: 'an.nguyen@example.com',
        phone: '0901234567',
      },
    },
    facility: {
      facilityName: 'Trung tâm Y tế Quận 1',
      licenseNumber: '48/GPHĐ-BYT',
      address: '45 Lê Lợi, Quận 1, TP.HCM',
      user: {
        fullName: 'GS. BS. Trần Văn Bảo',
        email: 'bao.tv@ytedanh1.vn',
        phone: '0908765432',
      },
    },
    ...overrides,
  });

  it('điền số CCHN của Bên C từ DoctorCredential (PRACTICE_LICENSE_CCHN) khi doctor.licenseNumber trống', () => {
    const values = buildDocumensoContractFieldValues(
      buildMinimalContractInput({
        doctor: {
          doctorName: 'BS. Lê Thị Mai',
          specialty: 'Y học gia đình',
          credentials: [
            {
              certificateNumber: 'CCHN-12345-GCN-BYT',
              credentialType: 'PRACTICE_LICENSE_CCHN',
            },
          ],
          user: { fullName: 'BS. Lê Thị Mai', email: 'mai.ls@famidoc.online' },
        },
      }),
    );
    expect(values.party_c_license_number).toBe('CCHN-12345-GCN-BYT');
  });

  it('điền liên hệ Bên B ưu tiên hotline của cơ sở y tế', () => {
    const values = buildDocumensoContractFieldValues(
      buildMinimalContractInput({
        facility: {
          facilityName: 'Trung tâm Y tế Quận 1',
          hotline: '18006969',
          phone: '02838223344',
          email: 'contact@ytedanh1.vn',
          user: {
            fullName: 'GS. BS. Trần Văn Bảo',
            email: 'bao.tv@ytedanh1.vn',
            phone: '0908765432',
          },
        },
      }),
    );
    expect(values.party_b_contact).toContain('18006969');
    // hotline được ưu tiên, thay cho số phone/phone của user
    expect(values.party_b_contact.split(' | ')[0]).toBe('18006969');
    expect(values.party_b_contact).not.toContain('02838223344');
  });

  it('đọc thông tin pháp nhân Bên D từ biến môi trường FAMIDOC_LEGAL_*', () => {
    const prev = { ...process.env };
    try {
      process.env.FAMIDOC_LEGAL_COMPANY_NAME =
        'Công ty Cổ phần FamiDoc Việt Nam';
      process.env.FAMIDOC_LEGAL_TAX_CODE = '0312345678';
      process.env.FAMIDOC_LEGAL_ADDRESS = '12 Đường ABC, Quận 1, TP.HCM';
      process.env.FAMIDOC_LEGAL_REPRESENTATIVE = 'Nguyễn Văn Pháp';
      process.env.FAMIDOC_LEGAL_SUPPORT_CONTACT = 'hotro@famidoc.vn';

      const values = buildDocumensoContractFieldValues(
        buildMinimalContractInput(),
      );
      expect(values.party_d_company_name).toBe(
        'Công ty Cổ phần FamiDoc Việt Nam',
      );
      expect(values.party_d_tax_code).toBe('0312345678');
      expect(values.party_d_address).toBe('12 Đường ABC, Quận 1, TP.HCM');
      expect(values.party_d_representative).toBe('Nguyễn Văn Pháp');
      expect(values.party_d_contact).toBe('hotro@famidoc.vn');
    } finally {
      process.env = prev;
    }
  });

  it('validateRealPartyContractData chấp nhận dữ liệu 4 bên hợp lệ (không DEMO / .invalid)', () => {
    const values = buildDocumensoContractFieldValues(
      buildMinimalContractInput(),
    );
    const result = validateRealPartyContractData(values);
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('validateRealPartyContractData phát hiện dữ liệu DEMO ở thông tin các bên', () => {
    const values = buildDocumensoContractFieldValues(
      buildMinimalContractInput({
        admin: {
          fullName: 'DEMO - Quản trị viên',
          email: 'admin@famidoc.online',
        },
      }),
    );
    const result = validateRealPartyContractData(values);
    expect(result.valid).toBe(false);
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.issues.join(' | ')).toContain('Bên D');
    expect(result.issues.join(' | ')).toContain('DEMO');
  });

  it('validateRealPartyContractData phát hiện email tên miền .invalid ở thông tin các bên và recipients', () => {
    const values = buildDocumensoContractFieldValues(
      buildMinimalContractInput({
        family: {
          familyCode: 'HU-DINH-01',
          address: '123 Nguyễn Huệ, Quận 1, TP.HCM',
          representativeUser: {
            fullName: 'Nguyễn Văn An',
            email: 'an.nguyen@famidoc.invalid',
            phone: '0901234567',
          },
        },
      }),
    );
    const result = validateRealPartyContractData(values, [
      {
        role: 'ADMIN',
        name: 'Ban Quản trị FamiDoc',
        email: 'admin@demo.famidoc.invalid',
      },
    ]);
    expect(result.valid).toBe(false);
    expect(result.issues.join(' | ')).toContain('Bên A');
    expect(result.issues.join(' | ')).toContain('.invalid');
    expect(result.issues.join(' | ')).toContain('Người ký ADMIN');
  });

  it('chuỗi mô tả quyền lợi đã Việt hóa (tư vấn khám chữa bệnh từ xa)', () => {
    const values = buildDocumensoContractFieldValues(
      buildMinimalContractInput(),
    );
    expect(values.package_entitlements_summary).toContain(
      'lượt khám, theo dõi tại nhà',
    );
    expect(values.package_entitlements_summary).toContain(
      'tư vấn khám chữa bệnh từ xa (telemedicine)',
    );
  });

  it('hiển thị vai trò đăng ký hộ của Bên A, nhóm chăm sóc, địa chỉ khám, đầu mối tại điểm khám và danh sách thụ hưởng', () => {
    const htmlOutput = buildDocumensoContractHtml(
      buildMinimalContractInput({
        careGroupName: 'Bố mẹ Q.3',
        isProxyRegistration: true,
        homeVisitAddress: '45 Nguyễn Đình Chiểu, Quận 3, TP.HCM',
        onSiteContactName: 'Nguyễn Văn Bố',
        onSiteContactPhone: '0912345678',
        onSiteContactRelation: 'Bố',
        beneficiaryMembers: [
          { fullName: 'Nguyễn Văn Bố', relationshipToHead: 'FATHER' },
          { fullName: 'Trần Thị Mẹ', relationshipToHead: 'MOTHER' },
        ],
      }),
    );
    expect(htmlOutput).toContain('Đăng ký hộ cho người thân');
    expect(htmlOutput).toContain('Bố mẹ Q.3');
    expect(htmlOutput).toContain('45 Nguyễn Đình Chiểu, Quận 3, TP.HCM');
    expect(htmlOutput).toContain('Nguyễn Văn Bố (Bố) — SĐT: 0912345678');
    expect(htmlOutput).toContain('1. Nguyễn Văn Bố (Bố); 2. Trần Thị Mẹ (Mẹ)');
  });

  it('formatVndInWords chuyển đổi chính xác số tiền VNĐ sang chữ tiếng Việt', () => {
    expect(formatVndInWords(0)).toBe('Không đồng');
    expect(formatVndInWords(500000)).toBe('Năm trăm nghìn đồng');
    expect(formatVndInWords(2500000)).toBe('Hai triệu năm trăm nghìn đồng');
    expect(formatVndInWords(15000000)).toBe('Mười lăm triệu đồng');
    expect(formatVndInWords(1005000)).toBe('Một triệu không trăm linh năm nghìn đồng');
    expect(formatVndInWords(1000000000)).toBe('Một tỷ đồng');
  });

  it('điền đầy đủ 12 trường mới khi dữ liệu Prisma đầy đủ và không còn {{...}} hay ........', () => {
    const htmlOutput = buildDocumensoContractHtml(
      buildMinimalContractInput({
        pkg: {
          packageName: 'Gói Gia Đình Cao Cấp',
          lineageCode: 'FAM-VIP',
          includedMembers: 4,
          maxMembers: 6,
          periodicVisitsQuota: 12,
          telehealthQuota: 0,
          videoQuotaPolicy: 'CONTRACT',
          homeVisitUnitPrice: 450000,
        },
        family: {
          familyCode: 'FAM-99',
          address: '10 Lê Duẩn, Q.1, TP.HCM',
          representativeUser: {
            fullName: 'Nguyễn Văn An',
            email: 'an.nguyen@example.com',
            phone: '0901234567',
            citizenId: '079090001234',
          },
        },
        facility: {
          facilityName: 'Phòng khám Đa khoa Tâm An',
          licenseNumber: '1234/HCM-GPHĐ',
          licenseIssuer: 'Sở Y tế TP.HCM',
          licenseDate: new Date('2023-05-10'),
          taxCode: '0309988776',
          address: '88 Hai Bà Trưng, Q.1, TP.HCM',
          representativeName: 'BS. Nguyễn Minh Tâm',
        },
        doctor: {
          doctorName: 'PGS. TS. Trần Quốc Tuấn',
          academicTitle: 'Phó Giáo sư',
          doctorDegree: 'TS',
          clinicalTier: 'SENIOR',
          licenseNumber: '009876/BYT-CCHN',
          specialty: 'Y học gia đình',
        },
      }),
    );

    expect(htmlOutput).toContain('079090001234');
    expect(htmlOutput).toContain('Sở Y tế TP.HCM');
    expect(htmlOutput).toContain('10/05/2023');
    expect(htmlOutput).toContain('0309988776');
    expect(htmlOutput).toContain('Phó Giáo sư / Tiến sĩ Y khoa');
    expect(htmlOutput).toContain('Bác sĩ cao cấp (Senior)');
    expect(htmlOutput).toContain('Không giới hạn lượt tư vấn từ xa (Video)');
    expect(htmlOutput).toContain('Tối đa cho phép: 6 suất');
    expect(htmlOutput).toContain('450.000 VNĐ / lượt');
    expect(htmlOutput).toContain('Mười lăm triệu đồng');
    expect(htmlOutput).not.toMatch(/\{\{[^}]+\}\}/);
    expect(htmlOutput).not.toMatch(/\.\.\.\.\.\./);
  });

  it('fallback an toàn khi các trường mới bị null và validateRealPartyContractData không chặn bản ghi cũ', () => {
    const input = buildMinimalContractInput({
      pkg: {
        packageName: 'Gói Tiêu Chuẩn',
        lineageCode: 'FAM-STD',
        includedMembers: 3,
        maxMembers: null,
        periodicVisitsQuota: 4,
        telehealthQuota: 6,
        videoQuotaPolicy: null,
        homeVisitUnitPrice: null,
      },
      family: {
        familyCode: 'FAM-LEGACY',
        address: 'Hà Nội',
        representativeUser: {
          fullName: 'Trần Văn Bình',
          email: 'binh@example.com',
          phone: '0911223344',
          citizenId: null,
        },
      },
      facility: {
        facilityName: 'Phòng khám Bình An',
        licenseNumber: '999/BYT',
        licenseIssuer: null,
        licenseDate: null,
        taxCode: null,
        address: 'Hà Nội',
        representativeName: 'BS. Lê Văn C',
      },
      doctor: null,
    });

    const values = buildDocumensoContractFieldValues(input);
    expect(values.party_a_citizen_id).toBe('Chưa cập nhật');
    expect(values.party_b_license_issuer).toBe('Bộ Y tế / Sở Y tế có thẩm quyền');
    expect(values.party_b_license_date).toBe('Chưa cập nhật');
    expect(values.party_b_tax_code).toBe('Chưa cập nhật');
    expect(values.extra_home_visit_unit_price_vnd).toBe('Theo bảng giá niêm yết');

    const validation = validateRealPartyContractData(values);
    expect(validation.valid).toBe(true);

    const htmlOutput = buildDocumensoContractHtml(input);
    expect(htmlOutput).not.toMatch(/\{\{[^}]+\}\}/);
    expect(htmlOutput).not.toMatch(/\.\.\.\.\.\./);
  });
});
