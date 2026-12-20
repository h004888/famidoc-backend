import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  registerDecorator,
  ValidateIf,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

const SHA256_HEX_REGEX = /^[0-9a-fA-F]{64}$/;

function MinTrimmedLengthWhen(
  predicate: (obj: any) => boolean,
  minLength: number,
  validationOptions?: ValidationOptions,
) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'minTrimmedLengthWhen',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          if (!predicate(args.object)) return true;
          return typeof value === 'string' && value.trim().length >= minLength;
        },
      },
    });
  };
}

function isFamilyTerminate(obj: any): boolean {
  return obj.decision === 'REJECT' && obj.rejectAction === 'TERMINATE';
}

function isFamilyChoiceTerminate(obj: any): boolean {
  return obj.choice === 'TERMINATE';
}

export class FamilyIncidentChoiceDto {
  @ApiProperty({
    enum: ['WAIT_FACILITY', 'TERMINATE'],
    description:
      'Lựa chọn của gia đình khi nhận báo cáo sự cố bác sĩ hoặc trong khi chờ thay thế: WAIT_FACILITY (đợi CSYT đề xuất bác sĩ khác) hoặc TERMINATE (hủy hợp đồng)',
    example: 'WAIT_FACILITY',
  })
  @IsIn(['WAIT_FACILITY', 'TERMINATE'], {
    message:
      'Lựa chọn phải là WAIT_FACILITY (đợi CSYT xử lý) hoặc TERMINATE (hủy hợp đồng)',
  })
  choice!: 'WAIT_FACILITY' | 'TERMINATE';

  @ApiPropertyOptional({
    description:
      'Lý do hủy hợp đồng (bắt buộc từ 10 đến 2000 ký tự khi choice = TERMINATE)',
    example: 'Gia đình không muốn chờ đợi sắp xếp bác sĩ thay thế mới',
  })
  @ValidateIf(
    (o: FamilyIncidentChoiceDto) =>
      isFamilyChoiceTerminate(o) || o.reason !== undefined,
  )
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Lý do phải là chuỗi ký tự hợp lệ' })
  @MaxLength(2000, {
    message: 'Lý do không được vượt quá 2000 ký tự',
  })
  @MinTrimmedLengthWhen(isFamilyChoiceTerminate, 10, {
    message: 'Khi hủy hợp đồng vui lòng nêu lý do từ 10 đến 2000 ký tự',
  })
  reason?: string;
}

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
    description: 'Ghi chú chuyên môn hoặc lý do từ chối (bắt buộc tối thiểu 5 ký tự khi REJECT)',
    example: 'Đã xem hồ sơ bệnh án dọc và sẵn sàng tiếp nhận hộ gia đình',
  })
  @ValidateIf(
    (o: DoctorHandoverDecisionDto) =>
      o.decision === 'REJECT' || o.note !== undefined,
  )
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Vui lòng nhập ghi chú hoặc lý do hợp lệ' })
  @MaxLength(1000, {
    message: 'Ghi chú / lý do không được vượt quá 1000 ký tự',
  })
  @MinTrimmedLengthWhen((o: DoctorHandoverDecisionDto) => o.decision === 'REJECT', 5, {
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
  @ValidateIf(
    (o: FamilyReplacementDecisionDto) =>
      o.decision === 'APPROVE' || o.termsHash !== undefined,
  )
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsString()
  @Matches(SHA256_HEX_REGEX, {
    message: 'termsHash phải là chuỗi SHA-256 hợp lệ (64 ký tự hex)',
  })
  termsHash?: string;

  @ApiPropertyOptional({
    enum: ['WAIT_ANOTHER', 'TERMINATE'],
    description:
      'Bắt buộc khi REJECT: WAIT_ANOTHER chờ CSYT đề xuất bác sĩ khác, TERMINATE chấm dứt hợp đồng ngay',
    example: 'WAIT_ANOTHER',
  })
  @ValidateIf(
    (o: FamilyReplacementDecisionDto) =>
      o.decision === 'REJECT' || o.rejectAction !== undefined,
  )
  @IsIn(['WAIT_ANOTHER', 'TERMINATE'], {
    message:
      'Khi từ chối vui lòng chọn chờ bác sĩ khác (WAIT_ANOTHER) hoặc chấm dứt hợp đồng (TERMINATE)',
  })
  rejectAction?: 'WAIT_ANOTHER' | 'TERMINATE';

  @ApiPropertyOptional({
    description:
      'Lý do / ghi chú của gia đình. Bắt buộc từ 10 đến 2000 ký tự khi chấm dứt hợp đồng (TERMINATE), tùy chọn trong các trường hợp còn lại',
    example: 'Gia đình không còn nhu cầu tiếp tục gói chăm sóc với bác sĩ khác',
  })
  @ValidateIf(
    (o: FamilyReplacementDecisionDto) =>
      isFamilyTerminate(o) || o.reason !== undefined,
  )
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Lý do / ghi chú phải là chuỗi ký tự hợp lệ' })
  @MaxLength(2000, {
    message: 'Lý do / ghi chú không được vượt quá 2000 ký tự',
  })
  @MinTrimmedLengthWhen(isFamilyTerminate, 10, {
    message: 'Khi chấm dứt hợp đồng vui lòng nêu lý do từ 10 đến 2000 ký tự',
  })
  reason?: string;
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

export class TerminateIncidentContractDto {
  @ApiProperty({
    description: 'Lý do Quản trị viên chấm dứt hợp đồng từ hồ sơ sự cố',
    example: 'Cơ sở y tế xác nhận không còn bác sĩ phù hợp để tiếp nhận',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Vui lòng nhập lý do chấm dứt hợp đồng' })
  @Length(10, 2000, {
    message: 'Lý do chấm dứt hợp đồng phải từ 10 đến 2000 ký tự',
  })
  reason!: string;
}

export class WithdrawReplacementProposalDto {
  @ApiPropertyOptional({
    description: 'Ghi chú của Cơ sở y tế khi rút đề xuất',
    example: 'Cơ sở muốn đề xuất bác sĩ có lịch trống phù hợp hơn',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Ghi chú phải là chuỗi ký tự hợp lệ' })
  @MaxLength(1000, { message: 'Ghi chú không được vượt quá 1000 ký tự' })
  note?: string;
}

export class CloseIncidentDoctorResumedDto {
  @ApiProperty({
    description: 'Ghi chú xác nhận bác sĩ đã hồi phục và tiếp tục phụ trách',
    example: 'Bác sĩ đã xuất viện và quay lại làm việc',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Vui lòng nhập ghi chú đóng hồ sơ' })
  @Length(5, 1000, { message: 'Ghi chú đóng hồ sơ phải từ 5 đến 1000 ký tự' })
  note!: string;
}
