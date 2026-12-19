import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FacilityVerificationStatus } from '@prisma/client';
import type { FacilityLegalSnapshot } from '../utils/facility-legal-snapshot.util';

export class FacilityUserSummaryDto {
  @ApiProperty({ example: 'u1b2c3d4-5678-90ab-cdef-1234567890ab' })
  id!: string;

  @ApiProperty({ example: 'contact@ansinhhospital.vn' })
  email!: string;

  @ApiProperty({ example: '0987654321' })
  phone!: string;

  @ApiProperty({ example: 'Nguyễn Văn Tuấn' })
  fullName!: string;

  @ApiProperty({ example: 'HEALTHCARE_FACILITY' })
  role!: string;

  @ApiProperty({ example: 'ACTIVE' })
  status!: string;
}

export class FacilityResponseDto {
  @ApiPropertyOptional({ nullable: true, description: 'Ảnh đại diện (URL dùng được ngay)' })
  avatarUrl?: string | null;

  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  id!: string;

  @ApiProperty({ example: 'u1b2c3d4-5678-90ab-cdef-1234567890ab' })
  userId!: string;

  @ApiProperty({ example: 'Bệnh viện Đa khoa Quốc tế An Sinh' })
  facilityName!: string;

  @ApiProperty({ example: '01293/BYT-GPHĐ' })
  licenseNumber!: string;

  @ApiProperty({ example: '0102030405' })
  taxCode!: string;

  @ApiProperty({
    example: '123 Giải Phóng, Phường Đồng Tâm, Quận Hai Bà Trưng, Hà Nội',
  })
  address!: string;

  @ApiPropertyOptional({ nullable: true })
  provinceName?: string | null;

  @ApiPropertyOptional({ nullable: true })
  wardName?: string | null;

  @ApiProperty({ example: '19001234' })
  hotline!: string;

  @ApiPropertyOptional({ nullable: true })
  contactEmail?: string | null;

  @ApiProperty({ example: 'Vietcombank' })
  bankName!: string;

  @ApiPropertyOptional({ example: '970436', nullable: true })
  bankBin?: string | null;

  @ApiPropertyOptional({ example: 'VCB', nullable: true })
  bankCode?: string | null;

  @ApiProperty({ example: '0011002233445' })
  bankAccountNumber!: string;

  @ApiProperty({ example: 'CONG TY CO PHAN BENH VIEN AN SINH' })
  bankAccountHolder!: string;

  @ApiProperty({
    enum: FacilityVerificationStatus,
    example: FacilityVerificationStatus.PENDING,
  })
  verificationStatus!: FacilityVerificationStatus;

  @ApiPropertyOptional({ type: () => FacilityUserSummaryDto })
  user?: FacilityUserSummaryDto;

  @ApiPropertyOptional({
    example: 'https://cdn.famidoc.vn/facilities/legal/gphd-ansinh-signed.pdf',
  })
  legalDocumentsUrl?: string | null;

  @ApiPropertyOptional()
  hasLegalDocument?: boolean;

  @ApiPropertyOptional()
  hasOperatingLicense?: boolean;

  @ApiPropertyOptional()
  hasBusinessLicense?: boolean;

  @ApiPropertyOptional()
  licenseIssuer?: string | null;

  @ApiPropertyOptional()
  licenseDate?: Date | null;

  @ApiPropertyOptional()
  legalRejectionReason?: string | null;

  @ApiPropertyOptional({
    description: 'Snapshot hồ sơ pháp lý tại thời điểm bị từ chối gần nhất',
    nullable: true,
  })
  legalRejectedSnapshot?: FacilityLegalSnapshot | null;

  @ApiPropertyOptional({
    description: 'Lý do tạm ngưng hoạt động (từ nhật ký kiểm toán gần nhất khi user bị SUSPENDED)',
    nullable: true,
  })
  suspensionReason?: string | null;

  @ApiPropertyOptional({
    description: 'Thời điểm tạm ngưng hoạt động gần nhất',
    nullable: true,
  })
  suspendedAt?: string | null;

  @ApiPropertyOptional({
    description:
      'Trạng thái vòng đời CSYT (phân loại 5 trạng thái tách SUSPENDED khỏi REJECTED)',
    enum: ['PENDING_LEGAL', 'LEGAL_SUBMITTED', 'ACTIVE', 'REJECTED', 'SUSPENDED'],
  })
  onboardingStatus?:
    | 'PENDING_LEGAL'
    | 'LEGAL_SUBMITTED'
    | 'ACTIVE'
    | 'REJECTED'
    | 'SUSPENDED';

