import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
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
  @MinLength(3, { message: 'Tên cơ sở y tế tối thiểu 3 ký tự' })
  @MaxLength(255, { message: 'Tên cơ sở y tế tối đa 255 ký tự' })
  @Matches(/^[\p{L}\p{M}\p{N}\s.,'&()/-]+$/u, {
    message: 'Tên cơ sở y tế chứa ký tự không được phép',
  })
  facilityName!: string;

  @ApiProperty({
    description: 'Họ và tên người đại diện pháp luật / liên hệ của cơ sở y tế',
    example: 'Nguyễn Văn Tuấn',
  })
  @Transform(({ value }) => cleanFacilityText(value))
  @IsNotEmpty({ message: 'Tên người đại diện không được để trống' })
  @IsString()
  @MinLength(2, { message: 'Tên người đại diện tối thiểu 2 ký tự' })
  @MaxLength(100, { message: 'Tên người đại diện tối đa 100 ký tự' })
  @Matches(/^[\p{L}\p{M}\s'.-]+$/u, {
    message: 'Tên người đại diện chỉ gồm chữ cái, khoảng trắng và dấu . \' -',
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
  @IsEmail({}, { message: 'Định dạng email không hợp lệ' })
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

  @ApiPropertyOptional({
    description: 'Địa chỉ trụ sở của cơ sở y tế (tùy chọn khi tạo tài khoản)',
    example: '123 Giải Phóng, Phường Đồng Tâm, Quận Hai Bà Trưng, Hà Nội',
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const cleaned = value
      .normalize('NFC')
      .replace(/[\u200B\u00A0]/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
    return cleaned.length > 0 ? cleaned : undefined;
  })
  @IsString({ message: 'Địa chỉ phải là chuỗi ký tự' })
  @MaxLength(500, { message: 'Địa chỉ tối đa 500 ký tự' })
  address?: string;
}
