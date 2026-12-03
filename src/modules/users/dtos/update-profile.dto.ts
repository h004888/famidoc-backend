import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsString,
  IsUrl,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { Transform } from 'class-transformer';

export const ALLOWED_BLOOD_TYPES = [
  'A+',
  'A-',
  'B+',
  'B-',
  'AB+',
  'AB-',
  'O+',
  'O-',
] as const;

export const ALLOWED_GENDERS = ['MALE', 'FEMALE', 'OTHER'] as const;

export class UpdateProfileDto {
  @ApiPropertyOptional({
    description: 'Họ và tên hiển thị của người dùng',
    example: 'Nguyễn Văn A',
    maxLength: 100,
  })
  @ValidateIf((_o, v) => v !== undefined)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Họ và tên phải là chuỗi ký tự.' })
  @Length(1, 100, { message: 'Họ và tên phải từ 1 đến 100 ký tự.' })
  fullName?: string;

  // Thông tin liên hệ đã xác thực, vai trò và trạng thái không được sửa qua API này.
  @ApiPropertyOptional({
    description: 'Đường dẫn ảnh đại diện (phải bắt đầu bằng https://)',
    example: 'https://storage.famidoc.vn/avatars/user_123.jpg',
    maxLength: 255,
  })
  @ValidateIf((_o, v) => v !== undefined)
  @IsUrl(
    { protocols: ['https'], require_protocol: true },
    { message: 'Đường dẫn ảnh đại diện phải là URL https hợp lệ.' },
  )
  @Length(1, 255, { message: 'Đường dẫn ảnh đại diện tối đa 255 ký tự.' })
  avatarUrl?: string;

  @ApiPropertyOptional({
    description: 'Địa chỉ thường trú của hộ gia đình',
    example: '123 Nguyễn Trãi, Quận 1, TP.HCM',
    maxLength: 500,
  })
  @ValidateIf((_o, v) => v !== undefined)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Địa chỉ thường trú phải là chuỗi ký tự.' })
  @Length(5, 500, { message: 'Địa chỉ thường trú phải từ 5 đến 500 ký tự.' })
  address?: string;

  @ApiPropertyOptional({
    description: 'Ngày sinh của chủ hộ (YYYY-MM-DD)',
    example: '1988-05-15',
  })
  @ValidateIf((_o, v) => v !== undefined && v !== '')
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'Ngày sinh phải đúng định dạng YYYY-MM-DD.',
  })
  birthDate?: string;

  @ApiPropertyOptional({
    description: 'Giới tính của chủ hộ',
    enum: ALLOWED_GENDERS,
  })
  @ValidateIf((_o, v) => v !== undefined)
  @IsIn(ALLOWED_GENDERS, { message: 'Giới tính không hợp lệ.' })
  gender?: (typeof ALLOWED_GENDERS)[number];

  @ApiPropertyOptional({
    description: 'Nhóm máu của chủ hộ',
    enum: ALLOWED_BLOOD_TYPES,
  })
  @ValidateIf((_o, v) => v !== undefined && v !== '')
  @IsIn(ALLOWED_BLOOD_TYPES, { message: 'Nhóm máu không hợp lệ.' })
  bloodType?: string;

  @ApiPropertyOptional({
    description:
      'Danh sách tiền sử dị ứng thuốc & thực phẩm (phân tách bằng dấu phẩy)',
    example: 'Penicillin, Hải sản',
    maxLength: 1000,
  })
  @ValidateIf((_o, v) => v !== undefined)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Tiền sử dị ứng phải là chuỗi ký tự.' })
  @MaxLength(1000, { message: 'Tiền sử dị ứng tối đa 1000 ký tự.' })
  allergies?: string;
}
