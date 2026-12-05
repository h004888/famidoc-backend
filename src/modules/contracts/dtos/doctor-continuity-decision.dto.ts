import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

const SHA256_HEX_REGEX = /^[0-9a-fA-F]{64}$/;

export class ProposeReplacementDoctorDto {
  @ApiProperty({
    description: 'UUID của bác sĩ thay thế thuộc cùng cơ sở y tế',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsUUID('4', { message: 'doctorId phải là UUID v4 hợp lệ' })
  doctorId!: string;

  @ApiPropertyOptional({
    description: 'Ghi chú của Cơ sở y tế khi đề xuất bác sĩ thay thế',
    example: 'Bác sĩ cùng chuyên khoa Y học gia đình, kinh nghiệm tương đương',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(1000)
  note?: string;
}

export class DoctorHandoverDecisionDto {
  @ApiProperty({
    enum: ['ACCEPT', 'REJECT'],
    description: 'Quyết định tiếp nhận bàn giao của bác sĩ được đề xuất',
    example: 'ACCEPT',
  })
  @IsIn(['ACCEPT', 'REJECT'], {
    message: 'Quyết định phải là ACCEPT hoặc REJECT',
  })
  decision!: 'ACCEPT' | 'REJECT';

  @ApiPropertyOptional({
    description: 'Ghi chú chuyên môn hoặc lý do từ chối (bắt buộc khi REJECT)',
    example: 'Đã xem hồ sơ bệnh án dọc và sẵn sàng tiếp nhận hộ gia đình',
  })
  @ValidateIf(
    (o: DoctorHandoverDecisionDto) =>
      o.decision === 'REJECT' || (o.note !== undefined && o.note !== ''),
  )
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Vui lòng nhập ghi chú hoặc lý do hợp lệ' })
  @Length(5, 1000, {
    message: 'Ghi chú / lý do từ chối phải có độ dài từ 5 đến 1000 ký tự',
  })
  note?: string;
}

export class FamilyReplacementDecisionDto {
  @ApiProperty({
    enum: ['APPROVE', 'REJECT'],
    description: 'Quyết định đồng thuận của Đại diện hộ gia đình (Bên A)',
    example: 'APPROVE',
  })
  @IsIn(['APPROVE', 'REJECT'], {
    message: 'Quyết định phải là APPROVE hoặc REJECT',
  })
  decision!: 'APPROVE' | 'REJECT';

  @ApiPropertyOptional({
    description:
      'Mã băm SHA-256 của bản điều khoản bàn giao bác sĩ thay thế (bắt buộc khi APPROVE)',
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  })
  @ValidateIf((o: FamilyReplacementDecisionDto) => o.decision === 'APPROVE')
  @IsString()
  @Matches(SHA256_HEX_REGEX, {
    message: 'termsHash phải là chuỗi SHA-256 hợp lệ (64 ký tự hex)',
  })
  termsHash?: string;

  @ApiPropertyOptional({
    description: 'Lý do từ chối bác sĩ thay thế (bắt buộc khi REJECT)',
    example: 'Gia đình mong muốn bác sĩ có chuyên sâu hơn về nội tim mạch',
  })
  @ValidateIf((o: FamilyReplacementDecisionDto) => o.decision === 'REJECT')
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(5, 1000, {
    message: 'Khi từ chối vui lòng nêu lý do từ 5 đến 1000 ký tự',
  })
  reason?: string;

  @ApiPropertyOptional({
    description:
      'Khi từ chối: true để yêu cầu CSYT đề xuất bác sĩ khác (quay lại OPEN), false để chuyển trạng thái ESCALATED_NO_REPLACEMENT',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  requestAnotherDoctor?: boolean;
}

export class EscalateIncidentDto {
  @ApiProperty({
    description: 'Lý do không thể bố trí bác sĩ thay thế tương đương',
    example: 'Tất cả bác sĩ còn lại của cơ sở đều đã đạt giới hạn hộ gia đình',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(10, 2000, {
    message: 'Lý do chuyển xử lý tiếp phải từ 10 đến 2000 ký tự',
  })
  reason!: string;
}
