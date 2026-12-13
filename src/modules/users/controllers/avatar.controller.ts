import {
  Controller,
  Put,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../../core/auth/roles.guard';
import { AllowOnboarding } from '../../../core/auth/allow-onboarding.decorator';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';
import { UploadSizeLimitMessage } from '../../../core/interceptors/upload-size-limit.interceptor';
import { AvatarService } from '../services/avatar.service';

@ApiTags('Users')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/users/me/avatar')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AvatarController {
  constructor(private readonly service: AvatarService) {}

  @Put()
  @Roles('DOCTOR', 'HEALTHCARE_FACILITY')
  @AllowOnboarding()
  // Giới hạn multer rộng hơn 5 MB để validator trả thông báo tiếng Việt đúng giới hạn.
  @UseInterceptors(
    UploadSizeLimitMessage('avatar', 'Ảnh đại diện vượt quá dung lượng tối đa 5 MB.'),
    FileInterceptor('avatar', { limits: { fileSize: 10 * 1024 * 1024, files: 1 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Bác sĩ hoặc cơ sở y tế đổi ảnh đại diện (hiệu lực ngay)',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['avatar'],
      properties: { avatar: { type: 'string', format: 'binary' } },
    },
  })
  @ApiResponse({ status: 200, description: 'Đổi ảnh đại diện thành công' })
  @ApiResponse({ status: 422, description: 'Tệp ảnh không hợp lệ' })
  updateMyAvatar(
    @Req() req: AuthenticatedRequest,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.service.updateMyAvatar(req.user.id, file, req.ip);
  }
}
