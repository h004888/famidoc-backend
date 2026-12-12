import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  normalizeVietnameseMobilePhone,
  VN_MOBILE_PHONE_REGEX,
} from '../utils/vietnamese-phone.util';

/**
 * Làm sạch chuỗi Unicode đầu vào (rule DEC-01, VAL-*-BE-01):
 * NFC + bỏ ký tự vô hình (\u200B zero-width space, \u00A0 nbsp) + trim
 * + gộp nhiều khoảng trắng liền nhau thành 1.
 * Chỉ áp dụng khi giá trị là string (không tự ép number/boolean sang chuỗi).
 */
export function cleanFacilityText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  return value
    .normalize('NFC')
    .replace(/[\u200B\u00A0]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export class CreateFacilityDto {
  @ApiProperty({
    description: 'Tên cơ sở y tế (Bệnh viện / Phòng khám)',
    example: 'Bệnh viện Đa khoa Quốc tế An Sinh',
  })
  @Transform(({ value }) => cleanFacilityText(value))
  @IsNotEmpty({ message: 'Tên cơ sở y tế không được để trống' })
  @IsString()
  @MinLength(5, { message: 'Tên cơ sở y tế tối thiểu 5 ký tự' })
  @MaxLength(100, { message: 'Tên cơ sở y tế tối đa 100 ký tự' })
  @Matches(/^[\p{L}\p{M}\p{N}\s.,'&()/-]+$/u, {
    message: 'Tên cơ sở y tế chứa ký tự không được phép',
  })
  @Matches(/^(?!\p{N})(?=.*\p{L}).+$/u, {
    message: 'Tên cơ sở y tế không được bắt đầu bằng số và phải chứa chữ cái',
  })
  facilityName!: string;

  @ApiProperty({
    description:
      'ID hạng cơ sở y tế từ danh mục facility_tiers (bắt buộc UUID v4)',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsNotEmpty({ message: 'Vui lòng chọn hạng cơ sở y tế' })
  @IsString({ message: 'Hạng cơ sở y tế phải là chuỗi UUID' })
  @IsUUID('4', {
    message: 'Hạng cơ sở y tế không tồn tại hoặc đã ngừng áp dụng',
  })
  facilityTierId!: string;

  @ApiProperty({
    description: 'Họ và tên người đại diện pháp luật / liên hệ của cơ sở y tế',
    example: 'Nguyễn Văn Tuấn',
  })
  @Transform(({ value }) => cleanFacilityText(value))
  @IsNotEmpty({ message: 'Tên người đại diện không được để trống' })
  @IsString()
  @MinLength(5, { message: 'Tên người đại diện tối thiểu 5 ký tự' })
  @MaxLength(100, { message: 'Tên người đại diện tối đa 100 ký tự' })
  @Matches(/^(?=.*\p{L})[\p{L}\p{M}\s'.-]+$/u, {
    message:
      "Tên người đại diện chỉ gồm chữ cái, khoảng trắng và dấu . ' -",
  })
  representativeName!: string;

  @ApiProperty({
    description: 'Email chính thức của cơ sở y tế để nhận tài khoản đăng nhập',
    example: 'contact@ansinhhospital.vn',
  })
  @Transform(({ value }) =>
    typeof value === 'string'
      ? value.normalize('NFC').replace(/[\u200B\u00A0]/g, ' ').trim().toLowerCase()
      : value,
  )
  @IsNotEmpty({ message: 'Email không được để trống' })
  @IsString()
  @MaxLength(254, { message: 'Email tối đa 254 ký tự' })
  @IsEmail({}, { message: 'Email không đúng định dạng (vd: contact@hospital.vn)' })
  email!: string;

  @ApiProperty({
    description:
      'Số điện thoại di động của người đại diện (định dạng Việt Nam)',
    example: '0987654321',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? normalizeVietnameseMobilePhone(value) : value,
  )
  @IsNotEmpty({ message: 'Số điện thoại không được để trống' })
  @IsString({ message: 'Số điện thoại phải là chuỗi ký tự' })
  @Matches(VN_MOBILE_PHONE_REGEX, {
    message:
      'Số điện thoại phải là số di động Việt Nam 10 chữ số (đầu 03, 05, 07, 08, 09)',
  })
  phone!: string;

  @ApiProperty({
    description: 'Tỉnh / Thành phố của cơ sở y tế (bắt buộc chọn từ danh mục)',
    example: 'Thành phố Hà Nội',
  })
  @Transform(({ value }) => cleanFacilityText(value))
  @IsNotEmpty({ message: 'Vui lòng chọn Tỉnh/Thành phố' })
  @IsString({ message: 'Tỉnh/Thành phố phải là chuỗi ký tự' })
  @MaxLength(120, { message: 'Tỉnh/Thành phố tối đa 120 ký tự' })
  provinceName!: string;

  @ApiProperty({
    description: 'Phường / Xã của cơ sở y tế (bắt buộc chọn từ danh mục theo Tỉnh/Thành phố)',
    example: 'Phường Đồng Tâm',
  })
  @Transform(({ value }) => cleanFacilityText(value))
  @IsNotEmpty({ message: 'Vui lòng chọn Phường/Xã' })
  @IsString({ message: 'Phường/Xã phải là chuỗi ký tự' })
  @MaxLength(120, { message: 'Phường/Xã tối đa 120 ký tự' })
  wardName!: string;

  @ApiProperty({
    description: 'Địa chỉ cụ thể (số nhà, tên đường) của cơ sở y tế (bắt buộc)',
    example: '123 Giải Phóng',
  })
  @Transform(({ value }) => cleanFacilityText(value))
  @IsNotEmpty({ message: 'Địa chỉ trụ sở không được để trống' })
  @IsString({ message: 'Địa chỉ phải là chuỗi ký tự' })
  @MaxLength(500, { message: 'Địa chỉ trụ sở tối đa 500 ký tự' })
  @Matches(/\p{L}/u, {
    message:
      'Địa chỉ trụ sở không được chỉ gồm chữ số (phải có tên đường/khu vực)',
  })
  address!: string;
}
