import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  PatientAdherenceStatus,
  PatientDocumentType,
  ReferralPatientProgress,
} from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class UpsertReferralOrderDto {
  @ApiProperty({ example: 'Khoa Tim mạch - Bệnh viện Bạch Mai' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty({ message: 'Vui lòng nhập cơ sở y tế hoặc chuyên khoa gợi ý.' })
  @MinLength(5, {
    message: 'Cơ sở y tế / chuyên khoa gợi ý phải có ít nhất 5 ký tự.',
  })
  @MaxLength(255)
  targetFacilityName!: string;

  @ApiProperty({ example: 'Siêu âm tim, điện tâm đồ để loại trừ thiếu máu cơ tim.' })
  @Transform(trimString)
  @IsString()
  @IsNotEmpty({ message: 'Vui lòng nhập lý do và nội dung cần kiểm tra.' })
  @MinLength(5, {
    message: 'Lý do & nội dung cần kiểm tra phải có ít nhất 5 ký tự.',
  })
  @MaxLength(2000)
  reasonForReferral!: string;

  @ApiProperty({ example: 'Bệnh nhân đau ngực trái khi gắng sức, HA 150/90 mmHg.' })
  @IsString()
  @IsNotEmpty({ message: 'Vui lòng nhập tóm tắt lâm sàng.' })
  @MaxLength(4000)
  clinicalSummary!: string;

  @ApiPropertyOptional({ example: 'Tự di chuyển / Cần người nhà hỗ trợ' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  transportationMethod?: string;
}

export class SubmitReferralResultDto {
  @ApiProperty({ enum: ReferralPatientProgress })
  @IsEnum(ReferralPatientProgress, {
    message: 'Trạng thái thực hiện chỉ định không hợp lệ.',
  })
  patientProgress!: ReferralPatientProgress;

  @ApiPropertyOptional({ example: 'Đã khám ngày 02/12, gửi kèm kết quả siêu âm.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  patientNote?: string;

  @ApiPropertyOptional({ enum: PatientDocumentType })
  @IsOptional()
  @IsEnum(PatientDocumentType, { message: 'Loại tài liệu không hợp lệ.' })
  documentType?: PatientDocumentType;

  @ApiPropertyOptional({ example: 'Kết quả siêu âm tim' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  documentName?: string;

  @ApiPropertyOptional({ example: '2026-12-02' })
  @IsOptional()
  @IsDateString({}, { message: 'Ngày ghi nhận kết quả không hợp lệ.' })
  recordedDate?: string;
}

export class UpdatePatientAdherenceDto {
  @ApiProperty({ enum: PatientAdherenceStatus })
  @IsEnum(PatientAdherenceStatus, {
    message: 'Trạng thái tuân thủ chỉ định không hợp lệ.',
  })
  patientAdherenceStatus!: PatientAdherenceStatus;

  @ApiPropertyOptional({ example: 'Uống thuốc đúng giờ, giảm ho nhưng hơi chóng mặt.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  patientAdherenceNote?: string;
}
