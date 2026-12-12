import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { DoctorDegree } from '@prisma/client';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  normalizeVietnameseMobilePhone,
  VN_MOBILE_PHONE_REGEX,
} from '../utils/vietnamese-phone.util';
import {
  cleanMultiline,
  cleanSingleLine,
  DOCTOR_EMAIL_REGEX,
  DOCTOR_NAME_REGEX,
  normalizeDoctorEmail,
} from '../utils/doctor-provision-validation.util';

export class ProvisionDoctorDto {
  @ApiProperty({
    description: 'Địa chỉ email đăng nhập của bác sĩ',
    example: 'bs.nguyenvanan@famidoc.vn',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeDoctorEmail(value) : value,
  )
  @IsNotEmpty({ message: 'Email không được để trống' })
  @IsString({ message: 'Email phải là chuỗi ký tự' })
  @MaxLength(150, { message: 'Email tối đa 150 ký tự' })
  @IsEmail({}, { message: 'Email không đúng định dạng hợp lệ (VD: ten.bacsi@benhvien.vn)' })
  @Matches(DOCTOR_EMAIL_REGEX, {
    message: 'Email không đúng định dạng hợp lệ (VD: ten.bacsi@benhvien.vn)',
  })
  email!: string;

  @ApiProperty({
    description: 'Số điện thoại của bác sĩ (định dạng Việt Nam)',
    example: '0912345678',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeVietnameseMobilePhone(value) : value,
  )
  @IsNotEmpty({ message: 'Số điện thoại không được để trống' })
  @IsString({ message: 'Số điện thoại phải là chuỗi ký tự' })
  @Matches(VN_MOBILE_PHONE_REGEX, {
    message:
      'Số điện thoại không đúng định dạng di động Việt Nam (10 số, bắt đầu 03/05/07/08/09)',
  })
  phone!: string;

  @ApiProperty({
    description: 'Họ và tên đầy đủ của bác sĩ',
    example: 'BS. CKI Nguyễn Văn An',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? cleanSingleLine(value) : value,
  )
  @IsNotEmpty({ message: 'Tên bác sĩ không được để trống' })
  @IsString({ message: 'Tên bác sĩ phải là chuỗi ký tự' })
  @MinLength(2, { message: 'Tên bác sĩ tối thiểu 2 ký tự' })
  @MaxLength(100, { message: 'Tên bác sĩ tối đa 100 ký tự' })
  @Matches(DOCTOR_NAME_REGEX, {
    message:
      "Họ và tên bác sĩ chỉ gồm chữ cái, khoảng trắng và dấu . ' - (không chứa chữ số hoặc ký tự đặc biệt)",
  })
  doctorName!: string;

  @ApiPropertyOptional({
    description: 'Chuyên khoa y tế',
    example: 'Y học gia đình',
    default: 'Y học gia đình',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? cleanSingleLine(value) : value,
  )
  @IsOptional()
  @IsString({ message: 'Chuyên khoa phải là chuỗi ký tự' })
  @MaxLength(100, { message: 'Chuyên khoa tối đa 100 ký tự' })
  specialty?: string;

  @ApiPropertyOptional({
    description: 'Học hàm / học vị (BS, ThS.BS, BSCKI, PGS.TS...)',
    example: 'BS.CKI',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? cleanSingleLine(value) : value,
  )
  @IsOptional()
  @IsString({ message: 'Học hàm / học vị phải là chuỗi ký tự' })
  @MaxLength(50, { message: 'Học hàm / học vị tối đa 50 ký tự' })
  academicTitle?: string;

  @ApiPropertyOptional({
    enum: DoctorDegree,
    description:
      'Trình độ chuẩn để tính giá (BS, BSNT, THS, CKI, CKII, TS, PGS, GS). Bỏ trống thì suy ra từ học hàm/học vị.',
  })
  @IsOptional()
  @IsEnum(DoctorDegree, { message: 'Trình độ bác sĩ không hợp lệ' })
  doctorDegree?: DoctorDegree;

  @ApiPropertyOptional({
    description:
      'Số năm kinh nghiệm hành nghề lâm sàng (mặc định 0 nếu bác sĩ tự cập nhật sau)',
    example: 0,
    default: 0,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Số năm kinh nghiệm phải là số nguyên' })
  @Min(0, { message: 'Số năm kinh nghiệm không thể âm' })
  @Max(60, { message: 'Số năm kinh nghiệm tối đa 60' })
  experienceYears?: number = 0;

  @ApiPropertyOptional({
    description: 'Tóm tắt tiểu sử chuyên môn và định hướng khám chữa bệnh',
    example:
      'Chuyên gia Y học gia đình với 8 năm kinh nghiệm khám bệnh tại nhà và quản lý bệnh không lây nhiễm.',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? cleanMultiline(value) : value,
  )
  @IsOptional()
  @IsString({ message: 'Tiểu sử chuyên môn phải là chuỗi ký tự' })
  @MaxLength(2000, { message: 'Tiểu sử chuyên môn tối đa 2000 ký tự' })
  bio?: string;

  @ApiPropertyOptional({
    description:
      'UUID của cơ sở y tế trực thuộc (hệ thống tự động suy diễn theo tài khoản Cơ sở y tế đang đăng nhập)',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsOptional()
  @IsUUID('4', { message: 'facilityId phải là UUID hợp lệ' })
  facilityId?: string;

  @ApiPropertyOptional({ description: 'UUID hạng lâm sàng bác sĩ từ danh mục' })
  @IsOptional()
  @IsUUID('4', { message: 'clinicalTierId phải là UUID hợp lệ' })
  clinicalTierId?: string;

  @ApiPropertyOptional({ description: 'UUID học vị bác sĩ từ danh mục' })
  @IsOptional()
  @IsUUID('4', { message: 'degreeId phải là UUID hợp lệ' })
  degreeId?: string;

  @ApiPropertyOptional({ description: 'UUID học hàm bác sĩ từ danh mục' })
  @IsOptional()
  @IsUUID('4', { message: 'academicTitleId phải là UUID hợp lệ' })
  academicTitleId?: string;

  @ApiPropertyOptional({
    description: 'Danh sách UUID chuyên khoa từ danh mục (phần tử đầu là chuyên khoa chính)',
    type: [String],
  })
  @IsOptional()
  @IsArray({ message: 'Danh sách chuyên khoa không hợp lệ' })
  @ArrayMaxSize(5, { message: 'Chỉ được chọn tối đa 5 chuyên khoa' })
  @IsUUID('4', { each: true, message: 'Mỗi specialtyId phải là UUID hợp lệ' })
  specialtyIds?: string[];
}