  @ApiPropertyOptional({
    description: 'Mốc thời điểm CSYT nộp (lần gần nhất) hồ sơ pháp lý',
    example: '2026-12-08T02:00:00.000Z',
    nullable: true,
  })
  legalSubmittedAt?: string | null;

  @ApiPropertyOptional({
    description: 'ID hạng cơ sở y tế chuẩn Việt Nam (FK -> facility_tiers.id)',
    nullable: true,
  })
  facilityTierId?: string | null;

  @ApiPropertyOptional({
    description: 'Cấp chuyên môn kỹ thuật theo Luật KBCB 2023 (INITIAL | BASIC | SPECIALIZED)',
    nullable: true,
  })
  technicalLevel?: string | null;

  @ApiPropertyOptional({
    description: 'Chi tiết danh mục hạng cơ sở y tế chuẩn Việt Nam',
    nullable: true,
  })
  facilityTierCatalog?: {
    id: string;
    code: string;
    nameVi: string;
    hospitalGrade: string;
    technicalLevel: string;
    pricingTier: string;
  } | null;

  @ApiPropertyOptional({
    description:
      'Kết quả gửi email khởi tạo khi Admin tạo CSYT mới (SENT/FAILED, chỉ trả ở POST tạo mới)',
    enum: ['SENT', 'FAILED'],
  })
  emailDeliveryStatus?: 'SENT' | 'FAILED';

  @ApiPropertyOptional({
    description:
      'Cơ sở y tế có hợp đồng cung ứng nhân lực B2B đang hiệu lực hay không',
  })
  hasActiveStaffingContract?: boolean;

  @ApiPropertyOptional({
    description:
      'Cơ sở y tế đã từng có hợp đồng B2B đã kích hoạt/hết hạn/chấm dứt hay chưa',
  })
  hasHistoricalStaffingContract?: boolean;

  @ApiPropertyOptional({
    description:
      'Cờ báo hệ thống đã tự động phát hành & gửi hợp đồng B2B ngay sau khi duyệt pháp lý hay chưa',
  })
  autoB2bContractSent?: boolean;

  @ApiPropertyOptional({
    description:
      'Cảnh báo nếu duyệt pháp lý thành công nhưng chưa thể tự động gửi hợp đồng B2B',
  })
  autoB2bContractWarning?: string;

  @ApiProperty({ example: '2026-11-12T07:00:00.000Z' })
  createdAt!: string;

  @ApiProperty({ example: '2026-11-12T07:00:00.000Z' })
  updatedAt!: string;
}

/** Bộ đếm số lượng CSYT theo 5 trạng thái vòng đời (trên toàn bộ bảng, không theo lát cắt trang). */
export class AdminFacilitySummaryCountsDto {
  @ApiProperty({ example: 120 })
  all!: number;

  @ApiProperty({ example: 8 })
  legalSubmitted!: number;

  @ApiProperty({ example: 45 })
  pendingLegal: number;

  @ApiProperty({ example: 55 })
  active: number;

  @ApiProperty({ example: 9 })
  rejected: number;

  @ApiProperty({ example: 3 })
  suspended: number;
}

/** Phân trang server-side cho danh sách CSYT của Admin. */
export class AdminFacilityPaginationDto {
  @ApiProperty({ example: 1 })
  page!: number;

  @ApiProperty({ example: 10 })
  limit!: number;

  @ApiProperty({ example: 120 })
  total!: number;

  @ApiProperty({ example: 12 })
  totalPages!: number;
}

/** Response DTO cho GET /api/v1/admin/facilities (tương thích ngược: items + total giữ nguyên). */
export class AdminFacilityListResponseDto {
  @ApiProperty({ type: () => [FacilityResponseDto] })
  items!: FacilityResponseDto[];

  @ApiProperty({ example: 120 })
  total!: number;

  @ApiProperty({ type: () => AdminFacilitySummaryCountsDto })
  summaryCounts!: AdminFacilitySummaryCountsDto;

  @ApiProperty({ example: '2026-12-08T03:15:00.000Z' })
  fetchedAt!: string;

  @ApiProperty({ type: () => AdminFacilityPaginationDto })
  pagination!: AdminFacilityPaginationDto;
}
