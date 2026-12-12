import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import type { DoctorResponseDto } from './doctor-response.dto';
import { VN_MOBILE_PHONE_REGEX } from '../utils/vietnamese-phone.util';

export { VN_MOBILE_PHONE_REGEX };
export const MAX_BULK_IMPORT_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_BULK_IMPORT_READ_ROWS = 100;
export const MAX_BULK_IMPORT_CONFIRM_BATCH = 30;

export interface BulkDoctorNormalizedRowDto {
  rowNumber: number;
  doctorName: string;
  email: string;
  phone: string;
  specialty: string;
  academicTitle?: string;
  experienceYears: number;
  bio?: string;
}

export interface BulkDoctorExistingRowDto {
  rowNumber: number;
  doctorName: string;
  email: string;
  phone: string;
  existingDoctorId: string;
  existingDoctorName: string;
  existingOnboardingStatus: string;
  reason: string;
}

export interface BulkDoctorInvalidRowDto {
  rowNumber: number;
  raw: {
    doctorName?: string;
    email?: string;
    phone?: string;
    specialty?: string;
    academicTitle?: string;
    experienceYears?: string | number;
    bio?: string;
  };
  errors: string[];
}

export interface BulkImportPreviewSummaryDto {
  totalReadRows: number;
  validCount: number;
  existingSkippedCount: number;
  invalidCount: number;
  maxReadRows: number;
  maxConfirmBatch: number;
}

export interface BulkImportDoctorsPreviewResponseDto {
  summary: BulkImportPreviewSummaryDto;
  validRows: BulkDoctorNormalizedRowDto[];
  existingRows: BulkDoctorExistingRowDto[];
  invalidRows: BulkDoctorInvalidRowDto[];
}

/**
 * Mỗi dòng xác nhận chỉ kiểm tra kiểu dữ liệu & độ dài an toàn ở tầng DTO.
 * Quy tắc nghiệp vụ (email, SĐT, họ tên, chuyên khoa, học vị...) được kiểm tra
 * TỪNG DÒNG trong service bằng cùng bộ quy tắc với bước xem trước: dòng lỗi được
 * trả về trong failedRows, các dòng hợp lệ khác vẫn được tạo.
 */
export class ConfirmBulkDoctorItemDto {
  @ApiPropertyOptional({
    description:
      'Số thứ tự dòng trong file Excel gốc (dùng để đối chiếu báo cáo)',
    example: 2,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'rowNumber phải là số nguyên dương' })
  @Min(1, { message: 'rowNumber phải >= 1' })
  rowNumber?: number;

  @ApiProperty({
    description: 'Địa chỉ email đăng nhập của bác sĩ',
    example: 'bs.nguyenvanan@famidoc.vn',
  })
  @IsString({ message: 'Email phải là chuỗi ký tự' })
  @MaxLength(320, { message: 'Email quá dài' })
  email!: string;

  @ApiProperty({
    description: 'Số điện thoại di động Việt Nam của bác sĩ',
    example: '0912345678',
  })
  @Transform(({ value }) => (typeof value === 'number' ? String(value) : value))
  @IsString({ message: 'Số điện thoại phải là chuỗi ký tự' })
  @MaxLength(30, { message: 'Số điện thoại quá dài' })
  phone!: string;

  @ApiProperty({
    description: 'Họ và tên đầy đủ của bác sĩ',
    example: 'Nguyễn Văn An',
  })
  @IsString({ message: 'Tên bác sĩ phải là chuỗi ký tự' })
  @MaxLength(300, { message: 'Tên bác sĩ quá dài' })
  doctorName!: string;

  @ApiPropertyOptional({
    description: 'Chuyên khoa y tế (theo danh mục hệ thống)',
    example: 'Y học gia đình',
    default: 'Y học gia đình',
  })
  @IsOptional()
  @IsString({ message: 'Chuyên khoa phải là chuỗi ký tự' })
  @MaxLength(300, { message: 'Chuyên khoa quá dài' })
  specialty?: string;

  @ApiPropertyOptional({
    description: 'Học hàm / học vị (BS, ThS.BS, BS.CKI, ...)',
    example: 'BS.CKI',
  })
  @IsOptional()
  @IsString({ message: 'Học hàm / học vị phải là chuỗi ký tự' })
  @MaxLength(300, { message: 'Học hàm / học vị quá dài' })
  academicTitle?: string;

  @ApiPropertyOptional({
    description: 'Số năm kinh nghiệm hành nghề lâm sàng (0–60)',
    example: 5,
    default: 0,
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === null || value === '' ? undefined : value,
  )
  experienceYears?: number | string;

  @ApiPropertyOptional({
    description: 'Tóm tắt tiểu sử chuyên môn',
  })
  @IsOptional()
  @IsString({ message: 'Tiểu sử chuyên môn phải là chuỗi ký tự' })
  @MaxLength(10000, { message: 'Tiểu sử chuyên môn quá dài' })
  bio?: string;
}

export class ConfirmBulkImportDoctorsDto {
  @ApiProperty({
    description:
      'Danh sách tối đa 30 bác sĩ hợp lệ được xác nhận khởi tạo tài khoản',
    type: [ConfirmBulkDoctorItemDto],
  })
  @IsArray({ message: 'Danh sách bác sĩ phải là một mảng' })
  @ArrayMinSize(1, { message: 'Vui lòng chọn ít nhất 1 bác sĩ để khởi tạo' })
  @ArrayMaxSize(MAX_BULK_IMPORT_CONFIRM_BATCH, {
    message: `Mỗi lượt xác nhận chỉ được khởi tạo tối đa ${MAX_BULK_IMPORT_CONFIRM_BATCH} bác sĩ mới`,
  })
  @ValidateNested({ each: true })
  @Type(() => ConfirmBulkDoctorItemDto)
  doctors!: ConfirmBulkDoctorItemDto[];
}

export interface BulkImportCreatedDoctorDto {
  rowNumber?: number;
  doctor: DoctorResponseDto;
  mailSent: boolean;
  mailWarning?: string;
}

export interface BulkImportFailedRowDto {
  rowNumber?: number;
  doctorName: string;
  email: string;
  phone: string;
  reason: string;
}

export interface ConfirmBulkImportDoctorsResponseDto {
  summary: {
    requestedCount: number;
    createdCount: number;
    failedCount: number;
    mailSentCount: number;
    mailFailedCount: number;
  };
  createdDoctors: BulkImportCreatedDoctorDto[];
  failedRows: BulkImportFailedRowDto[];
}
