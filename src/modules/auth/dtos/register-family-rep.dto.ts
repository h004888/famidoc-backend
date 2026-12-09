import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';

export class RegisterFamilyRepDto {
  @ApiProperty({
    example: 'Nguyễn Văn Đại Diện',
    description: 'Họ và tên người đại diện gia đình',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  fullName!: string;

  @ApiProperty({
    example: '0912345678',
    description: 'Số điện thoại liên hệ (10-11 chữ số hoặc +84)',
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/^(\+84|0)[0-9]{9,10}$/, {
    message:
      'Phone must be a valid 10-11 digit phone number or international +84...',
  })
  phone!: string;

  @ApiProperty({
    example: 'nguyen.family@famidoc.vn',
    description: 'Địa chỉ email đăng ký nhận OTP',
  })
  @IsEmail({}, { message: 'Email must be a valid email address' })
  @IsNotEmpty()
  @MaxLength(150)
  email!: string;

  @ApiProperty({
    example: 'Password@123',
    description: 'Mật khẩu tài khoản (8 - 64 ký tự)',
  })
  @IsString()
  @Length(8, 64, { message: 'Password must be between 8 and 64 characters' })
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,64}$/, {
    message:
      'Password must contain uppercase, lowercase, number, and special character',
  })
  password!: string;

  @ApiPropertyOptional({
    example: 'Password@123',
    description: 'Xác nhận lại mật khẩu',
  })
  @IsOptional()
  @IsString()
  confirmPassword?: string;

  @ApiProperty({
    example: true,
    description: 'Đồng ý với điều khoản sử dụng và chính sách bảo mật',
  })
  @IsBoolean()
  @IsNotEmpty()
  acceptTerms!: boolean;
}
