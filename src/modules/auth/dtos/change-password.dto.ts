import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, Length, Matches } from 'class-validator';

export class ChangePasswordDto {
  @ApiProperty({
    example: 'OldPassword@123',
    description: 'Mật khẩu hiện tại của người dùng',
  })
  @IsString()
  @IsNotEmpty()
  oldPassword!: string;

  @ApiProperty({
    example: 'NewPassword@456',
    description: 'Mật khẩu mới (8-64 ký tự, gồm chữ hoa, chữ thường, số, ký tự đặc biệt)',
  })
  @IsString()
  @Length(8, 64, {
    message: 'Mật khẩu mới phải có từ 8 đến 64 ký tự',
  })
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,64}$/, {
    message:
      'New password must contain uppercase, lowercase, number, and special character',
  })
  newPassword!: string;
}
