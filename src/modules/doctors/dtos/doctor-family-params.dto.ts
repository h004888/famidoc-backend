import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';

export class DoctorFamilyParamsDto {
  @ApiProperty({
    description: 'Mã hợp đồng chăm sóc (UUID, ưu tiên contractId)',
  })
  @IsUUID('all', { message: 'Mã hợp đồng chăm sóc không hợp lệ.' })
  contractId!: string;
}
