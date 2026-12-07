import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export const DOCTOR_INCIDENT_REASONS = [
  'ILLNESS',
  'ACCIDENT',
  'LONG_LEAVE',
  'SUSPENSION',
  'OTHER_FORCE_MAJEURE',
] as const;

export type DoctorIncidentReasonValue =
  (typeof DOCTOR_INCIDENT_REASONS)[number];

export class ReportDoctorIncidentDto {
  @ApiPropertyOptional({
    description:
      'UUID của bác sĩ gặp sự cố (bắt buộc khi CSYT hoặc Admin báo thay; Bác sĩ tự báo có thể bỏ trống)',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsOptional()
  @IsUUID('4', { message: 'doctorId phải là UUID v4 hợp lệ' })
  doctorId?: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      'Danh sách UUID hợp đồng ACTIVE cụ thể cần áp dụng (bỏ trống sẽ áp dụng toàn bộ hợp đồng ACTIVE của bác sĩ)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, {
    message: 'contractIds khi được chỉ định phải có ít nhất 1 hợp đồng',
  })
  @ArrayMaxSize(50, {
    message: 'Tối đa 50 hợp đồng trong một lần báo sự cố',
  })
  @ArrayUnique()
  @IsUUID('4', { each: true, message: 'Mỗi contractId phải là UUID v4 hợp lệ' })
  contractIds?: string[];

  @ApiProperty({
    enum: DOCTOR_INCIDENT_REASONS,
    description: 'Phân loại sự cố bất khả kháng từ phía bác sĩ',
    example: 'ILLNESS',
  })
  @IsIn(DOCTOR_INCIDENT_REASONS, {
    message: 'Phân loại lý do sự cố không hợp lệ',
  })
  reasonCategory!: DoctorIncidentReasonValue;

  @ApiProperty({
    description: 'Mô tả chi tiết tình trạng sự cố bất khả kháng',
    example: 'Bác sĩ bị ốm nặng phải nhập viện điều trị nội trú dài ngày',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(10, 2000, {
    message: 'Mô tả sự cố phải có độ dài từ 10 đến 2000 ký tự',
  })
  reasonDetail!: string;

  @ApiPropertyOptional({
    description: 'Ghi chú chứng từ / giấy xác nhận y tế (nếu có)',
    example: 'Giấy ra vào viện số 123/BV ngày 05/12/2026',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(2000)
  evidenceNote?: string;

  @ApiPropertyOptional({
    description: 'Thời hạn SLA xử lý tính theo giờ (mặc định 48 giờ)',
    example: 48,
    minimum: 12,
    maximum: 168,
  })
  @IsOptional()
  @IsInt()
  @Min(12)
  @Max(168)
  slaHours?: number;
}

export class UpdateDoctorAvailabilityDto {
  @ApiProperty({
    description: 'Bật (true) hoặc tạm ngừng (false) tiếp nhận hợp đồng mới',
    example: true,
  })
  @IsBoolean()
  acceptingNewContracts!: boolean;

  @ApiPropertyOptional({
    description: 'Ghi chú lý do thay đổi trạng thái sẵn sàng của bác sĩ',
    example: 'Bác sĩ đã bình phục và quay lại công tác',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(1000)
  reason?: string;
}
