import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class MarkAllNotificationsReadDto {
  @ApiPropertyOptional({
    description: 'Mã loại thông báo cần đánh dấu đã đọc (tùy chọn)',
    example: 'PRESCRIPTION_SHARED',
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  type?: string;
}
