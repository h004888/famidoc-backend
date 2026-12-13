import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsInt,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  cleanMultiline,
  DOCTOR_BIO_MAX,
  DOCTOR_EXPERIENCE_MAX,
} from '../utils/doctor-provision-validation.util';
import { FACILITY_HOTLINE_REGEX } from './submit-facility-legal-profile.dto';

/** Chỉ khai báo trường cơ bản: forbidNonWhitelisted từ chối mọi trường khác. */
export class UpdateDoctorBasicProfileDto {
  @ApiPropertyOptional({
    description: `Giới thiệu (tối đa ${DOCTOR_BIO_MAX} ký tự). Gửi chuỗi rỗng để xoá.`,
  })
  @ValidateIf((_o, v) => v !== undefined)
  @Transform(({ value }) =>
    typeof value === 'string' ? cleanMultiline(value) : value,
  )
  @IsString({ message: 'Giới thiệu phải là chuỗi ký tự' })
  @MaxLength(DOCTOR_BIO_MAX, {
    message: `Giới thiệu tối đa ${DOCTOR_BIO_MAX} ký tự`,
  })
  bio?: string;

  @ApiPropertyOptional({
    description: `Số năm kinh nghiệm (0 - ${DOCTOR_EXPERIENCE_MAX})`,
    example: 8,
  })
  @ValidateIf((_o, v) => v !== undefined)
  @IsInt({ message: 'Số năm kinh nghiệm phải là số nguyên' })
  @Min(0, { message: 'Số năm kinh nghiệm không thể âm' })
  @Max(DOCTOR_EXPERIENCE_MAX, {
    message: `Số năm kinh nghiệm tối đa ${DOCTOR_EXPERIENCE_MAX} năm`,
  })
  experienceYears?: number;
}

export class UpdateFacilityBasicProfileDto {
  @ApiPropertyOptional({ example: '19001234' })
  @ValidateIf((_o, v) => v !== undefined)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.replace(/[\s.-]+/g, '').trim() : value,
  )
  @IsString({ message: 'Hotline phải là chuỗi ký tự' })
  @Matches(FACILITY_HOTLINE_REGEX, {
    message:
      'Hotline phải là số di động (10 số), số cố định (11 số, đầu 02) hoặc tổng đài 1800/1900 hợp lệ',
  })
  hotline?: string;

  @ApiPropertyOptional({ example: 'contact@ansinhhospital.vn' })
  @ValidateIf((_o, v) => v !== undefined)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @MaxLength(150, { message: 'Email liên hệ tối đa 150 ký tự' })
  @IsEmail({}, { message: 'Email liên hệ không đúng định dạng (vd: contact@hospital.vn)' })
  contactEmail?: string;
}
