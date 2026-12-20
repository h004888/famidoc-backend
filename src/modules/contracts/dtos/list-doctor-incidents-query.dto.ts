import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsUUID,
  Max,
  Min,
} from 'class-validator';

export const OPEN_INCIDENT_STATUSES = [
  'AWAITING_FAMILY_CHOICE',
  'OPEN',
  'PENDING_DOCTOR_ACCEPT',
  'PENDING_FAMILY_CONSENT',
  'ESCALATED_NO_REPLACEMENT',
] as const;

export const DOCTOR_INCIDENT_STATUSES = [
  'AWAITING_FAMILY_CHOICE',
  'OPEN',
  'PENDING_DOCTOR_ACCEPT',
  'PENDING_FAMILY_CONSENT',
  'RESOLVED_REPLACED',
  'ESCALATED_NO_REPLACEMENT',
  'CANCELLED',
] as const;

export type DoctorIncidentStatusValue =
  (typeof DOCTOR_INCIDENT_STATUSES)[number];

export class ListDoctorIncidentsQueryDto {
  @ApiPropertyOptional({
    enum: DOCTOR_INCIDENT_STATUSES,
    description: 'Lọc theo trạng thái hồ sơ sự cố',
  })
  @IsOptional()
  @IsIn(DOCTOR_INCIDENT_STATUSES)
  status?: DoctorIncidentStatusValue;

  @ApiPropertyOptional({
    description: 'Lọc theo UUID hợp đồng cụ thể',
  })
  @IsOptional()
  @IsUUID('4')
  contractId?: string;

  @ApiPropertyOptional({
    description: 'Chỉ lấy các hồ sơ sự cố đã quá hạn SLA',
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true || value === '1') return true;
    if (value === 'false' || value === false || value === '0') return false;
    return value;
  })
  @IsBoolean()
  overdueOnly?: boolean;

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}
