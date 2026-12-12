import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const ALLOWED_SPECIAL_CONDITIONS = [
  'BEDRIDDEN',
  'PALLIATIVE_CARE',
  'ACTIVE_CANCER_DIALYSIS',
  'HIGH_RISK_PREGNANCY',
  'MEDICAL_DEVICE_SUPPORT',
  'RECENT_SURGERY_RECOVERY',
  'ROUTINE_PREVENTIVE',
] as const;

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class MemberHealthDeclarationDto {
  @ApiProperty({
    description: 'UUID của thành viên gia đình',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsUUID('4')
  @IsNotEmpty()
  patientId!: string;

  @ApiPropertyOptional({
    description: 'Xác nhận thành viên hiện không có bệnh mạn tính / bệnh nền',
  })
  @IsOptional()
  @IsBoolean()
  noKnownChronicConditions?: boolean;

  @ApiPropertyOptional({
    description: 'Xác nhận thành viên hiện chưa ghi nhận tiền sử dị ứng',
  })
  @IsOptional()
  @IsBoolean()
  noKnownAllergies?: boolean;
}

export class HouseholdHealthScreeningDto {
  @ApiPropertyOptional({
    type: [String],
    description:
      'Cờ tình trạng đặc biệt cấp hộ (ví dụ: BEDRIDDEN, PALLIATIVE_CARE, ACTIVE_CANCER_DIALYSIS, HIGH_RISK_PREGNANCY, MEDICAL_DEVICE_SUPPORT, ROUTINE_PREVENTIVE)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(15)
  @ArrayUnique()
  @IsString({ each: true })
  @IsIn(ALLOWED_SPECIAL_CONDITIONS, {
    each: true,
    message: 'Cờ tình trạng đặc biệt không hợp lệ',
  })
  @MaxLength(120, { each: true })
  specialConditions?: string[];

  @ApiPropertyOptional({
    description: 'Mục tiêu chăm sóc chính của gia đình',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1500)
  careGoals?: string;

  @ApiPropertyOptional({
    description: 'Ghi chú lâm sàng bổ sung cho bác sĩ trước khi tiếp nhận',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1500)
  additionalNotes?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Nhóm đối tượng tuổi trong hộ gia đình',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  ageGroups?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Nhóm nhu cầu chăm sóc / bệnh nền chính của hộ',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  careCategories?: string[];
}

export class CreateMedicalContractDto {
  @ApiProperty({
    description: 'ID gói dịch vụ chăm sóc sức khỏe',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsUUID('4')
  @IsNotEmpty()
  packageId!: string;

  @ApiPropertyOptional({
    description:
      'ID cơ sở y tế đảm trách (tùy chọn khi đã chọn bác sĩ; máy chủ tự suy ra từ doctor.facilityId)',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsUUID('4')
  @IsOptional()
  facilityId?: string;

  @ApiPropertyOptional({
    description: 'ID bác sĩ gia đình phân công',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsUUID('4')
  @IsOptional()
  doctorId?: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Danh sách ID thành viên gia đình tham gia gói (bắt buộc đúng bằng memberCount cho hợp đồng mới)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  patientIds?: string[];

  @ApiPropertyOptional({
    type: [MemberHealthDeclarationDto],
    description:
      'Xác nhận trạng thái bệnh nền và dị ứng cho từng thành viên trong patientIds',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => MemberHealthDeclarationDto)
  memberHealthDeclarations?: MemberHealthDeclarationDto[];

  @ApiPropertyOptional({
    type: HouseholdHealthScreeningDto,
    description:
      'Phiếu sàng lọc lâm sàng cấp hộ gia đình gửi bác sĩ đánh giá trước khi tiếp nhận',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => HouseholdHealthScreeningDto)
  householdHealthScreening?: HouseholdHealthScreeningDto;

  @ApiPropertyOptional({
    description:
      'ID hộ gia đình (bắt buộc nếu Admin tạo, tự động lấy nếu đại diện gia đình tạo)',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsUUID('4')
  @IsOptional()
  familyId?: string;

  @ApiPropertyOptional({
    description: 'Số lượng suất thành viên đăng ký cho hợp đồng',
    default: 1,
  })
  @IsInt()
  @Min(1)
  @Max(20)
  @IsOptional()
  memberCount?: number;

  @ApiPropertyOptional({
    description:
      'Điều khoản bổ sung hoặc thỏa thuận đặc thù cho hợp đồng (nếu có)',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(2000)
  additionalTerms?: string;

  @ApiPropertyOptional({
    description:
      'ID hợp đồng nháp chưa thanh toán cần hủy nguyên tử trước khi tạo hợp đồng mới (thay đổi gói hoặc số thành viên)',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsUUID('4')
  @IsOptional()
  replaceContractId?: string;

  @ApiPropertyOptional({
    description:
      'ID phiên gợi ý bác sĩ tự động (Track B) đã khớp thành công để xác nhận tạo hợp đồng',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsUUID('4')
  @IsOptional()
  matchingSessionId?: string;

  @ApiPropertyOptional({
    description:
      'ID yêu cầu hàng chờ điều phối Admin đã được gán bác sĩ (status = ASSIGNED)',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsUUID('4')
  @IsOptional()
  queueRequestId?: string;

  @ApiPropertyOptional({
    description:
      'Địa chỉ thăm khám tại nhà của hộ gia đình (tùy chọn, có thể bổ sung sau)',
    example: 'Số 12, Phố ABC, Quận XYZ, Hà Nội',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  homeVisitAddress?: string;

  @ApiPropertyOptional({
    description: 'Tên gợi nhớ nhóm chăm sóc (ví dụ: Gia đình nhỏ Q.7, Bố mẹ Q.3)',
    example: 'Bố mẹ Q.3',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  careGroupName?: string;

  @ApiPropertyOptional({
    description: 'Họ tên đầu mối liên hệ tại điểm khám (bỏ trống nếu chính người đại diện đón tiếp)',
    example: 'Nguyễn Văn An',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(100)
  onSiteContactName?: string;

  @ApiPropertyOptional({
    description: 'Số điện thoại đầu mối liên hệ tại điểm khám (bắt buộc khi nhập tên đầu mối)',
    example: '0901234567',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(25)
  onSiteContactPhone?: string;

  @ApiPropertyOptional({
    description: 'Mối quan hệ của đầu mối liên hệ tại điểm khám với bệnh nhân/người đại diện',
    example: 'Bố / Người chăm sóc tại nhà',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(50)
  onSiteContactRelation?: string;

  @ApiProperty({
    required: false,
    description:
      'Hình thức đăng ký gia đình đã chọn: true = Đăng ký hộ cho người thân (không gồm Chủ hộ), false = Chủ hộ trực tiếp tham gia. Máy chủ đối chiếu với danh sách patientIds.',
  })
  @IsOptional()
  @IsBoolean()
  isProxyRegistration?: boolean;
}

export class CreateFourPartyContractDto extends CreateMedicalContractDto {}

export class CancelDraftContractDto {
  @ApiPropertyOptional({
    description: 'Lý do hủy bản nháp hợp đồng (tùy chọn)',
    example: 'Đổi gói chăm sóc khác',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class AcceptClinicalReviewDto {
  @ApiPropertyOptional({
    description: 'Ghi chú chuyên môn ban đầu của bác sĩ khi chấp nhận tiếp nhận (tùy chọn)',
    example: 'Hồ sơ sức khỏe phù hợp phạm vi Y học gia đình, tiếp nhận theo dõi định kỳ.',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1000)
  reviewNote?: string;
}

export class RejectEscrowContractDto {
  @ApiProperty({
    description: 'Lý do từ chối tiếp nhận hợp đồng (tối thiểu 5, tối đa 1000 ký tự)',
    example: 'Ca bệnh vượt quá phạm vi theo dõi Y học gia đình tại nhà.',
  })
  @Transform(trimString)
  @IsString({ message: 'Vui lòng nhập lý do từ chối hợp lệ' })
  @Length(5, 1000, {
    message: 'Lý do từ chối hợp đồng phải có độ dài từ 5 đến 1000 ký tự',
  })
  reason!: string;
}

export class ReplaceDoctorWithCreditDto {
  @ApiProperty({
    description: 'UUID của bác sĩ thay thế',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsUUID('4', { message: 'doctorId phải là UUID v4 hợp lệ' })
  @IsNotEmpty({ message: 'Vui lòng chọn bác sĩ thay thế' })
  doctorId!: string;
}

export class CreateRefundRequestDto {
  @ApiProperty({
    description: 'Tên ngân hàng nhận hoàn tiền',
    example: 'Vietcombank',
  })
  @Transform(trimString)
  @IsString({ message: 'Vui lòng nhập tên ngân hàng hợp lệ' })
  @Length(2, 120, {
    message: 'Tên ngân hàng phải có độ dài từ 2 đến 120 ký tự',
  })
  bankName!: string;

  @ApiProperty({
    description: 'Số tài khoản ngân hàng nhận hoàn tiền',
    example: '0011001234567',
  })
  @Transform(trimString)
  @IsString({ message: 'Vui lòng nhập số tài khoản hợp lệ' })
  @Matches(/^[0-9A-Za-z-]{6,50}$/, {
    message: 'Số tài khoản ngân hàng phải gồm 6 đến 50 ký tự chữ/số hợp lệ',
  })
  accountNumber!: string;

  @ApiProperty({
    description: 'Tên chủ tài khoản ngân hàng',
    example: 'NGUYEN VAN A',
  })
  @Transform(trimString)
  @IsString({ message: 'Vui lòng nhập tên chủ tài khoản hợp lệ' })
  @Length(2, 150, {
    message: 'Tên chủ tài khoản phải có độ dài từ 2 đến 150 ký tự',
  })
  accountHolder!: string;
}
