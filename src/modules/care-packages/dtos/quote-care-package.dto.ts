import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  DoctorPriceGroup,
  FacilityTier,
} from '../../pricing-policy/pricing-tiers';

// Chỉ nhận lựa chọn của gia đình, không nhận giá hay hạn mức từ client.
export class QuoteCarePackageDto {
  @ApiPropertyOptional({
    example: 'STANDARD_CLINIC',
    description: 'Hạng CSYT gia đình chọn (bỏ qua nếu có doctorId).',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  facilityTier?: FacilityTier;

  @ApiPropertyOptional({
    example: 'BASIC',
    description: 'Trình độ bác sĩ tối thiểu gia đình chọn (bỏ qua nếu có doctorId).',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  doctorGroup?: DoctorPriceGroup;

  @ApiPropertyOptional({
    description: 'Gia đình chọn thẳng bác sĩ: giá theo đúng hạng thực tế của bác sĩ/CSYT đó.',
  })
  @IsOptional()
  @IsUUID('4')
  doctorId?: string;

  @ApiPropertyOptional({
    description: 'Phiên ghép bác sĩ: dùng hạng gia đình đã chọn khi ghép (giống lúc tạo hợp đồng).',
  })
  @IsOptional()
  @IsUUID('4')
  matchingSessionId?: string;

  @ApiPropertyOptional({ description: 'Yêu cầu trong hàng chờ điều phối: dùng hạng đã chọn.' })
  @IsOptional()
  @IsUUID('4')
  queueRequestId?: string;

  @ApiPropertyOptional({
    description: 'Chỉ chọn CSYT (chưa chọn bác sĩ): giá theo hạng CSYT có hiệu lực + bác sĩ đa khoa.',
  })
  @IsOptional()
  @IsUUID('4')
  facilityId?: string;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 100,
    description: 'Lượt khám tại nhà mua thêm ngay từ đầu kỳ.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  extraHomeVisits?: number;
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100000,
    description: 'Chốt quota video gói năm, không phải mua video lẻ.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  videoConsultations?: number;
  // Số nguyên từ 1 đến trần kỹ thuật; mức tối đa của từng gói được kiểm tra tiếp.
  @ApiProperty({ minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  memberCount: number;
}
