import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { BaseApiException } from '../../../../core/exceptions/api.exception';
import {
  ValidationErrorCode,
  ValidationIssue,
} from '../../../../core/constants/error-codes.constant';
import {
  USERS_REPOSITORY_TOKEN,
  type IUsersRepository,
} from '../../repositories/interfaces/users.repository.interface';
import type { IUsersService } from '../interfaces/users.service.interface';
import type { UpdateProfileDto } from '../../dtos/update-profile.dto';

@Injectable()
export class UsersServiceImpl implements IUsersService {
  constructor(
    @Inject(USERS_REPOSITORY_TOKEN)
    private readonly repository: IUsersRepository,
  ) {}

  async getCurrentUserProfile(userId: string) {
    const user = await this.repository.findProfile(userId);
    if (!user) {
      throw new BaseApiException({
        status: HttpStatus.NOT_FOUND,
        errorCode: ValidationIssue.NOT_FOUND,
        message: 'Không tìm thấy thông tin tài khoản người dùng.',
      });
    }
    return user;
  }

  updateUserProfile(userId: string, dto: UpdateProfileDto) {
    const hasAnyField =
      dto.fullName !== undefined ||
      dto.avatarUrl !== undefined ||
      dto.address !== undefined ||
      dto.birthDate !== undefined ||
      dto.gender !== undefined ||
      dto.bloodType !== undefined ||
      dto.allergies !== undefined;

    if (!hasAnyField) {
      throw new BaseApiException({
        status: HttpStatus.BAD_REQUEST,
        errorCode: ValidationErrorCode.VALIDATION_FAILED,
        message: 'Vui lòng cung cấp ít nhất một trường thông tin cần cập nhật.',
      });
    }
    // userId luôn lấy từ JWT guard; không có tham số để sửa hồ sơ người khác.
    return this.repository.updateUserProfile(userId, dto);
  }
}
