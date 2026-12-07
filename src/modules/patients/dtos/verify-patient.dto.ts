import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class VerifyPatientDto {
  @ApiProperty({
    enum: ['VERIFIED', 'NEEDS_CORRECTION'],
    description: 'Kết quả xác minh thông tin thành viên trong hợp đồng',
    example: 'VERIFIED',
  })
  @IsIn(['VERIFIED', 'NEEDS_CORRECTION'], {
    message: 'Trạng thái xác minh chỉ chấp nhận VERIFIED hoặc NEEDS_CORRECTION.',
  })
  verificationStatus!: 'VERIFIED' | 'NEEDS_CORRECTION';

  @ApiPropertyOptional({
    description: 'Ghi chú xác minh (bắt buộc khi yêu cầu gia đình chỉnh sửa thông tin)',
    example: 'Đã đối chiếu họ tên, ngày sinh và quan hệ gia đình đúng thực tế.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(500, { message: 'Ghi chú xác minh tối đa 500 ký tự.' })
  verificationNote?: string;
}
