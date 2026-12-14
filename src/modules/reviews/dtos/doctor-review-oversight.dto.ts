import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class DoctorReviewOversightItemDto {
  @ApiProperty({ description: 'Mã đánh giá (UUID)' })
  id: string;

  @ApiProperty({ description: 'Mã buổi khám được đánh giá (UUID)' })
  encounterId: string;

  @ApiProperty({
    description: 'Họ tên đầy đủ của người đại diện hộ gia đình đã đánh giá',
    example: 'Nguyễn Văn An',
  })
  familyRepresentativeName: string;

  @ApiPropertyOptional({
    description: 'Tên nhóm chăm sóc / hộ gia đình trên hợp đồng',
  })
  careGroupName?: string | null;

  @ApiPropertyOptional({ description: 'Số hợp đồng chăm sóc' })
  contractNumber?: string | null;

  @ApiPropertyOptional({ description: 'Tên gói chăm sóc' })
  packageName?: string | null;

  @ApiProperty({ description: 'Số sao (1 đến 5)', example: 5 })
  ratingStars: number;

  @ApiPropertyOptional({ description: 'Nội dung nhận xét' })
  comment?: string | null;

  @ApiProperty({ description: 'Thời điểm gửi đánh giá' })
  createdAt: Date | string;
}

export class DoctorReviewOversightResponseDto {
  @ApiProperty({ type: [DoctorReviewOversightItemDto] })
  items: DoctorReviewOversightItemDto[];

  @ApiProperty({
    description: 'Thông tin phân trang',
    example: { total: 12, page: 1, limit: 5, totalPages: 3 },
  })
  meta: { total: number; page: number; limit: number; totalPages: number };
}
