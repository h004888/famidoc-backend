import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ComplaintStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { FieldFor } from '../../../core/validation/field-for.decorator';

export const COMPLAINT_CATEGORIES = [
  'DOCTOR_ABSENT',
  'MISSED_VISIT',
  'CLINICAL_QUALITY',
  'ATTITUDE',
  'UNAUTHORIZED_FEE',
  'PLATFORM_SYSTEM_ERROR',
  'FAMILY_UNCOOPERATIVE',
  'FAMILY_NO_SHOW',
  'FAMILY_INAPPROPRIATE_BEHAVIOR',
  'B2B_CONTRACT_REVISION',
  'FACILITY_TIER_DISPUTE',
  'B2B_PRICING_DISPUTE',
  'OTHER',
] as const;

export const FACILITY_B2B_COMPLAINT_CATEGORIES = [
  'B2B_CONTRACT_REVISION',
  'FACILITY_TIER_DISPUTE',
  'B2B_PRICING_DISPUTE',
  'OTHER',
] as const;

export class ListComplaintsQueryDto {
  @ApiPropertyOptional({
    enum: ComplaintStatus,
    description: 'Lọc danh sách khiếu nại theo trạng thái xử lý',
  })
  @IsOptional()
  @IsEnum(ComplaintStatus, { message: 'Trạng thái khiếu nại không hợp lệ.' })
  status?: ComplaintStatus;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Số trang phải là số nguyên.' })
  @Min(1, { message: 'Số trang phải từ 1 trở lên.' })
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'Số bản ghi mỗi trang phải là số nguyên.' })
  @Min(1, { message: 'Số bản ghi mỗi trang phải từ 1 trở lên.' })
  @Max(50, { message: 'Số bản ghi mỗi trang tối đa là 50.' })
  limit?: number = 20;

  @ApiPropertyOptional({
    description: 'Lọc danh sách khiếu nại theo hợp đồng chăm sóc',
  })
  @IsOptional()
  @IsUUID('4', { message: 'ID hợp đồng không đúng định dạng UUID hợp lệ.' })
  contractId?: string;
}

