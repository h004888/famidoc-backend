import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { EncounterStatus, EncounterType } from '@prisma/client';
import {
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { ListCarePackagesDto } from '../../care-packages/dtos/list-care-packages.dto';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const emptyToUndefined = ({ value }: { value: unknown }) =>
  value === '' || value === null ? undefined : value;

/** Bộ lọc danh sách lịch sử khám (tầng A – vận hành). */
export class FacilityEncountersQuery extends ListCarePackagesDto {
  @ApiPropertyOptional({ description: 'Lọc theo bác sĩ của CSYT' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsUUID('all', { message: 'Mã bác sĩ không hợp lệ.' })
  doctorId?: string;

  @ApiPropertyOptional({ enum: EncounterType })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(EncounterType)
  type?: EncounterType;

  @ApiPropertyOptional({ enum: EncounterStatus })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsEnum(EncounterStatus)
  status?: EncounterStatus;

  @ApiPropertyOptional({ description: 'Từ ngày (YYYY-MM-DD)' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString({ strict: true }, { message: 'Ngày bắt đầu không hợp lệ.' })
  from?: string;

  @ApiPropertyOptional({ description: 'Đến ngày (YYYY-MM-DD)' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString({ strict: true }, { message: 'Ngày kết thúc không hợp lệ.' })
  to?: string;
}

export class DoctorActivityQuery {
  @ApiPropertyOptional({ description: 'Từ ngày (YYYY-MM-DD)' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString({ strict: true }, { message: 'Ngày bắt đầu không hợp lệ.' })
  from?: string;

  @ApiPropertyOptional({ description: 'Đến ngày (YYYY-MM-DD)' })
  @IsOptional()
  @Transform(emptyToUndefined)
  @IsDateString({ strict: true }, { message: 'Ngày kết thúc không hợp lệ.' })
  to?: string;
}

/** Mở hồ sơ chuyên môn (tầng B). Bắt buộc có lý do nếu ca không có khiếu nại đang mở. */
export class ClinicalAccessDto {
  @ApiPropertyOptional({
    description: 'Lý do kiểm tra chất lượng (≥ 20 ký tự, bắt buộc khi ca không có khiếu nại đang mở)',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500, { message: 'Lý do tối đa 500 ký tự.' })
  reason?: string;
}
