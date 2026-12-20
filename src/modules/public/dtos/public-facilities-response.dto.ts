import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FacilityTechnicalLevel } from '@prisma/client';
import {
  FacilityTier,
} from '../../pricing-policy/pricing-tiers';
import { PaginationMetaDto } from './public-packages-response.dto';

export class PublicFacilityItemDto {
  @ApiProperty({ example: '3fa85f64-5717-4562-b3fc-2c963f66afa6' })
  id!: string;

  @ApiProperty({ example: 'Phòng khám Đa khoa Quốc tế FamiDoc Hà Nội' })
  facilityName!: string;

  @ApiProperty({ example: 'GPHN-01234/BYT' })
  licenseNumber!: string;

  @ApiProperty({ example: '0101234567' })
  taxCode!: string;

  @ApiProperty({ example: 'Số 10 Phố Huế, Quận Hai Bà Trưng, Hà Nội' })
  address!: string;

  @ApiProperty({ example: '1900 6868' })
  hotline!: string;

  @ApiProperty({ example: 'CENTRAL' })
  facilityTier!: FacilityTier;

  @ApiPropertyOptional({
    enum: FacilityTechnicalLevel,
    nullable: true,
    example: FacilityTechnicalLevel.SPECIALIZED,
  })
  technicalLevel!: FacilityTechnicalLevel | null;

  @ApiPropertyOptional({
    nullable: true,
    example: 'Bệnh viện Tuyến Trung ương / Hạng Đặc biệt',
  })
  facilityTierName!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Ảnh đại diện của cơ sở y tế (URL dùng được ngay)',
  })
  imageUrl!: string | null;

  @ApiProperty({
    example: 8,
    description: 'Số lượng bác sĩ gia đình đang hoạt động tại cơ sở',
  })
  totalActiveDoctors!: number;

  @ApiProperty({
    type: [String],
    example: ['Nội tổng quát', 'Nhi khoa'],
    description: 'Danh sách chuyên khoa thực tế từ các bác sĩ đang hoạt động tại cơ sở',
  })
  specialties!: string[];
}

export class PublicFacilitiesResponseDto {
  @ApiProperty({ type: [PublicFacilityItemDto] })
  items!: PublicFacilityItemDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}