export class SubmitIncidentComplaintDto {
  @ApiPropertyOptional({
    description: 'UUID của hợp đồng dịch vụ y tế 4 bên (bắt buộc với Gia đình và Bác sĩ)',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsOptional()
  @IsUUID('4', { message: 'ID hợp đồng không đúng định dạng UUID hợp lệ.' })
  contractId?: string;

  @ApiPropertyOptional({
    description: 'UUID của hợp đồng hợp tác 2 bên B2B (bắt buộc khi Cơ sở y tế gửi khiếu nại lên nền tảng)',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsOptional()
  @IsUUID('4', { message: 'ID hợp đồng 2 bên không đúng định dạng UUID hợp lệ.' })
  b2bContractId?: string;

  @ApiPropertyOptional({
    description: 'UUID lượt khám xảy ra sự cố (nếu có)',
    example: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  })
  @IsOptional()
  @IsUUID('4', { message: 'ID lượt khám không đúng định dạng UUID hợp lệ.' })
  encounterId?: string;

  @ApiProperty({
    enum: COMPLAINT_CATEGORIES,
    description: 'Danh mục khiếu nại / sự cố',
    example: 'MISSED_VISIT',
  })
  @IsIn(COMPLAINT_CATEGORIES, {
    message: 'Danh mục khiếu nại không nằm trong danh sách hỗ trợ.',
  })
  category!: string;

  @ApiProperty({
    description:
      'Mô tả chi tiết nội dung sự cố / phản ánh khiếu nại (10 - 4000 ký tự)',
    example: 'Bác sĩ không đến khám theo đúng lịch hẹn đã thống nhất trước đó.',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Mô tả nội dung khiếu nại phải là chuỗi ký tự.' })
  @Length(10, 4000, {
    message: 'Mô tả nội dung khiếu nại phải từ 10 đến 4000 ký tự.',
  })
  description!: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Danh sách khóa tệp tài liệu / hình ảnh bằng chứng đính kèm',
    example: ['complaints/evidence_1.jpg'],
  })
  @IsOptional()
  @IsArray({ message: 'Danh sách tệp bằng chứng phải là mảng chuỗi.' })
  @ArrayMaxSize(5, { message: 'Tối đa đính kèm 5 tệp bằng chứng.' })
  @ArrayUnique({ message: 'Danh sách tệp bằng chứng bị trùng lặp.' })
  @IsString({
    each: true,
    message: 'Mỗi khóa tệp bằng chứng phải là chuỗi ký tự.',
  })
  @Length(1, 300, {
    each: true,
    message: 'Khóa tệp bằng chứng phải từ 1 đến 300 ký tự.',
  })
  evidenceKeys?: string[];
}

export class ResolveComplaintDto {
  @ApiProperty({
    enum: [
      'INVESTIGATE',
      'DOCTOR_RESPONSE',
      'FAMILY_RESPONSE',
      'FACILITY_RESPONSE',
      'RESOLVE',
      'CLOSE',
    ],
    description:
      'Hành động xử lý khiếu nại (INVESTIGATE: Admin xác nhận khiếu nại, DOCTOR_RESPONSE: bác sĩ giải trình, FAMILY_RESPONSE: gia đình giải trình, FACILITY_RESPONSE: CSYT xác minh, RESOLVE: giải quyết, CLOSE: đóng / người gửi xác nhận đóng)',
    example: 'RESOLVE',
  })
  @IsIn(
    [
      'INVESTIGATE',
      'DOCTOR_RESPONSE',
      'FAMILY_RESPONSE',
      'FACILITY_RESPONSE',
      'RESOLVE',
      'CLOSE',
    ],
    {
      message: 'Hành động xử lý khiếu nại không hợp lệ.',
    },
  )
  action!: string;

  @ApiPropertyOptional({
    description:
      'Bắt buộc với DOCTOR_RESPONSE, FAMILY_RESPONSE, FACILITY_RESPONSE và RESOLVE. Các bước mở hoặc đóng hồ sơ không cần ghi chú.',
    example:
      'Đã nhắc nhở bác sĩ và sắp xếp lịch khám bù cho gia đình trong tuần này.',
  })
  @ValidateIf(
    (dto, value) =>
      value !== undefined ||
      dto.action === 'DOCTOR_RESPONSE' ||
      dto.action === 'FAMILY_RESPONSE' ||
      dto.action === 'FACILITY_RESPONSE' ||
      dto.action === 'RESOLVE',
  )
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Nội dung ghi chú / giải trình / giải quyết phải là chuỗi ký tự.' })
  @Length(10, 4000, {
    message: 'Nội dung ghi chú / giải trình / giải quyết phải từ 10 đến 4000 ký tự.',
  })
  notes?: string;

  @ApiPropertyOptional({
    description:
      'Danh sách khóa tệp bằng chứng giải trình (tối đa 5 tệp, dùng khi action là DOCTOR_RESPONSE hoặc FAMILY_RESPONSE)',
    type: [String],
    example: ['user-id/complaints/1796712599071-123456.png'],
  })
  @FieldFor('action', ['DOCTOR_RESPONSE', 'FAMILY_RESPONSE'])
  @IsOptional()
  @IsArray({ message: 'Danh sách tệp bằng chứng phải là mảng chuỗi.' })
  @ArrayMaxSize(5, { message: 'Tối đa đính kèm 5 tệp bằng chứng.' })
  @ArrayUnique({ message: 'Danh sách tệp bằng chứng bị trùng lặp.' })
  @IsString({
    each: true,
    message: 'Mỗi khóa tệp bằng chứng phải là chuỗi ký tự.',
  })
  @Length(1, 300, {
    each: true,
    message: 'Khóa tệp bằng chứng phải từ 1 đến 300 ký tự.',
  })
  evidenceKeys?: string[];

  // Chỉ có biện pháp phi tài chính; không có trường tiền hoàn/bồi thường.
  @ApiPropertyOptional({
    enum: [
      'NO_VIOLATION',
      'WARNING',
      'SERVICE_CORRECTION',
      'REFERRED_TO_FACILITY',
      'ACCEPTED_REASON',
    ],
    description: 'Kết quả phân định khiếu nại (bắt buộc khi action là RESOLVE)',
    example: 'SERVICE_CORRECTION',
  })
  @FieldFor('action', ['RESOLVE'])
  @IsIn(
    [
      'NO_VIOLATION',
      'WARNING',
      'SERVICE_CORRECTION',
      'REFERRED_TO_FACILITY',
      'ACCEPTED_REASON',
    ],
    { message: 'Kết quả phân định khiếu nại không hợp lệ.' },
  )
  outcome?: string;

  @ApiPropertyOptional({
    enum: ['REFUND_ONLY', 'RESCHEDULE_MAKEUP'],
    description:
      'Phương án bồi hoàn buổi khám (áp dụng khi giải quyết lỗi nền tảng PLATFORM_SYSTEM_ERROR hoặc sự cố ca Video): chỉ hoàn lượt hay tự động tạo lịch khám bù.',
  })
  @FieldFor('action', ['RESOLVE'])
  @IsOptional()
  @IsIn(['REFUND_ONLY', 'RESCHEDULE_MAKEUP'], {
    message: 'Phương án hồi buổi khám không hợp lệ.',
  })
  recoveryMode?: 'REFUND_ONLY' | 'RESCHEDULE_MAKEUP';

  @ApiPropertyOptional({
    description:
      'Chỉ với action RESOLVE: Admin giải quyết khi CSYT chưa gửi biên bản xác minh sau 24 giờ kể từ lúc xác nhận khiếu nại.',
  })
  @FieldFor('action', ['RESOLVE'], false)
  @IsBoolean({ message: 'Cờ bỏ qua xác minh CSYT phải là true hoặc false.' })
  skipFacilityReview?: boolean;

  @ApiPropertyOptional({
    description:
      'Chỉ với action RESOLVE (DOCTOR_ABSENT, kết quả WARNING/SERVICE_CORRECTION/ACCEPTED_REASON): số ngày (1-7) cho phép xếp/đổi lịch khám bù sau ngày hết hạn hợp đồng. Không thay đổi endDate của hợp đồng.',
    minimum: 1,
    maximum: 7,
  })
  @FieldFor('action', ['RESOLVE'], false)
  @IsInt({ message: 'Số ngày gia hạn khám bù phải là số nguyên.' })
  @Min(1, { message: 'Số ngày gia hạn khám bù tối thiểu là 1.' })
  @Max(7, { message: 'Số ngày gia hạn khám bù tối đa là 7.' })
  makeupGraceDays?: number;
}

export class DownloadComplaintEvidenceQueryDto {
  @ApiProperty({
    description: 'Khóa tệp bằng chứng đã lưu trong hồ sơ khiếu nại',
    example: 'user-id/complaints/1796712599071-556843188.png',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Đường dẫn tệp bằng chứng không hợp lệ.' })
  @Length(3, 500, { message: 'Đường dẫn tệp bằng chứng không hợp lệ.' })
  key!: string;
}

export class PostComplaintMessageDto {
  @ApiProperty({
    description: 'Nội dung trao đổi / thương lượng giữa Cơ sở y tế và Admin (2 - 4000 ký tự)',
    example: 'Đề xuất điều chỉnh hạng cơ sở sang Hạng I và cập nhật lại phụ thu hợp đồng 2 bên.',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString({ message: 'Nội dung trao đổi phải là chuỗi ký tự.' })
  @Length(2, 4000, {
    message: 'Nội dung trao đổi phải từ 2 đến 4000 ký tự.',
  })
  body!: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Danh sách khóa tệp đính kèm (tối đa 5 tệp)',
  })
  @IsOptional()
  @IsArray({ message: 'Danh sách tệp đính kèm phải là mảng chuỗi.' })
  @ArrayMaxSize(5, { message: 'Tối đa đính kèm 5 tệp trong mỗi tin nhắn.' })
  @ArrayUnique({ message: 'Danh sách tệp đính kèm bị trùng lặp.' })
  @IsString({
    each: true,
    message: 'Mỗi khóa tệp đính kèm phải là chuỗi ký tự.',
  })
  @Length(1, 300, {
    each: true,
    message: 'Khóa tệp đính kèm phải từ 1 đến 300 ký tự.',
  })
  evidenceKeys?: string[];
}
