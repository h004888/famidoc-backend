import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { AllowOnboarding } from '../../../core/auth/allow-onboarding.decorator';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../../core/auth/roles.guard';
import {
  ListProfileRevisionsQueryDto,
  ReviewProfileRevisionDto,
  SubmitDoctorRevisionDto,
  SubmitFacilityRevisionDto,
} from '../dtos/profile-revision.dto';
import type {
  UploadedDoctorCredentialFiles,
  UploadedFacilityLegalFiles,
} from '../services/interfaces/doctors.service.interface';
import { ProfileRevisionService } from '../services/profile-revision.service';

const id = () => Param('id', new ParseUUIDPipe({ version: '4' }));
const upload = (names: string[]) =>
  UseInterceptors(
    FileFieldsInterceptor(
      names.map((name) => ({ name, maxCount: 5 })),
      { limits: { fileSize: 10 * 1024 * 1024, files: 15 } },
    ),
  );

/** Bác sĩ gửi/xem/rút bản chỉnh sửa. AllowOnboarding để service trả lỗi nghiệp vụ rõ ràng. */
@ApiTags('Profile Revisions')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/doctors/me/profile-revisions')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('DOCTOR')
@AllowOnboarding()
export class DoctorRevisionsController {
  constructor(private readonly revisions: ProfileRevisionService) {}

  @Post()
  @upload(['cchnFiles', 'degreeFiles', 'familyMedicineFiles'])
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Gửi bản chỉnh sửa chuyên môn & chứng chỉ (duyệt 2 cấp)',
  })
  submit(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SubmitDoctorRevisionDto,
    @UploadedFiles() files?: UploadedDoctorCredentialFiles,
  ) {
    return this.revisions.submitDoctor(req.user, dto, files, req.ip);
  }

  @Get('current')
  @ApiOperation({ summary: 'Bản chỉnh sửa gần nhất của chính bác sĩ' })
  current(@Req() req: AuthenticatedRequest) {
    return this.revisions.getCurrent(req.user);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rút bản chỉnh sửa khi còn chờ CSYT duyệt' })
  cancel(@Req() req: AuthenticatedRequest, @id() revisionId: string) {
    return this.revisions.cancel(req.user, revisionId, req.ip);
  }
}

@ApiTags('Profile Revisions')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/facilities/me/profile-revisions')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('HEALTHCARE_FACILITY')
@AllowOnboarding()
export class FacilityRevisionsController {
  constructor(private readonly revisions: ProfileRevisionService) {}

  @Post()
  @upload(['operatingLicenseFiles', 'businessLicenseFiles'])
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Gửi bản chỉnh sửa hồ sơ pháp lý & ngân hàng' })
  submit(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SubmitFacilityRevisionDto,
    @UploadedFiles() files?: UploadedFacilityLegalFiles,
  ) {
    return this.revisions.submitFacility(req.user, dto, files, req.ip);
  }

  @Get('current')
  @ApiOperation({ summary: 'Bản chỉnh sửa gần nhất của chính cơ sở' })
  current(@Req() req: AuthenticatedRequest) {
    return this.revisions.getCurrent(req.user);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rút bản chỉnh sửa khi còn chờ Admin duyệt' })
  cancel(@Req() req: AuthenticatedRequest, @id() revisionId: string) {
    return this.revisions.cancel(req.user, revisionId, req.ip);
  }
}

@ApiTags('Profile Revisions')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/facilities/me/doctor-profile-revisions')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('HEALTHCARE_FACILITY')
export class FacilityDoctorRevisionsController {
  constructor(private readonly revisions: ProfileRevisionService) {}

  @Get()
  @ApiOperation({ summary: 'Bản chỉnh sửa của bác sĩ trực thuộc' })
  list(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListProfileRevisionsQueryDto,
  ) {
    return this.revisions.listForFacility(req.user, query);
  }

  @Post(':id/review')
  @HttpCode(200)
  @ApiOperation({ summary: 'CSYT duyệt cấp 1 bản chỉnh sửa của bác sĩ' })
  review(
    @Req() req: AuthenticatedRequest,
    @id() revisionId: string,
    @Body() dto: ReviewProfileRevisionDto,
  ) {
    return this.revisions.reviewByFacility(req.user, revisionId, dto, req.ip);
  }
}

@ApiTags('Profile Revisions')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/admin/profile-revisions')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
export class AdminRevisionsController {
  constructor(private readonly revisions: ProfileRevisionService) {}

  @Get()
  @ApiOperation({ summary: 'Hàng chờ bản chỉnh sửa hồ sơ (lọc loại, trạng thái)' })
  list(@Query() query: ListProfileRevisionsQueryDto) {
    return this.revisions.listForAdmin(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Chi tiết bản chỉnh sửa: giá trị hiện hành và đề xuất' })
  detail(@id() revisionId: string) {
    return this.revisions.getForAdmin(revisionId);
  }

  @Post(':id/review')
  @HttpCode(200)
  @ApiOperation({ summary: 'Admin duyệt cấp cuối hoặc từ chối' })
  review(
    @Req() req: AuthenticatedRequest,
    @id() revisionId: string,
    @Body() dto: ReviewProfileRevisionDto,
  ) {
    return this.revisions.reviewByAdmin(req.user, revisionId, dto, req.ip);
  }
}

/** Stream tệp scan của bản chỉnh sửa; service kiểm tra quyền sở hữu. */
@ApiTags('Profile Revisions')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/profile-revisions')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('DOCTOR', 'HEALTHCARE_FACILITY', 'ADMIN')
@AllowOnboarding()
export class RevisionFilesController {
  constructor(private readonly revisions: ProfileRevisionService) {}

  @Get(':id/files/:fileId')
  @ApiOperation({ summary: 'Xem tệp scan đề xuất trong bản chỉnh sửa' })
  async file(
    @Req() req: AuthenticatedRequest,
    @id() revisionId: string,
    @Param('fileId') fileId: string,
    @Res() res: Response,
  ) {
    const { bytes, contentType } = await this.revisions.getFile(
      req.user,
      revisionId,
      fileId,
    );
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', 'inline');
    res.send(bytes);
  }
}
