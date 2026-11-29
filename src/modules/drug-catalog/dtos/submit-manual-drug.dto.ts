import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class SubmitManualDrugDto {
  @IsOptional()
  @IsString({ message: 'Số GPLH phải là chuỗi ký tự.' })
  @MaxLength(50, { message: 'Số GPLH tối đa 50 ký tự.' })
  registrationNumber?: string;

  @IsString({ message: 'Vui lòng nhập tên thuốc.' })
  @MinLength(1, { message: 'Vui lòng nhập tên thuốc.' })
  @MaxLength(255, { message: 'Tên thuốc tối đa 255 ký tự.' })
  brandName!: string;

  @IsString({ message: 'Vui lòng nhập hoạt chất.' })
  @MinLength(1, { message: 'Vui lòng nhập hoạt chất.' })
  @MaxLength(500, { message: 'Hoạt chất tối đa 500 ký tự.' })
  activeIngredient!: string;

  @IsString({ message: 'Vui lòng nhập hàm lượng.' })
  @MinLength(1, { message: 'Vui lòng nhập hàm lượng.' })
  @MaxLength(255, { message: 'Hàm lượng tối đa 255 ký tự.' })
  strength!: string;

  @IsString({ message: 'Vui lòng nhập dạng bào chế.' })
  @MinLength(1, { message: 'Vui lòng nhập dạng bào chế.' })
  @MaxLength(150, { message: 'Dạng bào chế tối đa 150 ký tự.' })
  dosageForm!: string;

  @IsString({ message: 'Vui lòng nhập đơn vị.' })
  @MinLength(1, { message: 'Vui lòng nhập đơn vị.' })
  @MaxLength(50, { message: 'Đơn vị tối đa 50 ký tự.' })
  unit!: string;
}
