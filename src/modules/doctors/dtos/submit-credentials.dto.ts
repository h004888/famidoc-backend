import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { DoctorCredentialType, DoctorDegree } from '@prisma/client';
import {
  cleanMultiline,
  cleanSingleLine,
  DOCTOR_ACADEMIC_TITLE_MAX,
  DOCTOR_BIO_MAX,
  DOCTOR_EXPERIENCE_MAX,
  DOCTOR_NAME_MAX,
  DOCTOR_NAME_MIN,
  DOCTOR_NAME_REGEX,
  DOCTOR_SPECIALTY_MAX,
} from '../utils/doctor-provision-validation.util';
import {
  CREDENTIAL_ISSUER_MAX,
  CREDENTIAL_NUMBER_MAX,
  DOCTOR_CREDENTIAL_MAX_FILES,
} from '../utils/doctor-credential-validation.util';

const toCleanString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? cleanSingleLine(value) : value;

export class CredentialItemDto {
  @ApiProperty({
    enum: DoctorCredentialType,
    example: DoctorCredentialType.PRACTICE_LICENSE_CCHN,
    description:
      'Loại giấy tờ chuyên môn (PRACTICE_LICENSE_CCHN, FAMILY_MEDICINE_CERT, DEGREE)',
  })
  @IsEnum(DoctorCredentialType, {
    message: 'Loại chứng chỉ/bằng cấp không hợp lệ',
  })
  credentialType!: DoctorCredentialType;

  @ApiProperty({
    example: '004128/BYT-CCHN',
    description: 'Số chứng chỉ / mã hiệu bằng cấp (tối đa 100 ký tự)',
  })
  @Transform(toCleanString)
  @IsString({ message: 'Số hiệu giấy tờ phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Số hiệu giấy tờ không được để trống' })
  @MaxLength(CREDENTIAL_NUMBER_MAX, {
    message: `Số hiệu giấy tờ tối đa ${CREDENTIAL_NUMBER_MAX} ký tự`,
  })
  certificateNumber!: string;

  @ApiProperty({
    example: '2020-05-15',
    description: 'Ngày cấp (định dạng YYYY-MM-DD)',
  })
  @Transform(toCleanString)
  @IsNotEmpty({ message: 'Ngày cấp không được để trống' })
  @IsISO8601(
    { strict: true },
    { message: 'Ngày cấp phải theo định dạng YYYY-MM-DD' },
  )
  issueDate!: string;

  @ApiProperty({
    example: 'Sở Y tế Hà Nội',
    description: 'Cơ quan có thẩm quyền cấp (tối đa 200 ký tự)',
  })
  @Transform(toCleanString)
  @IsString({ message: 'Cơ quan cấp phải là chuỗi ký tự' })
  @IsNotEmpty({ message: 'Cơ quan cấp không được để trống' })
  @MaxLength(CREDENTIAL_ISSUER_MAX, {
    message: `Cơ quan cấp tối đa ${CREDENTIAL_ISSUER_MAX} ký tự`,
  })
  issuingAuthority!: string;

  @ApiPropertyOptional({
    type: [String],
    description: `ID các tệp scan đã nộp trước đó muốn GIỮ LẠI (tối đa ${DOCTOR_CREDENTIAL_MAX_FILES}). Bỏ trống: giữ toàn bộ nếu không tải tệp mới, thay toàn bộ nếu có tải tệp mới.`,
  })
  @IsOptional()
  @IsArray({ message: 'Danh sách tệp giữ lại không hợp lệ' })
  @ArrayMaxSize(DOCTOR_CREDENTIAL_MAX_FILES, {
    message: `Mỗi giấy tờ chỉ được tối đa ${DOCTOR_CREDENTIAL_MAX_FILES} tệp scan`,
  })
  @IsString({ each: true, message: 'Mã tệp giữ lại không hợp lệ' })
  @MaxLength(64, { each: true, message: 'Mã tệp giữ lại không hợp lệ' })
  keepFileIds?: string[];

