import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import type { Response } from 'express';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { RolesGuard, Roles } from '../../../core/auth/roles.guard';
import { AllowOnboarding } from '../../../core/auth/allow-onboarding.decorator';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';
import { SubmitDoctorCredentialsDto } from '../dtos/submit-credentials.dto';
import {
  FacilityVerifyCredentialsDto,
  PlatformApproveCredentialsDto,
  ReviewDoctorCredentialsDto,
} from '../dtos/verify-credentials.dto';
import { DoctorResponseDto } from '../dtos/doctor-response.dto';
import { ListDoctorsQueryDto } from '../dtos/list-doctors-query.dto';
import {
  DOCTORS_SERVICE_TOKEN,
  type IDoctorsService,
  type UploadedDoctorCredentialFiles,
} from '../services/interfaces/doctors.service.interface';
import { ProfileBasicService } from '../services/profile-basic.service';
import { UpdateDoctorBasicProfileDto } from '../dtos/basic-profile.dto';
import { UploadSizeLimitMessage } from '../../../core/interceptors/upload-size-limit.interceptor';

const CREDENTIAL_UPLOAD_FIELDS = [
  { name: 'cchnFiles', maxCount: 5 },
  { name: 'degreeFiles', maxCount: 5 },
  { name: 'familyMedicineFiles', maxCount: 5 },
  { name: 'cchnFile', maxCount: 1 },
  { name: 'practiceLicenseFile', maxCount: 1 },
  { name: 'degreeFile', maxCount: 1 },
  { name: 'familyMedicineFile', maxCount: 1 },
  { name: 'familyMedicineCertFile', maxCount: 1 },
  { name: 'files', maxCount: 5 },
  { name: 'avatar', maxCount: 1 },
];

@ApiTags('Doctors Management')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/doctors')
@UseGuards(JwtAuthGuard, RolesGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  }),
)
export class DoctorsController {
  constructor(
    @Inject(DOCTORS_SERVICE_TOKEN)
    private readonly service: IDoctorsService,
    private readonly profileBasic: ProfileBasicService,
  ) {}

