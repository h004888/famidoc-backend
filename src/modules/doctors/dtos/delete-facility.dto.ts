import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';
import { cleanFacilityText } from './create-facility.dto';

export class DeleteFacilityDto {
  @ApiProperty({
    description: 'Lý do hủy / xóa tài khoản cơ sở y tế (10–500 ký tự)',
    example: 'Tạo nhầm thông tin cơ sở đối tác.',
  })
  @Transform(({ value }) => cleanFacilityText(value))
  @IsNotEmpty({ message: 'Lý do hủy cơ sở y tế không được để trống' })
  @IsString({ message: 'Lý do hủy phải là chuỗi ký tự' })
  @MinLength(10, { message: 'Lý do hủy tối thiểu 10 ký tự' })
  @MaxLength(500, { message: 'Lý do hủy tối đa 500 ký tự' })
  reason!: string;
}
