import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class UpdateDrugCatalogDto {
  @IsOptional()
  @IsString({ message: 'Số GPLH phải là chuỗi ký tự.' })
  @MaxLength(50, { message: 'Số GPLH tối đa 50 ký tự.' })
  registrationNumber?: string;

  @IsOptional()
  @IsString({ message: 'Tên thuốc phải là chuỗi ký tự.' })
  @MinLength(1, { message: 'Tên thuốc không được để trống.' })
  @MaxLength(255, { message: 'Tên thuốc tối đa 255 ký tự.' })
  brandName?: string;

  @IsOptional()
  @IsString({ message: 'Hoạt chất phải là chuỗi ký tự.' })
  @MinLength(1, { message: 'Hoạt chất không được để trống.' })
  @MaxLength(500, { message: 'Hoạt chất tối đa 500 ký tự.' })
  activeIngredient?: string;

  @IsOptional()
  @IsString({ message: 'Hàm lượng phải là chuỗi ký tự.' })
  @MinLength(1, { message: 'Hàm lượng không được để trống.' })
  @MaxLength(255, { message: 'Hàm lượng tối đa 255 ký tự.' })
  strength?: string;

  @IsOptional()
  @IsString({ message: 'Dạng bào chế phải là chuỗi ký tự.' })
  @MinLength(1, { message: 'Dạng bào chế không được để trống.' })
  @MaxLength(150, { message: 'Dạng bào chế tối đa 150 ký tự.' })
  dosageForm?: string;

  @IsOptional()
  @IsString({ message: 'Đơn vị phải là chuỗi ký tự.' })
  @MinLength(1, { message: 'Đơn vị không được để trống.' })
  @MaxLength(50, { message: 'Đơn vị tối đa 50 ký tự.' })
  unit?: string;
}