  @Put('me/credentials')
  @Roles('DOCTOR')
  @AllowOnboarding()
  @UseInterceptors(
    UploadSizeLimitMessage(
      'files',
      'Tệp tải lên quá lớn: ảnh đại diện tối đa 5 MB, tệp hồ sơ tối đa 10 MB.',
    ),
    FileFieldsInterceptor(CREDENTIAL_UPLOAD_FIELDS, {
      limits: { fileSize: 10 * 1024 * 1024, files: 15 },
    }),
  )
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary:
      'Bác sĩ tải lên hồ sơ chuyên môn và đủ 3 loại văn bằng/chứng chỉ (UC-21)',
  })
  @ApiBody({ type: SubmitDoctorCredentialsDto })
  @ApiResponse({
    status: 200,
    description:
      'Nộp hồ sơ chứng chỉ thành công, chuyển sang chờ CSYT duyệt cấp 1.',
    type: DoctorResponseDto,
  })
  submitMyCredentials(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SubmitDoctorCredentialsDto,
    @UploadedFiles() files?: UploadedDoctorCredentialFiles,
  ): Promise<DoctorResponseDto> {
    return this.service.submitDoctorCredentials(
      req.user,
      'me',
      dto,
      req.ip ?? 'unknown',
      files,
    );
  }

  @Patch('me/basic-profile')
  @Roles('DOCTOR')
  @AllowOnboarding()
  @ApiOperation({
    summary: 'Bác sĩ ACTIVE tự sửa giới thiệu và số năm kinh nghiệm (lưu ngay)',
  })
  updateMyBasicProfile(
    @Req() req: AuthenticatedRequest,
    @Body() dto: UpdateDoctorBasicProfileDto,
  ) {
    return this.profileBasic.updateDoctor(req.user, dto, req.ip);
  }

  @Put(':id/credentials')
  @Roles('DOCTOR', 'ADMIN')
  @AllowOnboarding()
  @UseInterceptors(
    UploadSizeLimitMessage(
      'files',
      'Tệp tải lên quá lớn: ảnh đại diện tối đa 5 MB, tệp hồ sơ tối đa 10 MB.',
    ),
    FileFieldsInterceptor(CREDENTIAL_UPLOAD_FIELDS, {
      limits: { fileSize: 10 * 1024 * 1024, files: 15 },
    }),
  )
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary:
      'Bác sĩ tải lên hồ sơ văn bằng, chứng chỉ hành nghề (STT 16 - UC-21)',
    description:
      'Bác sĩ cập nhật thông tin chuyên môn và nộp đủ 3 tệp scan PDF/PNG/JPEG: CCHN, Bằng tốt nghiệp chuyên môn và Chứng chỉ Y học gia đình.',
  })
  @ApiParam({ name: 'id', description: 'UUID của hồ sơ Bác sĩ' })
  @ApiBody({ type: SubmitDoctorCredentialsDto })
  @ApiResponse({
    status: 200,
    description:
      'Nộp hồ sơ chứng chỉ thành công, chuyển sang chờ CSYT duyệt cấp 1.',
    type: DoctorResponseDto,
  })
  submitDoctorCredentials(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: SubmitDoctorCredentialsDto,
    @UploadedFiles() files?: UploadedDoctorCredentialFiles,
  ): Promise<DoctorResponseDto> {
    return this.service.submitDoctorCredentials(
      req.user,
      id,
      dto,
      req.ip ?? 'unknown',
      files,
    );
  }

  @Get('me/credentials/:credentialId/file')
  @Roles('DOCTOR')
  @AllowOnboarding()
  @ApiOperation({
    summary: 'Bác sĩ xem lại tệp chứng chỉ đã tải lên của chính mình',
  })
  async getMyCredentialFile(
    @Req() req: AuthenticatedRequest,
    @Param('credentialId', new ParseUUIDPipe({ version: '4' }))
    credentialId: string,
    @Res() res: Response,
  ) {
    const { bytes, contentType } = await this.service.getDoctorCredentialFile(
      req.user,
      'me',
      credentialId,
    );
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', 'inline');
    res.send(bytes);
  }

  @Get('me/credentials/:credentialId/files/:fileId')
  @Roles('DOCTOR')
  @AllowOnboarding()
  @ApiOperation({
    summary: 'Bác sĩ xem lại một tệp scan cụ thể của giấy tờ chuyên môn',
  })
  async getMyCredentialFileById(
    @Req() req: AuthenticatedRequest,
    @Param('credentialId', new ParseUUIDPipe({ version: '4' }))
    credentialId: string,
    @Param('fileId') fileId: string,
    @Res() res: Response,
  ) {
    const { bytes, contentType } = await this.service.getDoctorCredentialFile(
      req.user,
      'me',
      credentialId,
      fileId,
    );
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', 'inline');
    res.send(bytes);
  }

  @Get(':id/credentials/:credentialId/files/:fileId')
  @Roles('DOCTOR', 'HEALTHCARE_FACILITY', 'ADMIN')
  @AllowOnboarding()
  @ApiOperation({
    summary: 'Xem một tệp scan cụ thể trong giấy tờ chuyên môn của bác sĩ',
  })
  async getDoctorCredentialFileById(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('credentialId', new ParseUUIDPipe({ version: '4' }))
    credentialId: string,
    @Param('fileId') fileId: string,
    @Res() res: Response,
  ) {
    const { bytes, contentType } = await this.service.getDoctorCredentialFile(
      req.user,
      id,
      credentialId,
      fileId,
    );
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', 'inline');
    res.send(bytes);
  }

  @Get(':id/credentials/:credentialId/file')
  @Roles('DOCTOR', 'HEALTHCARE_FACILITY', 'ADMIN')
  @AllowOnboarding()
  @ApiOperation({
    summary:
      'Tải hoặc xem trực tiếp tệp văn bằng/chứng chỉ của bác sĩ từ SeaweedFS S3',
  })
  async getDoctorCredentialFile(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('credentialId', new ParseUUIDPipe({ version: '4' }))
    credentialId: string,
    @Res() res: Response,
  ) {
    const { bytes, contentType } = await this.service.getDoctorCredentialFile(
      req.user,
      id,
      credentialId,
    );
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', 'inline');
    res.send(bytes);
  }

  @Patch(':id/credentials/facility-approve')
  @Roles('HEALTHCARE_FACILITY', 'ADMIN')
  @ApiOperation({
    summary: 'Cơ sở y tế thẩm định hồ sơ bác sĩ - Cấp 1 (STT 17 - UC-22)',
    description:
      'Cơ sở y tế trực thuộc kiểm tra, xác thực tính pháp lý của chứng chỉ hành nghề và văn bằng để chuyển sang trạng thái FACILITY_VERIFIED.',
  })
  @ApiParam({ name: 'id', description: 'UUID của hồ sơ Bác sĩ' })
  @ApiBody({ type: FacilityVerifyCredentialsDto })
  @ApiResponse({
    status: 200,
    description: 'Thẩm định cấp 1 thành công.',
    type: DoctorResponseDto,
  })
  approveDoctorCredentialsByFacility(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: FacilityVerifyCredentialsDto,
  ): Promise<DoctorResponseDto> {
    return this.service.approveDoctorCredentialsByFacility(
      req.user,
      id,
      dto,
      req.ip ?? 'unknown',
    );
  }

  @Patch(':id/credentials/platform-approve')
  @Roles('ADMIN')
  @ApiOperation({
    summary:
      'Quản trị viên Nền tảng phê duyệt cấp chứng nhận - Cấp 2 (STT 18 - UC-22)',
    description:
      'Quản trị viên đối soát với Cơ sở dữ liệu Quốc gia và phê duyệt kích hoạt Bác sĩ sang trạng thái ACTIVE để bắt đầu nhận bệnh nhân.',
  })
  @ApiParam({ name: 'id', description: 'UUID của hồ sơ Bác sĩ' })
  @ApiBody({ type: PlatformApproveCredentialsDto })
  @ApiResponse({
    status: 200,
    description: 'Phê duyệt cấp 2 thành công, bác sĩ đã được kích hoạt ACTIVE.',
    type: DoctorResponseDto,
  })
  approveDoctorCredentialsByPlatform(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: PlatformApproveCredentialsDto,
  ): Promise<DoctorResponseDto> {
    return this.service.approveDoctorCredentialsByPlatform(
      req.user,
      id,
      dto,
      req.ip ?? 'unknown',
    );
  }

  @Post('credentials/:id/review')
  @Roles('HEALTHCARE_FACILITY', 'ADMIN')
  @ApiOperation({
    summary: 'Thẩm định hồ sơ chứng chỉ bác sĩ hợp nhất 2 cấp (UC-22)',
    description:
      'Tier 1: CSYT thẩm định cấp 1; Tier 2: Quản trị viên phê duyệt kích hoạt cấp 2.',
  })
  @ApiParam({ name: 'id', description: 'UUID của hồ sơ Bác sĩ' })
  @ApiBody({ type: ReviewDoctorCredentialsDto })
  @ApiResponse({
    status: 200,
    description: 'Thẩm định hồ sơ thành công.',
    type: DoctorResponseDto,
  })
  reviewDoctorCredentials(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() body: ReviewDoctorCredentialsDto,
  ): Promise<DoctorResponseDto> {
    if (body.tier === 1) {
      return this.service.approveDoctorCredentialsByFacility(
        req.user,
        id,
        {
          approved: body.approved !== false,
          rejectionReason: body.rejectionReason,
          verificationNotes: body.verificationNotes,
        },
        req.ip ?? 'unknown',
      );
    }
    if (body.tier === 2) {
      return this.service.approveDoctorCredentialsByPlatform(
        req.user,
        id,
        {
          approved: body.approved !== false,
          rejectionReason: body.rejectionReason,
          backgroundCheckConsent: body.backgroundCheckConsent,
        },
        req.ip ?? 'unknown',
      );
    }
    throw new BadRequestException(
      'Cấp thẩm định (tier) không hợp lệ (phải là 1 hoặc 2)',
    );
  }

  @Get('me')
  @Roles('DOCTOR')
  @AllowOnboarding()
  @ApiOperation({
    summary: 'Bác sĩ xem thông tin hồ sơ của chính mình',
    description:
      'Bác sĩ đăng nhập xem thông tin tài khoản, đơn vị y tế liên kết, tiến trình thẩm định và danh sách chứng chỉ đã nộp.',
  })
  @ApiResponse({
    status: 200,
    description: 'Thông tin chi tiết hồ sơ bác sĩ.',
    type: DoctorResponseDto,
  })
  getMyDoctorProfile(
    @Req() req: AuthenticatedRequest,
  ): Promise<DoctorResponseDto> {
    return this.service.getDoctorProfile(req.user, 'me');
  }

  @Get()
  @Roles('ADMIN', 'HEALTHCARE_FACILITY')
  @ApiOperation({
    summary:
      'Xem danh sách Bác sĩ trên hệ thống (Lọc theo trạng thái thẩm định)',
    description:
      'Quản trị viên (hoặc CSYT) xem danh sách bác sĩ, có thể lọc theo ?onboardingStatus=FACILITY_VERIFIED để tìm các bác sĩ đang chờ Quản trị viên duyệt Cấp 2.',
  })
  @ApiResponse({
    status: 200,
    description: 'Danh sách bác sĩ kèm phân trang.',
  })
  listDoctors(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListDoctorsQueryDto,
  ) {
    return this.service.listDoctors(req.user, query);
  }

  @Get(':id')
  @AllowOnboarding()
  @ApiOperation({ summary: 'Xem chi tiết hồ sơ bác sĩ' })
  @ApiParam({ name: 'id', description: 'UUID của hồ sơ Bác sĩ' })
  @ApiResponse({
    status: 200,
    description: 'Thông tin hồ sơ bác sĩ.',
    type: DoctorResponseDto,
  })
  getDoctorProfile(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<DoctorResponseDto> {
    return this.service.getDoctorProfile(req.user, id);
  }
}