  @ApiPropertyOptional({
    description:
      'Không dùng — đường dẫn tệp do hệ thống tự sinh từ tệp scan tải lên',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  fileUrl?: string;
}

export class SubmitDoctorCredentialsDto {
  @ApiPropertyOptional({
    description: 'Họ và tên đầy đủ của bác sĩ (bỏ trống thì giữ nguyên giá trị hiện tại)',
    example: 'Phan Văn Minh',
  })
  @IsOptional()
  @Transform(toCleanString)
  @IsString({ message: 'Tên bác sĩ phải là chuỗi ký tự' })
  @MinLength(DOCTOR_NAME_MIN, {
    message: `Họ và tên bác sĩ phải từ ${DOCTOR_NAME_MIN} đến ${DOCTOR_NAME_MAX} ký tự`,
  })
  @MaxLength(DOCTOR_NAME_MAX, {
    message: `Họ và tên bác sĩ phải từ ${DOCTOR_NAME_MIN} đến ${DOCTOR_NAME_MAX} ký tự`,
  })
  @Matches(DOCTOR_NAME_REGEX, {
    message:
      "Họ và tên bác sĩ chỉ gồm chữ cái, khoảng trắng và dấu . ' - (không chứa chữ số hoặc ký tự đặc biệt)",
  })
  doctorName?: string;

  @ApiPropertyOptional({
    description:
      'Học hàm / học vị chuẩn: BS, BSNT, ThS.BS, BS.CKI, BS.CKII, TS.BS, PGS.TS.BS, GS.TS.BS. Bỏ trống thì giữ giá trị hiện tại.',
    example: 'BS.CKI',
  })
  @IsOptional()
  @Transform(toCleanString)
  @IsString({ message: 'Học hàm / học vị phải là chuỗi ký tự' })
  @MaxLength(DOCTOR_ACADEMIC_TITLE_MAX, {
    message: `Học hàm / học vị tối đa ${DOCTOR_ACADEMIC_TITLE_MAX} ký tự`,
  })
  academicTitle?: string;

  @ApiPropertyOptional({
    enum: DoctorDegree,
    description:
      'Chỉ Quản trị viên được đặt. Với bác sĩ, hệ thống luôn tự suy ra từ học hàm/học vị.',
  })
  @IsOptional()
  @IsEnum(DoctorDegree, { message: 'Trình độ chuẩn không hợp lệ' })
  doctorDegree?: DoctorDegree;

  @ApiPropertyOptional({
    description:
      'Chuyên khoa hành nghề (phải khớp danh mục chuyên khoa). Ưu tiên dùng specialtyIds.',
    example: 'Y học gia đình',
  })
  @IsOptional()
  @Transform(toCleanString)
  @IsString({ message: 'Chuyên khoa phải là chuỗi ký tự' })
  @MaxLength(DOCTOR_SPECIALTY_MAX, {
    message: `Chuyên khoa tối đa ${DOCTOR_SPECIALTY_MAX} ký tự`,
  })
  specialty?: string;

  @ApiPropertyOptional({
    description: 'Chỉ Quản trị viên được đặt: UUID hạng lâm sàng từ danh mục',
  })
  @IsOptional()
  @IsUUID('4', { message: 'Hạng lâm sàng không hợp lệ' })
  clinicalTierId?: string;

  @ApiPropertyOptional({ description: 'UUID học vị bác sĩ từ danh mục' })
  @IsOptional()
  @IsUUID('4', { message: 'Học vị đã chọn không hợp lệ' })
  degreeId?: string;

  @ApiPropertyOptional({ description: 'UUID học hàm bác sĩ từ danh mục' })
  @IsOptional()
  @IsUUID('4', { message: 'Học hàm đã chọn không hợp lệ' })
  academicTitleId?: string;

  @ApiPropertyOptional({
    description: 'Danh sách UUID chuyên khoa từ danh mục (phần tử đầu là chuyên khoa chính)',
    type: [String],
  })
  @IsOptional()
  @Transform(({ value }) => {
    let parsed = value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) return undefined;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = [trimmed];
      }
    }
    if (Array.isArray(parsed)) {
      return parsed
        .map((item) => (typeof item === 'string' ? item.trim() : item))
        .filter((item) => item !== '');
    }
    return parsed;
  })
  @IsArray({ message: 'Danh sách chuyên khoa không hợp lệ' })
  @ArrayUnique({ message: 'Danh sách chuyên khoa bị trùng lặp' })
  @IsUUID('4', { each: true, message: 'Chuyên khoa đã chọn không hợp lệ' })
  specialtyIds?: string[];

  @ApiPropertyOptional({
    description: `Số năm kinh nghiệm hành nghề (0 - ${DOCTOR_EXPERIENCE_MAX})`,
    example: 6,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed === '') return undefined;
      return /^-?\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : trimmed;
    }
    return value;
  })
  @IsInt({ message: 'Số năm kinh nghiệm phải là số nguyên' })
  @Min(0, { message: 'Số năm kinh nghiệm không thể âm' })
  @Max(DOCTOR_EXPERIENCE_MAX, {
    message: `Số năm kinh nghiệm tối đa ${DOCTOR_EXPERIENCE_MAX} năm`,
  })
  experienceYears?: number;

  @ApiPropertyOptional({
    description: `Tiểu sử chuyên môn & kinh nghiệm công tác (tối đa ${DOCTOR_BIO_MAX} ký tự). Gửi chuỗi rỗng để xoá.`,
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? cleanMultiline(value) : value,
  )
  @IsString({ message: 'Tiểu sử phải là chuỗi ký tự' })
  @MaxLength(DOCTOR_BIO_MAX, {
    message: `Tiểu sử tối đa ${DOCTOR_BIO_MAX} ký tự`,
  })
  bio?: string;

  @ApiProperty({
    type: [CredentialItemDto],
    description:
      'Danh sách đầy đủ 3 loại văn bằng chứng chỉ: CCHN, Bằng tốt nghiệp, Chứng nhận Y học gia đình',
  })
  @Transform(({ value }) => {
    let parsed = value;
    if (typeof value === 'string') {
      try {
        parsed = JSON.parse(value);
      } catch {
        return value;
      }
    }
    if (Array.isArray(parsed)) {
      return parsed.map((item) =>
        item && typeof item === 'object'
          ? plainToInstance(CredentialItemDto, item)
          : item,
      );
    }
    return parsed;
  })
  @IsArray({ message: 'Danh sách giấy tờ chuyên môn không hợp lệ' })
  @ArrayMinSize(3, {
    message:
      'Bác sĩ phải nộp đủ 3 loại giấy tờ: CCHN, Bằng chuyên môn và Chứng chỉ Y học gia đình',
  })
  @ArrayMaxSize(3, {
    message: 'Chỉ nộp đúng 3 loại giấy tờ: CCHN, Bằng chuyên môn và Chứng chỉ Y học gia đình',
  })
  @ValidateNested({ each: true })
  @Type(() => CredentialItemDto)
  credentials!: CredentialItemDto[];
}
