import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Gender } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  registerDecorator,
  ValidateIf,
  ValidateNested,
  type ValidationOptions,
} from 'class-validator';
import {
  isBirthDateTooOld,
  isFutureBirthDate,
  isValidBloodType,
  isValidPatientFullName,
} from '../utils/profile-completeness.util';
import { CreateChronicConditionDto } from './create-chronic-condition.dto';

const trimString = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export const ALLOWED_BLOOD_TYPES = [
  '',
  'A+',
  'A-',
  'B+',
  'B-',
  'AB+',
  'AB-',
  'O+',
  'O-',
] as const;

function EachChronicDiseaseMaxLength(
  maxLen: number,
  validationOptions?: ValidationOptions,
) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'eachChronicDiseaseMaxLength',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'string' || !value.trim()) return true;
          return value
            .split(/[,;]+/)
            .map((part) => part.trim())
            .filter(Boolean)
            .every((part) => part.length <= maxLen);
        },
      },
    });
  };
}
function IsNotFutureDate(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isNotFutureDate',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'string' || !value.trim()) return true;
          return !isFutureBirthDate(value);
        },
      },
    });
  };
}

function IsNotTooOldDate(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isNotTooOldDate',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'string' || !value.trim()) return true;
          return !isBirthDateTooOld(value);
        },
      },
    });
  };
}

function IsValidPatientFullName(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isValidPatientFullName',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          if (typeof value !== 'string') return false;
          return isValidPatientFullName(value);
        },
      },
    });
  };
}

function IsValidBloodType(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isValidBloodType',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          if (value === undefined || value === null || value === '') return true;
          if (typeof value !== 'string') return false;
          return isValidBloodType(value);
        },
      },
    });
  };
}

export class CreatePatientDto {
  @ApiProperty({
    description: 'Họ và tên bệnh nhân',
    example: 'Nguyễn Văn Con',
  })
  @Transform(trimString)
  @IsNotEmpty({ message: 'Vui lòng nhập họ và tên thành viên.' })
  @IsString()
  @MinLength(5, { message: 'Họ và tên phải có ít nhất 5 ký tự.' })
  @MaxLength(100)
  @IsValidPatientFullName({
    message: 'Họ và tên chỉ được chứa chữ cái và khoảng trắng hợp lệ.',
  })
  fullName!: string;

  @ApiProperty({
    description: 'Ngày tháng năm sinh (định dạng YYYY-MM-DD)',
    example: '2015-05-20',
  })
  @Transform(trimString)
  @IsNotEmpty({ message: 'Vui lòng cung cấp ngày sinh thành viên.' })
  @IsDateString(
    { strict: true },
    { message: 'Ngày sinh không đúng định dạng YYYY-MM-DD.' },
  )
  @IsNotFutureDate({ message: 'Ngày sinh không được ở tương lai.' })
  @IsNotTooOldDate({ message: 'Ngày sinh không hợp lệ (tuổi vượt quá 120 năm).' })
  dateOfBirth!: string;

  @ApiProperty({
    enum: Gender,
    description: 'Giới tính sinh học',
    example: Gender.MALE,
  })
  @IsNotEmpty({ message: 'Vui lòng chọn giới tính thành viên.' })
  @IsEnum(Gender, { message: 'Giới tính không hợp lệ.' })
  gender!: Gender;

  @ApiPropertyOptional({
    description:
      'Mối quan hệ nhân thân với chủ hộ / đại diện gia đình (BỐ, MẸ, CON, VỢ, CHỒNG, BẢN THÂN...)',
    example: 'CON',
  })
  @Transform(trimString)
  @ValidateIf(
    (o: CreatePatientDto) =>
      o.relationshipToRepresentative !== undefined ||
      typeof o.relationshipToHead !== 'string' ||
      !o.relationshipToHead.trim(),
  )
  @Transform(trimString)
  @IsNotEmpty({
    message: 'Vui lòng cung cấp quan hệ với chủ hộ / đại diện gia đình',
  })
  @IsString()
  @MaxLength(50)
  relationshipToRepresentative?: string;

  @ApiPropertyOptional({
    description:
      'Mối quan hệ nhân thân (alias của relationshipToRepresentative)',
  })
  @Transform(trimString)
  @ValidateIf(
    (o: CreatePatientDto) =>
      o.relationshipToHead !== undefined ||
      typeof o.relationshipToRepresentative !== 'string' ||
      !o.relationshipToRepresentative.trim(),
  )
  @Transform(trimString)
  @IsNotEmpty({
    message: 'Vui lòng cung cấp quan hệ với chủ hộ / đại diện gia đình',
  })
  @IsString()
  @MaxLength(50)
  relationshipToHead?: string;

  @ApiPropertyOptional({
    description: 'Nhóm máu (A+, A-, B+, B-, AB+, AB-, O+, O- hoặc rỗng)',
    example: 'O+',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @IsIn(ALLOWED_BLOOD_TYPES, {
    message: 'Nhóm máu không hợp lệ (chấp nhận A+, A-, B+, B-, AB+, AB-, O+, O-)',
  })
  @MaxLength(10)
  @IsValidBloodType({
    message: 'Nhóm máu không hợp lệ (chỉ chấp nhận A, B, AB, O kèm +/-).',
  })
  bloodType?: string;

  @ApiPropertyOptional({
    description: 'Chiều cao (cm)',
    example: 168.5,
    minimum: 30,
    maximum: 250,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'Chiều cao phải là số hợp lệ' })
  @Min(30, { message: 'Chiều cao tối thiểu là 30 cm' })
  @Max(250, { message: 'Chiều cao tối đa là 250 cm' })
  heightCm?: number | null;

  @ApiPropertyOptional({
    description: 'Cân nặng (kg)',
    example: 62.0,
    minimum: 1,
    maximum: 300,
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({}, { message: 'Cân nặng phải là số hợp lệ' })
  @Min(1, { message: 'Cân nặng tối thiểu là 1 kg' })
  @Max(300, { message: 'Cân nặng tối đa là 300 kg' })
  weightKg?: number | null;

  @ApiPropertyOptional({
    description: 'Bệnh nền đang theo dõi',
    example: 'Tăng huyết áp, Dạ dày',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(1000)
  @EachChronicDiseaseMaxLength(150, {
    message:
      'Mỗi mục bệnh nền (phân tách bằng dấu phẩy hoặc chấm phẩy) không được vượt quá 150 ký tự',
  })
  chronicDiseases?: string;

  @ApiPropertyOptional({
    description: 'Thuốc đang sử dụng thường xuyên (nếu có)',
    example: 'Amlodipine 5mg sáng 1 viên, Metformin 500mg tối 1 viên',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(2000)
  currentMedications?: string;

  @ApiPropertyOptional({
    description: 'Tiền sử phẫu thuật / nhập viện gần đây (nếu có)',
    example: 'Phẫu thuật ruột thừa năm 2021, nhập viện theo dõi huyết áp tháng 3/2025',
  })
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(2000)
  surgicalAndHospitalHistory?: string;

  @ApiPropertyOptional({
    type: [CreateChronicConditionDto],
    description: 'Danh sách bệnh nền có cấu trúc',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => CreateChronicConditionDto)
  chronicConditions?: CreateChronicConditionDto[];

  @ApiPropertyOptional({
    description: 'ID hộ gia đình (bắt buộc khi ADMIN tạo hộ)',
  })
  @IsOptional()
  @IsUUID('4')
  familyId?: string;
}
