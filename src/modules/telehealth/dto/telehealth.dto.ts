import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class ReportTelemetryDto {
  @ApiPropertyOptional({ enum: ['EXCELLENT', 'GOOD', 'POOR', 'LOST'] })
  @IsOptional()
  @IsIn(['EXCELLENT', 'GOOD', 'POOR', 'LOST'])
  networkQualityScore?: 'EXCELLENT' | 'GOOD' | 'POOR' | 'LOST';

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isFallbackChat?: boolean;
}

export class CreateTelehealthMessageDto {
  @ApiProperty({ description: 'Nội dung tin nhắn y tế (1–2000 ký tự)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  content!: string;
}

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class UpsertConsultNoteDto {
  @ApiProperty({ description: 'ID thành viên (bệnh nhân) được ghi chú' })
  @IsUUID('all', { message: 'Mã thành viên không hợp lệ.' })
  patientId!: string;

  @ApiPropertyOptional({
    description: 'Tình trạng / bệnh lý bác sĩ ghi nhận trong buổi tư vấn',
    example: 'Viêm họng cấp, sốt nhẹ 37.8°C, chưa có dấu hiệu khó thở.',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString({ message: 'Tình trạng ghi nhận phải là chuỗi ký tự.' })
  @MaxLength(4000, {
    message: 'Tình trạng ghi nhận không được vượt quá 4000 ký tự.',
  })
  conditionSummary?: string;

  @ApiPropertyOptional({
    description:
      'Thuốc nên mua / cách dùng (không thay thế đơn thuốc chính thức)',
    example:
      'Paracetamol 500mg, uống 1 viên khi sốt > 38.5°C, cách nhau 6 giờ.',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString({ message: 'Hướng dẫn dùng thuốc phải là chuỗi ký tự.' })
  @MaxLength(4000, {
    message: 'Hướng dẫn dùng thuốc không được vượt quá 4000 ký tự.',
  })
  medicationAdvice?: string;

  @ApiPropertyOptional({ description: 'Chế độ ăn uống khuyến nghị' })
  @IsOptional()
  @Transform(trimString)
  @IsString({ message: 'Chế độ ăn uống phải là chuỗi ký tự.' })
  @MaxLength(4000, {
    message: 'Chế độ ăn uống không được vượt quá 4000 ký tự.',
  })
  dietAdvice?: string;

  @ApiPropertyOptional({ description: 'Vận động / tập luyện khuyến nghị' })
  @IsOptional()
  @Transform(trimString)
  @IsString({ message: 'Hướng dẫn vận động phải là chuỗi ký tự.' })
  @MaxLength(4000, {
    message: 'Hướng dẫn vận động không được vượt quá 4000 ký tự.',
  })
  exerciseAdvice?: string;

  @ApiPropertyOptional({
    description: 'Dấu hiệu cảnh báo cần đi khám ngay',
    example: 'Sốt cao > 39°C kéo dài 2 ngày, khó thở, li bì.',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString({ message: 'Dấu hiệu cảnh báo phải là chuỗi ký tự.' })
  @MaxLength(4000, {
    message: 'Dấu hiệu cảnh báo không được vượt quá 4000 ký tự.',
  })
  warningSigns?: string;

  @ApiPropertyOptional({ description: 'Hẹn theo dõi / tái khám' })
  @IsOptional()
  @Transform(trimString)
  @IsString({ message: 'Lời dặn tái khám phải là chuỗi ký tự.' })
  @MaxLength(2000, {
    message: 'Lời dặn tái khám không được vượt quá 2000 ký tự.',
  })
  followUpAdvice?: string;

  @ApiPropertyOptional({
    description:
      'Chia sẻ ngay cho gia đình (mặc định tự chia sẻ khi kết thúc ca)',
  })
  @IsOptional()
  @IsBoolean({ message: 'Trường chia sẻ phải là true/false.' })
  share?: boolean;
}

export class CompleteTelehealthEncounterDto {
  @ApiProperty({
    description: 'Danh sách thành viên thực tế đã được tư vấn (≥ 1)',
    type: [String],
  })
  @IsArray({ message: 'Danh sách thành viên phải là mảng.' })
  @ArrayMinSize(1, {
    message: 'Vui lòng chọn ít nhất 1 thành viên đã được tư vấn.',
  })
  @IsUUID('all', { each: true, message: 'Mã thành viên không hợp lệ.' })
  attendedPatientIds!: string[];
}

export class TelehealthSessionResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  encounterId!: string;

  @ApiProperty()
  roomSid!: string;

  @ApiPropertyOptional({ nullable: true })
  startedAt!: Date | null;

  @ApiPropertyOptional({ nullable: true })
  endedAt!: Date | null;

  @ApiProperty()
  durationSeconds!: number;

  @ApiPropertyOptional({ nullable: true })
  networkQualityScore!: string | null;

  @ApiProperty()
  isFallbackChat!: boolean;
}
