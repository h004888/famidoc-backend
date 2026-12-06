import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FacilityTier } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const MAX_SURCHARGE = 50_000_000;

export class SurchargeRateDto {
  @ApiProperty({ minimum: 0, description: 'Phụ thu mỗi lượt khám tại nhà (VND)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SURCHARGE)
  homeVisitVnd!: number;

  @ApiProperty({ minimum: 0, description: 'Phụ thu mỗi lượt tư vấn video (VND)' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_SURCHARGE)
  videoVnd!: number;
}

export class FacilityTierSurchargesDto {
  @ValidateNested() @Type(() => SurchargeRateDto) STANDARD_CLINIC!: SurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) PREMIUM_PRIVATE!: SurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) PROVINCIAL!: SurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) CENTRAL!: SurchargeRateDto;
}

export class DoctorGroupSurchargesDto {
  @ValidateNested() @Type(() => SurchargeRateDto) BASIC!: SurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) GROUP_1!: SurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) GROUP_2!: SurchargeRateDto;
  @ValidateNested() @Type(() => SurchargeRateDto) GROUP_3!: SurchargeRateDto;
}

export class PublishPricingPolicyDto {
  @ApiProperty({ type: FacilityTierSurchargesDto })
  @ValidateNested()
  @Type(() => FacilityTierSurchargesDto)
  facilityTierSurcharges!: FacilityTierSurchargesDto;

  @ApiProperty({ type: DoctorGroupSurchargesDto })
  @ValidateNested()
  @Type(() => DoctorGroupSurchargesDto)
  doctorGroupSurcharges!: DoctorGroupSurchargesDto;

  @ApiPropertyOptional({ description: 'Ghi chú thay đổi', maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class DeclareFacilityTierDto {
  @ApiProperty({
    enum: FacilityTier,
    description: 'Hạng CSYT tự khai (cần Admin xác nhận nếu cao hơn phòng khám thường)',
  })
  @IsEnum(FacilityTier)
  facilityTier!: FacilityTier;
}

export class AdminSetFacilityTierDto {
  @ApiProperty({ enum: FacilityTier })
  @IsEnum(FacilityTier)
  facilityTier!: FacilityTier;

  @ApiProperty({ description: 'true = xác nhận hạng (có hiệu lực tính giá); false = bỏ xác nhận' })
  @IsBoolean()
  verified!: boolean;
}
