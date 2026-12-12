import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class GoogleTokenLoginDto {
  @ApiProperty({
    description: 'Google ID Token (JWT) nhận từ Google Identity Services',
  })
  @IsString()
  @IsNotEmpty({ message: 'Mã định danh Google là bắt buộc' })
  idToken!: string;

  @ApiPropertyOptional({
    example: true,
    description: 'Ghi nhớ đăng nhập (refresh token 30 ngày thay vì 24 giờ)',
  })
  @IsOptional()
  @IsBoolean()
  rememberMe?: boolean;
}
