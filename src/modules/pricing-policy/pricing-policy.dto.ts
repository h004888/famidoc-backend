import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDivisibleBy,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

const MAX_SURCHARGE = 50_000_000;
const AMOUNT_STEP = 1_000;

/** 6 câu message dùng chung cho validation phụ thu (khớp frontend). */
const MSG = {
  NOT_INT: 'Phụ thu phải là số nguyên.',
  MIN: 'Phụ thu không được nhỏ hơn 0 đ.',
  MAX: 'Phụ thu không được vượt quá 50.000.000 đ.',
  STEP: 'Phụ thu phải là bội số của 1.000 đ.',
  NOTE: 'Ghi chú tối đa 500 ký tự.',
  MAP_INVALID: 'Bảng phụ thu không hợp lệ.',
} as const;

export class SurchargeRateDto {
  @ApiProperty({ minimum: 0, description: 'Phụ thu mỗi lượt khám tại nhà (VND)' })
  @Type(() => Number)
  @IsInt({ message: MSG.NOT_INT })
  @Min(0, { message: MSG.MIN })
  @Max(MAX_SURCHARGE, { message: MSG.MAX })
  @IsDivisibleBy(AMOUNT_STEP, { message: MSG.STEP })
  homeVisitVnd!: number;

  @ApiProperty({ minimum: 0, description: 'Phụ thu mỗi lượt tư vấn video (VND)' })
  @Type(() => Number)
  @IsInt({ message: MSG.NOT_INT })
  @Min(0, { message: MSG.MIN })
  @Max(MAX_SURCHARGE, { message: MSG.MAX })
  @IsDivisibleBy(AMOUNT_STEP, { message: MSG.STEP })
  videoVnd!: number;
}

function validateRateValue(val: unknown): string | null {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isInteger(n)) return MSG.NOT_INT;
  if (n < 0) return MSG.MIN;
  if (n > MAX_SURCHARGE) return MSG.MAX;
  if (n % AMOUNT_STEP !== 0) return MSG.STEP;
  return null;
}

function IsSurchargeMap(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isSurchargeMap',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            return false;
          }
          const entries = Object.entries(value as Record<string, unknown>);
          if (entries.length === 0) return false;
          for (const [, rate] of entries) {
            if (!rate || typeof rate !== 'object' || Array.isArray(rate)) {
              return false;
            }
            const r = rate as Record<string, unknown>;
            if (
              validateRateValue(r.homeVisitVnd) !== null ||
              validateRateValue(r.videoVnd) !== null
            ) {
              return false;
            }
          }
          return true;
        },
        defaultMessage(args: ValidationArguments) {
          const value = args.value;
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            return MSG.MAP_INVALID;
          }
          for (const [, rate] of Object.entries(
            value as Record<string, unknown>,
          )) {
            if (!rate || typeof rate !== 'object') return MSG.MAP_INVALID;
            const r = rate as Record<string, unknown>;
            const homeErr = validateRateValue(r.homeVisitVnd);
            if (homeErr) return homeErr;
            const videoErr = validateRateValue(r.videoVnd);
            if (videoErr) return videoErr;
          }
          return MSG.MAP_INVALID;
        },
      },
    });
  };
}

export class FacilityTierSurchargesDto {
  [key: string]: SurchargeRateDto;
}

export class DoctorGroupSurchargesDto {
  [key: string]: SurchargeRateDto;
}

export class PublishPricingPolicyDto {
  @ApiProperty({
    description: 'Phụ thu theo mã bậc giá CSYT (dynamic key -> SurchargeRateDto)',
    type: 'object',
    additionalProperties: true,
  })
  @IsSurchargeMap()
  facilityTierSurcharges!: Record<string, SurchargeRateDto>;

  @ApiProperty({
    description: 'Phụ thu theo mã nhóm giá bác sĩ (dynamic key -> SurchargeRateDto)',
    type: 'object',
    additionalProperties: true,
  })
  @IsSurchargeMap()
  doctorGroupSurcharges!: Record<string, SurchargeRateDto>;

  @ApiPropertyOptional({ description: 'Ghi chú thay đổi', maxLength: 500 })
  @IsOptional()
  @IsString()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MaxLength(500, { message: MSG.NOTE })
  note?: string;
}

export class AdminSetFacilityTierDto {
  @ApiPropertyOptional({ example: 'CENTRAL' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  facilityTier?: string;

  @ApiPropertyOptional({
    description: 'UUID hạng CSYT trong bảng facility_tiers (tự đồng bộ facilityTier & technicalLevel)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'Mã hạng cơ sở y tế không hợp lệ.' })
  facilityTierId?: string;

  @ApiProperty({ description: 'true = xác nhận hạng (có hiệu lực tính giá); false = bỏ xác nhận' })
  @IsBoolean()
  verified!: boolean;
}
