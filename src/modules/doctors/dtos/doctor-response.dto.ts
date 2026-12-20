import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  DoctorClinicalTier,
  DoctorCredentialType,
  DoctorDegree,
  DoctorOnboardingStatus,
} from '@prisma/client';
import type {
  DoctorPriceGroup,
  FacilityTier,
} from '../../pricing-policy/pricing-tiers';

export class DoctorCredentialResponseDto {
  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  id!: string;

  @ApiProperty({
    enum: DoctorCredentialType,
    example: DoctorCredentialType.PRACTICE_LICENSE_CCHN,
  })
  credentialType!: DoctorCredentialType;

  @ApiProperty({ example: 'CCHN-001234/BYT' })
  certificateNumber!: string;

  @ApiProperty({ example: '2020-05-15' })
  issueDate!: Date;

  @ApiProperty({ example: 'Bộ Y tế' })
  issuingAuthority!: string;

  @ApiProperty({ example: 'https://cdn.famidoc.vn/cchn.pdf' })
  fileUrl!: string;

  @ApiPropertyOptional({
    description: 'Danh sách tệp scan của giấy tờ (tối đa 5)',
    type: 'array',
    example: [
      {
        id: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
        fileName: 'cchn-trang-1.jpg',
        mimeType: 'image/jpeg',
        size: 377856,
        uploadedAt: '2026-12-12T08:00:00.000Z',
        fileUrl: '/api/v1/doctors/{id}/credentials/{credentialId}/files/{fileId}',
      },
    ],
  })
  files?: Array<{
    id: string;
    fileName: string;
    mimeType: string;
    size: number;
    uploadedAt: string;
    fileUrl: string;
  }>;

  @ApiProperty({ example: true, description: 'Đã được CSYT thẩm định cấp 1' })
  facilityVerified!: boolean;

  @ApiPropertyOptional({ example: '2026-01-01T00:00:00.000Z', nullable: true })
  facilityVerifiedAt!: Date | null;

  @ApiProperty({
    example: true,
    description: 'Đã được Quản trị viên duyệt cấp 2',
  })
  platformApproved!: boolean;

  @ApiPropertyOptional({ example: '2026-01-01T00:00:00.000Z', nullable: true })
  platformApprovedAt!: Date | null;

  @ApiPropertyOptional({ example: null, nullable: true })
  rejectionReason!: string | null;
}

export class DoctorFacilityResponseDto {
  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  id!: string;

  @ApiProperty({ example: 'Bệnh viện Đa khoa Quốc tế Hoàn Mỹ' })
  facilityName!: string;

  @ApiProperty({ example: 'Số 100 Trần Hưng Đạo, Hà Nội' })
  address!: string;

  @ApiProperty({ example: '1900 8888' })
  hotline!: string;
}

export class DoctorResponseDto {
  @ApiPropertyOptional({ nullable: true, description: 'Ảnh đại diện (URL dùng được ngay)' })
  avatarUrl?: string | null;

  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  id!: string;

  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  userId!: string;

  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  facilityId!: string;

  @ApiPropertyOptional({ example: 'bs.nguyenvanan@famidoc.vn' })
  email?: string;

  @ApiPropertyOptional({ example: '0912345678' })
  phone?: string;

  @ApiProperty({ example: 'BS. CKI Nguyễn Văn An' })
  doctorName!: string;

  @ApiProperty({ example: 'Y học gia đình' })
  specialty!: string;

  @ApiPropertyOptional({ description: 'Danh sách chuyên khoa chuẩn hóa' })
  specialties?: Array<{
    id: string;
    code: string;
    nameVi: string;
    isPrimary: boolean;
  }>;

  @ApiPropertyOptional({ example: 'BS.CKI', nullable: true })
  academicTitle!: string | null;

  @ApiPropertyOptional({ enum: DoctorDegree, nullable: true })
  doctorDegree?: DoctorDegree | null;

  @ApiPropertyOptional({ nullable: true })
  clinicalTierId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  degreeId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  academicTitleId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  clinicalTierObj?: {
    id: string;
    code: string;
    nameVi: string;
    shortName?: string | null;
  } | null;

  @ApiPropertyOptional({ nullable: true })
  degreeObj?: {
    id: string;
    code: string;
    nameVi: string;
    shortName?: string | null;
  } | null;

