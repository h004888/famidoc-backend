import { HttpStatus, Injectable } from '@nestjs/common';
import {
  DoctorErrorCode,
  ValidationIssue,
} from '../../../core/constants/error-codes.constant';
import { PrismaService } from '../../../core/database/prisma.service';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import { StorageService } from '../../../core/services/storage.service';
import {
  deleteAvatarQuietly,
  uploadAvatarFile,
} from '../../../core/services/avatar-storage.util';
import { validateUploadedImageFile } from '../../../core/validation/image-file.validator';
import { resolveAvatarUrl } from '../../../shared/utils/avatar-url.util';

@Injectable()
export class AvatarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async updateMyAvatar(
    userId: string,
    file: Express.Multer.File | undefined,
    clientIp = 'unknown',
  ) {
    validateUploadedImageFile(file);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        avatarUrl: true,
        doctor: { select: { onboardingStatus: true } },
        healthcareFacility: { select: { verificationStatus: true } },
      },
    });
    if (!user) {
      throw new BaseApiException({
        status: HttpStatus.NOT_FOUND,
        errorCode: ValidationIssue.NOT_FOUND,
        message: 'Không tìm thấy thông tin tài khoản người dùng.',
      });
    }
    if (
      user.doctor?.onboardingStatus === 'SUSPENDED' ||
      user.healthcareFacility?.verificationStatus === 'SUSPENDED'
    ) {
      const message = 'Hồ sơ đang bị tạm đình chỉ, không thể đổi ảnh đại diện.';
      throw new BaseApiException({
        status: HttpStatus.BAD_REQUEST,
        errorCode: DoctorErrorCode.PROFILE_SUSPENDED,
        message,
        conditions: [
          { code: DoctorErrorCode.PROFILE_SUSPENDED, condition: 'PROFILE_NOT_SUSPENDED', message },
        ],
      });
    }

    const newKey = await uploadAvatarFile(this.storage, userId, file!);
    try {
      await this.prisma.$transaction([
        this.prisma.user.update({
          where: { id: userId },
          data: { avatarUrl: newKey },
        }),
        this.prisma.auditLog.create({
          data: {
            actorUserId: userId,
            action: 'UPDATE_OWN_AVATAR',
            resourceName: 'users',
            resourceId: userId,
            clientIp: clientIp.slice(0, 45),
          },
        }),
      ]);
    } catch (error) {
      await deleteAvatarQuietly(this.storage, newKey);
      throw error;
    }
    await deleteAvatarQuietly(this.storage, user.avatarUrl);

    return {
      avatarUrl: resolveAvatarUrl(newKey, 'card'),
      avatarThumbUrl: resolveAvatarUrl(newKey, 'thumb'),
    };
  }
}
