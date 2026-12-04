import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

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
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  specialConditions?: string[];

  @ApiPropertyOptional({
    description: 'Mục tiêu chăm sóc chính của gia đình',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  careGoals?: string;

  @ApiPropertyOptional({
    description: 'Ghi chú lâm sàng bổ sung cho bác sĩ trước khi tiếp nhận',
  })
  @IsOptional()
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
  @IsOptional()
  memberCount?: number;

  @ApiPropertyOptional({
    description:
      'Điều khoản bổ sung hoặc thỏa thuận đặc thù cho hợp đồng (nếu có)',
  })
  @IsOptional()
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
  @IsString()
  @MaxLength(500)
  homeVisitAddress?: string;
}

export class CreateFourPartyContractDto extends CreateMedicalContractDto {}

export class CancelDraftContractDto {
  @ApiPropertyOptional({
    description: 'Lý do hủy bản nháp hợp đồng (tùy chọn)',
    example: 'Đổi gói chăm sóc khác',
  })
  @IsOptional()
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
  @IsString()
  @MaxLength(1000)
  reviewNote?: string;
}
