import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';
import { cleanSingleLine } from '../utils/doctor-provision-validation.util';

export class DeleteFacilityDoctorDto {
  @ApiProperty({
    description: 'Lý do xóa tài khoản bác sĩ (5–500 ký tự)',
    example: 'Tạo nhầm email đăng nhập cho bác sĩ mới.',
  })
  @Transform(({ value }) => cleanSingleLine(value))
  @IsNotEmpty({ message: 'Lý do xóa bác sĩ không được để trống' })
  @IsString({ message: 'Lý do xóa phải là chuỗi ký tự' })
  @MinLength(5, { message: 'Lý do xóa tối thiểu 5 ký tự' })
  @MaxLength(500, { message: 'Lý do xóa tối đa 500 ký tự' })
  reason!: string;
}

export class SuspendFacilityDoctorDto {
  @ApiProperty({
    description: 'Lý do ngừng công tác bác sĩ (5–500 ký tự)',
    example: 'Bác sĩ chuyển công tác sang đơn vị khác.',
  })
  @Transform(({ value }) => cleanSingleLine(value))
  @IsNotEmpty({ message: 'Lý do ngừng công tác không được để trống' })
  @IsString({ message: 'Lý do ngừng công tác phải là chuỗi ký tự' })
  @MinLength(5, { message: 'Lý do ngừng công tác tối thiểu 5 ký tự' })
  @MaxLength(500, { message: 'Lý do ngừng công tác tối đa 500 ký tự' })
  reason!: string;
}
