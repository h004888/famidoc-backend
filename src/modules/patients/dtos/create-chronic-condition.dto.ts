import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ChronicClinicalStatus } from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  registerDecorator,
  type ValidationOptions,
} from 'class-validator';
import { isFutureBirthDate } from '../utils/profile-completeness.util';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

function IsNotFutureDiagnosedDate(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isNotFutureDiagnosedDate',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'string' || !value.trim()) return true;
          return !isFutureBirthDate(value);
        },
      },
    });
  };
}

export class CreateChronicConditionDto {
  @ApiProperty({
    description: 'Tên bệnh nền mạn tính',
    example: 'Tăng huyết áp',
  })
  @Transform(trimString)
  @IsNotEmpty({ message: 'Vui lòng nhập tên bệnh nền' })
  @IsString()
  @MaxLength(150)
  conditionName!: string;

  @ApiPropertyOptional({
    description: 'Mã bệnh ICD-10 (tùy chọn)',
    example: 'I10',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(20)
  icd10Code?: string;

  @ApiPropertyOptional({
    enum: ChronicClinicalStatus,
    description: 'Tình trạng kiểm soát lâm sàng',
    default: ChronicClinicalStatus.ACTIVE,
  })
  @IsOptional()
  @IsEnum(ChronicClinicalStatus)
  clinicalStatus?: ChronicClinicalStatus;

  @ApiPropertyOptional({
    description: 'Ngày hoặc năm phát hiện (YYYY-MM-DD)',
    example: '2022-03-15',
  })
  @IsOptional()
  @IsDateString({ strict: true })
  @IsNotFutureDiagnosedDate({
    message: 'Ngày phát hiện bệnh nền không được ở tương lai',
  })
  diagnosedAt?: string;

  @ApiPropertyOptional({
    description: 'Ghi chú thêm cho bác sĩ',
    example: 'Đang uống Amlodipine 5mg',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1000)
  notes?: string;
}
