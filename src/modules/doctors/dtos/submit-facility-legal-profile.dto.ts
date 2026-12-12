import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsNotEmpty,
  IsDateString,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  cleanLegalText,
  normalizeLicenseNumber,
  normalizeTaxCode,
} from '../utils/facility-legal-normalize.util';

export const FACILITY_HOTLINE_REGEX =
  /^(?:(?:\+?84|0)(?:[35789]\d{8}|2\d{9})|1[89]00\d{4,6})$/;

export class SubmitFacilityLegalProfileDto {
  @ApiProperty({
    description: 'Tên pháp nhân cơ sở y tế theo Giấy phép hoạt động',
    example: 'Bệnh viện Đa khoa Quốc tế An Sinh',
  })
  @Transform(({ value }) => cleanLegalText(value))
  @IsNotEmpty({ message: 'Tên pháp nhân cơ sở y tế không được để trống' })
  @IsString()
  @MinLength(5, { message: 'Tên pháp nhân cơ sở y tế tối thiểu 5 ký tự' })
  @MaxLength(100, { message: 'Tên pháp nhân cơ sở y tế tối đa 100 ký tự' })
  @Matches(/^[\p{L}\p{M}\p{N}\s.,'&()/-]+$/u, {
    message: 'Tên pháp nhân cơ sở y tế chứa ký tự không được phép',
  })
  @Matches(/^(?!\p{N})(?=.*\p{L}).+$/u, {
    message:
      'Tên pháp nhân cơ sở y tế không được bắt đầu bằng số và phải chứa chữ cái',
  })
  facilityName!: string;

  @ApiPropertyOptional({
    description:
      'Họ và tên người đại diện pháp luật / liên hệ của cơ sở y tế (CSYT được phép chỉnh sửa)',
    example: 'Nguyễn Văn Tuấn',
  })
  @Transform(({ value }) => cleanLegalText(value))
  @IsOptional()
  @IsString()
  @MinLength(5, { message: 'Tên người đại diện tối thiểu 5 ký tự' })
  @MaxLength(100, { message: 'Tên người đại diện tối đa 100 ký tự' })
  @Matches(/^(?=.*\p{L})[\p{L}\p{M}\s'.-]+$/u, {
    message: "Tên người đại diện chỉ gồm chữ cái, khoảng trắng và dấu . ' -",
  })
  representativeName?: string;

  @ApiProperty({
    description:
      'Số Giấy phép hoạt động khám bệnh, chữa bệnh (GPHĐ) do Bộ Y tế / Sở Y tế cấp',
    example: '01293/BYT-GPHĐ',
  })
  @Transform(({ value }) => normalizeLicenseNumber(value))
  @IsNotEmpty({ message: 'Số giấy phép hoạt động không được để trống' })
  @IsString()
  @MinLength(3, { message: 'Số giấy phép tối thiểu 3 ký tự' })
  @MaxLength(50, { message: 'Số giấy phép tối đa 50 ký tự' })
  @Matches(/^[\p{L}\p{M}\p{N}\s/.-]+$/u, {
    message:
      'Số giấy phép hoạt động chỉ gồm chữ cái, chữ số, khoảng trắng và các dấu / - .',
  })
  @Matches(/\d/, {
    message: 'Số giấy phép hoạt động phải chứa ít nhất 1 chữ số',
  })
  licenseNumber!: string;

  @ApiProperty({
    description: 'Mã số thuế doanh nghiệp (10 hoặc 13 chữ số)',
    example: '0102030405',
  })
  @Transform(({ value }) => normalizeTaxCode(value))
  @IsNotEmpty({ message: 'Mã số thuế không được để trống' })
  @IsString()
  @Matches(/^\d{10}(-\d{3}|\d{3})?$/, {
    message:
      'Mã số thuế phải gồm đúng 10 chữ số hoặc 13 chữ số',
  })
  @Matches(/^(?!(\d)\1{9})/, {
    message: 'Mã số thuế không hợp lệ (không được gồm 10 chữ số giống nhau)',
  })
  taxCode!: string;

  @ApiProperty({
    description: 'Địa chỉ trụ sở chính thức của cơ sở y tế theo Giấy phép',
    example: '123 Giải Phóng, Phường Đồng Tâm, Quận Hai Bà Trưng, Hà Nội',
  })
  @Transform(({ value }) => cleanLegalText(value))
  @IsNotEmpty({ message: 'Địa chỉ trụ sở không được để trống' })
  @IsString()
  @MinLength(5, { message: 'Địa chỉ trụ sở tối thiểu 5 ký tự' })
  @MaxLength(500, { message: 'Địa chỉ trụ sở tối đa 500 ký tự' })
  @Matches(/(?:\p{L}.*){2}/u, {
    message:
      'Địa chỉ trụ sở phải có tên đường/khu vực (không được chỉ gồm chữ số hoặc ký tự đặc biệt)',
  })
  address!: string;

  @ApiPropertyOptional({
    description: 'Tỉnh/Thành phố; bắt buộc khi đổi địa chỉ',
    example: 'Thành phố Hà Nội',
  })
  @Transform(({ value }) => cleanLegalText(value))
  @IsOptional()
  @IsString({ message: 'Tỉnh/Thành phố phải là chuỗi ký tự' })
  @MaxLength(120, { message: 'Tỉnh/Thành phố tối đa 120 ký tự' })
  provinceName?: string;

