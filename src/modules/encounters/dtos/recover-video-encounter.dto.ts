import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
} from 'class-validator';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class RecoverVideoEncounterDto {
  @ApiProperty({
    enum: ['REFUND_ONLY', 'RESCHEDULE_MAKEUP'],
    description:
      'REFUND_ONLY: hoàn lại 1 lượt khám vào hợp đồng; RESCHEDULE_MAKEUP: đóng ca cũ và tạo ngay buổi Tư vấn Video bù mới',
  })
  @IsIn(['REFUND_ONLY', 'RESCHEDULE_MAKEUP'], {
    message: 'Phương thức hồi buổi khám không hợp lệ.',
  })
  mode!: 'REFUND_ONLY' | 'RESCHEDULE_MAKEUP';

  @ApiProperty({
    description: 'Lý do Admin hồi lượt / hồi buổi khám (tối thiểu 5 ký tự)',
    example: 'Lỗi kết nối máy chủ LiveKit khiến buổi Tư vấn Video bị gián đoạn.',
  })
  @Transform(trimString)
  @IsString({ message: 'Lý do xử lý phải là chuỗi ký tự.' })
  @Length(5, 1000, { message: 'Lý do phải từ 5 đến 1000 ký tự.' })
  reason!: string;

  @ApiPropertyOptional({
    description: 'Ngày hẹn buổi khám bù mới (YYYY-MM-DD, tùy chọn; bỏ trống sẽ tự chọn ngày trống sớm nhất)',
    example: '2026-12-15',
  })
  @IsOptional()
  @Transform(trimString)
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'Ngày hẹn mới phải đúng định dạng YYYY-MM-DD.',
  })
  targetDate?: string;

  @ApiPropertyOptional({ enum: ['MORNING', 'AFTERNOON', 'EVENING'] })
  @IsOptional()
  @IsIn(['MORNING', 'AFTERNOON', 'EVENING'], {
    message: 'Khung buổi mới phải là MORNING, AFTERNOON hoặc EVENING.',
  })
  slotWindow?: 'MORNING' | 'AFTERNOON' | 'EVENING';

  @ApiPropertyOptional({
    description:
      'Giờ hẹn cụ thể (HH:mm), mặc định 09:00 (Sáng), 14:00 (Chiều) hoặc 19:30 (Tối)',
    example: '09:00',
  })
  @IsOptional()
  @Transform(trimString)
  @Matches(/^\d{2}:\d{2}(:\d{2})?$/, {
    message: 'Giờ hẹn phải đúng định dạng HH:mm.',
  })
  scheduledTime?: string;
}
