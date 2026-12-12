import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TechnicalIssueArea, TechnicalIssueStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreateTechnicalIssueDto {
  @ApiProperty({ enum: TechnicalIssueArea })
  @IsEnum(TechnicalIssueArea, { message: 'Khu vực gặp lỗi không hợp lệ.' })
  area!: TechnicalIssueArea;

  @ApiProperty({ example: 'NO_AUDIO' })
  @IsString({ message: 'Loại lỗi phải là chuỗi ký tự.' })
  @Length(1, 40, { message: 'Loại lỗi phải từ 1 đến 40 ký tự.' })
  issueType!: string;

  @ApiPropertyOptional({ description: 'Ca khám đang gặp lỗi (nếu có)' })
  @IsOptional()
  @IsUUID('4', { message: 'ID lượt khám không đúng định dạng UUID hợp lệ.' })
  encounterId?: string;

  @ApiProperty({ description: 'Mô tả ngắn gọn lỗi gặp phải (10 - 1000 ký tự)' })
  @Transform(trim)
  @IsString({ message: 'Mô tả lỗi phải là chuỗi ký tự.' })
  @Length(10, 1000, { message: 'Mô tả lỗi phải từ 10 đến 1000 ký tự.' })
  description!: string;

  @ApiPropertyOptional({
    description: 'Ngữ cảnh kỹ thuật tự thu thập (trình duyệt, trạng thái kết nối...). Không gửi nội dung bệnh án.',
  })
  @IsOptional()
  @IsObject({ message: 'Ngữ cảnh kỹ thuật phải là một đối tượng.' })
  context?: Record<string, unknown>;
}

export class ListTechnicalIssuesQueryDto {
  @IsOptional()
  @IsEnum(TechnicalIssueStatus, { message: 'Trạng thái báo lỗi không hợp lệ.' })
  status?: TechnicalIssueStatus;

  @IsOptional()
  @IsEnum(TechnicalIssueArea, { message: 'Khu vực gặp lỗi không hợp lệ.' })
  area?: TechnicalIssueArea;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Số trang phải là số nguyên.' })
  @Min(1, { message: 'Số trang phải từ 1 trở lên.' })
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Số bản ghi mỗi trang phải là số nguyên.' })
  @Min(1, { message: 'Số bản ghi mỗi trang phải từ 1 trở lên.' })
  @Max(50, { message: 'Số bản ghi mỗi trang tối đa là 50.' })
  limit?: number = 20;
}

export class UpdateTechnicalIssueStatusDto {
  @ApiProperty({ enum: ['IN_REVIEW', 'RESOLVED', 'CLOSED'] })
  @IsIn(['IN_REVIEW', 'RESOLVED', 'CLOSED'], {
    message: 'Trạng thái xử lý không hợp lệ.',
  })
  status!: 'IN_REVIEW' | 'RESOLVED' | 'CLOSED';

  @ApiPropertyOptional({
    description: 'Bắt buộc khi RESOLVED hoặc CLOSED: nội dung đã xử lý gửi lại cho người báo lỗi.',
  })
  @ValidateIf(
    (dto: UpdateTechnicalIssueStatusDto, value) =>
      value !== undefined || dto.status !== 'IN_REVIEW',
  )
  @Transform(trim)
  @IsString({ message: 'Ghi chú xử lý phải là chuỗi ký tự.' })
  @Length(10, 2000, { message: 'Ghi chú xử lý phải từ 10 đến 2000 ký tự.' })
  note?: string;
}