  @ApiPropertyOptional({
    description: 'Phường/Xã; bắt buộc khi đổi địa chỉ',
    example: 'Phường Bạch Mai',
  })
  @Transform(({ value }) => cleanLegalText(value))
  @IsOptional()
  @IsString({ message: 'Phường/Xã phải là chuỗi ký tự' })
  @MaxLength(120, { message: 'Phường/Xã tối đa 120 ký tự' })
  wardName?: string;

  @ApiProperty({
    description: 'Số điện thoại đường dây nóng y tế (8–15 chữ số)',
    example: '19001234',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.replace(/[\s.-]+/g, '').trim() : value,
  )
  @IsNotEmpty({ message: 'Hotline không được để trống' })
  @IsString()
  @Matches(FACILITY_HOTLINE_REGEX, {
    message:
      'Hotline phải là số di động (10 số), số cố định (11 số, đầu 02) hoặc tổng đài 1800/1900 hợp lệ',
  })
  hotline!: string;

  @ApiProperty({
    description: 'Tên ngân hàng mở tài khoản phục vụ quyết toán doanh thu B2B',
    example: 'Ngân hàng TMCP Ngoại thương Việt Nam (Vietcombank)',
  })
  @Transform(({ value }) => cleanLegalText(value))
  @IsNotEmpty({ message: 'Tên ngân hàng không được để trống' })
  @IsString()
  @MaxLength(100, { message: 'Tên ngân hàng tối đa 100 ký tự' })
  @Matches(/^(?=.*\p{L})[\p{L}\p{M}\p{N}\s.,'&()/-]+$/u, {
    message: 'Tên ngân hàng không hợp lệ, vui lòng chọn từ danh sách VietQR',
  })
  bankName!: string;

  @ApiPropertyOptional({
    description: 'Mã BIN ngân hàng theo chuẩn NAPAS / VietQR (VD: 970436)',
    example: '970436',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(20)
  @Matches(/^[0-9]{4,20}$/, {
    message: 'Mã BIN ngân hàng phải gồm 4 đến 20 chữ số',
  })
  bankBin?: string;

  @ApiPropertyOptional({
    description: 'Mã viết tắt ngân hàng theo chuẩn NAPAS / VietQR (VD: VCB)',
    example: 'VCB',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() || undefined : value,
  )
  @IsOptional()
  @IsString()
  @MaxLength(20)
  @Matches(/^[A-Z0-9_-]{2,20}$/i, {
    message:
      'Mã ngân hàng chỉ gồm chữ cái, số hoặc dấu gạch ngang/dưới (2-20 ký tự)',
  })
  bankCode?: string;

  @ApiProperty({
    description:
      'Số tài khoản ngân hàng thụ hưởng của cơ sở y tế (tối đa 19 ký tự chữ/số)',
    example: '0011002233445',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.replace(/\s+/g, '').trim() : value,
  )
  @IsNotEmpty({ message: 'Số tài khoản ngân hàng không được để trống' })
  @IsString()
  @Matches(/^(?!0+$)\d{6,19}$/, {
    message:
      'Số tài khoản ngân hàng chỉ gồm chữ số (6–19 số) và không chỉ gồm số 0',
  })
  bankAccountNumber!: string;

  @ApiProperty({
    description:
      'Tên chủ tài khoản (phải đúng tên pháp nhân hoặc người đại diện hợp pháp)',
    example: 'CONG TY CO PHAN BENH VIEN AN SINH',
  })
  @Transform(({ value }) =>
    typeof value === 'string'
      ? value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'D')
        .replace(/\s+/g, ' ')
        .trim()
        .toUpperCase()
      : value,
  )
  @IsNotEmpty({ message: 'Tên chủ tài khoản không được để trống' })
  @IsString()
  @MinLength(2, { message: 'Tên chủ tài khoản tối thiểu 2 ký tự' })
  @MaxLength(100, { message: 'Tên chủ tài khoản tối đa 100 ký tự' })
  @Matches(/^(?=.*[A-Z])[A-Z0-9 .,&()'-]+$/, {
    message:
      "Tên chủ tài khoản chỉ gồm chữ in hoa không dấu, chữ số, khoảng trắng và các dấu . , & ( ) ' -",
  })
  bankAccountHolder!: string;

  @ApiProperty({
    description: 'Cơ quan cấp Giấy phép hoạt động KBCB',
    example: 'Bộ Y tế - Cục Quản lý Khám chữa bệnh',
  })
  @Transform(({ value }) => cleanLegalText(value))
  @IsNotEmpty({ message: 'Cơ quan cấp giấy phép không được để trống' })
  @IsString()
  @MinLength(2, { message: 'Cơ quan cấp giấy phép tối thiểu 2 ký tự' })
  @MaxLength(255, { message: 'Cơ quan cấp giấy phép tối đa 255 ký tự' })
  @Matches(/^[\p{L}\p{M}\p{N}\s.,()/&-]+$/u, {
    message: 'Cơ quan cấp giấy phép chứa ký tự không được phép',
  })
  @Matches(/(?:\p{L}.*){2}/u, {
    message: 'Cơ quan cấp giấy phép phải chứa ít nhất 2 chữ cái',
  })
  licenseIssuer!: string;

  @ApiProperty({
    description: 'Ngày cấp Giấy phép hoạt động KBCB (YYYY-MM-DD)',
    example: '2024-05-15',
  })
  @IsNotEmpty({ message: 'Ngày cấp giấy phép không được để trống' })
  @IsDateString(
    { strict: true },
    { message: 'Ngày cấp giấy phép phải theo định dạng YYYY-MM-DD hợp lệ' },
  )
  licenseDate!: string;
}