  @ApiPropertyOptional({ nullable: true })
  academicTitleObj?: {
    id: string;
    code: string;
    nameVi: string;
    shortName?: string | null;
  } | null;

  @ApiPropertyOptional({
    example: 'BASIC',
    description: 'Nhóm trình độ có hiệu lực tính giá (văn bằng đã được nền tảng duyệt)',
  })
  doctorPriceGroup?: DoctorPriceGroup;

  @ApiPropertyOptional({
    example: 'STANDARD_CLINIC',
    description: 'Hạng CSYT có hiệu lực tính giá (đã được Admin xác nhận)',
  })
  facilityTier?: FacilityTier;

  @ApiProperty({ example: 8 })
  experienceYears!: number;

  @ApiPropertyOptional({
    enum: DoctorClinicalTier,
    example: DoctorClinicalTier.STANDARD,
  })
  clinicalTier?: DoctorClinicalTier;

  @ApiPropertyOptional({
    example: 'Chuyên gia Y học gia đình với 8 năm kinh nghiệm.',
    nullable: true,
  })
  bio!: string | null;

  @ApiProperty({ example: 0, description: 'Số hộ gia đình đang phụ trách' })
  activePanelCount!: number;

  @ApiProperty({ example: 30, description: 'Hạn mức tối đa số hộ gia đình' })
  maxPanelCapacity!: number;

  @ApiPropertyOptional({
    example: 2,
    description: 'Tổng số hộ đang ACTIVE và giữ chỗ PENDING_*',
  })
  activeAndHeldCount?: number;

  @ApiPropertyOptional({
    example: 28,
    description: 'Số slot hộ gia đình còn trống',
  })
  remainingSlots?: number;

  @ApiPropertyOptional({
    example: false,
    description: 'Bác sĩ đã kín slot hay chưa',
  })
  isQuotaFull?: boolean;

  @ApiProperty({ example: 5.0, description: 'Điểm đánh giá trung bình' })
  ratingAvg!: number;

  @ApiProperty({ example: 0, description: 'Tổng số lượt đánh giá' })
  totalReviews!: number;

  @ApiProperty({
    enum: DoctorOnboardingStatus,
    example: DoctorOnboardingStatus.PENDING_SUBMISSION,
  })
  onboardingStatus!: DoctorOnboardingStatus;

  @ApiPropertyOptional({
    example: true,
    description: 'Bác sĩ có đang tiếp nhận hợp đồng mới hay không',
  })
  acceptingNewContracts?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Lý do tạm ngừng tiếp nhận hợp đồng mới (nếu có)',
  })
  unavailableReason?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Thời điểm bắt đầu tạm ngừng tiếp nhận hợp đồng mới',
  })
  unavailableSince?: Date | null;

  @ApiPropertyOptional({
    example: 0,
    description:
      'Số hợp đồng đang chờ ký/thanh toán/kích hoạt (PENDING_SIGNATURES, PENDING_PAYMENT, PENDING_ACTIVATION)',
  })
  pendingContractCount?: number;

  @ApiPropertyOptional({ nullable: true })
  rejectionReason?: string | null;

  @ApiPropertyOptional({ nullable: true })
  credentialsSubmittedAt?: Date | null;

  @ApiProperty({ example: '2026-01-01T00:00:00.000Z' })
  createdAt!: Date;

  @ApiProperty({ example: '2026-01-01T00:00:00.000Z' })
  updatedAt!: Date;

  @ApiPropertyOptional({ type: DoctorFacilityResponseDto })
  facility?: DoctorFacilityResponseDto;

  @ApiPropertyOptional({ type: [DoctorCredentialResponseDto] })
  credentials?: DoctorCredentialResponseDto[];

  @ApiPropertyOptional({
    example: true,
    description:
      'Trạng thái gửi email thông tin đăng nhập khi khởi tạo bác sĩ đơn lẻ',
  })
  mailSent?: boolean;

  @ApiPropertyOptional({
    example:
      'Tài khoản đã được tạo nhưng gửi email thông tin đăng nhập thất bại',
    description: 'Cảnh báo nếu gửi email thông tin đăng nhập thất bại',
  })
  mailWarning?: string;
}
