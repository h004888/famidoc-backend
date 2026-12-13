import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
  Headers,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../../core/auth/roles.guard';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';
import { BypassTransform } from '../../../core/decorators/bypass-transform.decorator';
import { ResponseMessage } from '../../../core/decorators/response-message.decorator';
import { ValidationException } from '../../../core/exceptions/api.exception';
import { ValidationIssue } from '../../../core/constants/error-codes.constant';
import { CreateFacilityDto } from '../dtos/create-facility.dto';
import { DeleteFacilityDto } from '../dtos/delete-facility.dto';
import { ListAdminFacilitiesQueryDto } from '../dtos/list-admin-facilities-query.dto';
import { VerifyFacilityLegalDto } from '../dtos/verify-facility-legal.dto';
import { FacilityResponseDto } from '../dtos/facility-response.dto';
import {
  createLegalDocumentStream,
  parseFacilityDocumentType,
} from '../utils/legal-document-stream.util';
import {
  DOCTORS_SERVICE_TOKEN,
  type IDoctorsService,
} from '../services/interfaces/doctors.service.interface';

/** Chuyển lỗi class-validator thành ValidationException (HTTP 422) chuẩn envelope. */
function toValidationException(
  errors: Array<{
    property: string;
    constraints?: Record<string, string>;
  }>,
): ValidationException {
  return new ValidationException(
    errors.map((err) => ({
      field: err.property,
      message:
        err.constraints && Object.values(err.constraints).length > 0
          ? Object.values(err.constraints).join(' ')
          : 'Trường dữ liệu không hợp lệ',
      issue: ValidationIssue.INVALID_FORMAT,
    })),
  );
}

/** Pipe dùng chung cho controller Admin Facilities (rule SEC-GLOBAL-BE-02). */
function createAdminFacilitiesValidationPipe(): ValidationPipe {
  return new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
    exceptionFactory: (errors) =>
      toValidationException(
        errors as unknown as Array<{
          property: string;
          constraints?: Record<string, string>;
        }>,
      ),
  });
}

@ApiTags('Healthcare Facilities Management (Admin)')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/admin/facilities')
@Roles('ADMIN')
@UseGuards(JwtAuthGuard, RolesGuard)
@UsePipes(createAdminFacilitiesValidationPipe())
export class AdminFacilitiesController {
  constructor(
    @Inject(DOCTORS_SERVICE_TOKEN)
    private readonly service: IDoctorsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ResponseMessage(
    'Tạo tài khoản Cơ sở Y tế thành công. Thông tin đăng nhập đã được gửi qua email.',
  )
  @ApiOperation({
    summary: 'Quản trị viên tạo tài khoản mới cho Cơ sở Y tế',
    description:
      'Quản trị viên khởi tạo tài khoản CSYT với mật khẩu ngẫu nhiên an toàn, gửi email thông tin đăng nhập cho CSYT và đặt trạng thái hồ sơ pháp lý là PENDING chờ CSYT nộp hồ sơ.',
  })
  @ApiBody({ type: CreateFacilityDto })
  @ApiResponse({
    status: 201,
    description: 'Tạo tài khoản CSYT thành công.',
    type: FacilityResponseDto,
  })
  @ApiResponse({
    status: 409,
    description: 'Email, số điện thoại hoặc tên cơ sở y tế đã tồn tại.',
  })
  createFacility(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateFacilityDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<FacilityResponseDto> {
    return this.service.createFacilityByAdmin(
      req.user,
      dto,
      req.ip ?? 'unknown',
      idempotencyKey,
    );
  }

  @Get()
  @ApiOperation({
    summary: 'Quản trị viên xem danh sách các cơ sở y tế trên hệ thống',
  })
  @ApiQuery({
    name: 'status',
    required: false,
    description: 'Lọc theo verificationStatus gốc PENDING/ACTIVE/SUSPENDED (tương thích ngược)',
  })
  @ApiQuery({
    name: 'onboardingStatus',
    required: false,
    enum: [
      'ALL',
      'LEGAL_SUBMITTED',
      'PENDING_LEGAL',
      'ACTIVE',
      'REJECTED',
      'SUSPENDED',
    ],
    example: 'LEGAL_SUBMITTED',
    description: 'Lọc theo trạng thái vòng đời CSYT (phân biệt hoa/thường)',
  })
  @ApiQuery({
    name: 'search',
    required: false,
    maxLength: 100,
    example: 'An Sinh',
    description: 'Tìm theo tên CSYT / người đại diện / email / SĐT / hotline',
  })
  @ApiQuery({
    name: 'sort',
    required: false,
    enum: ['WAIT_LONGEST', 'NEWEST', 'NAME_ASC'],
    example: 'WAIT_LONGEST',
  })
  @ApiQuery({ name: 'page', required: false, example: 1 })
  @ApiQuery({ name: 'limit', required: false, example: 10 })
  @ApiResponse({
    status: 200,
    description:
      'Danh sách CSYT kèm phân trang, bộ đếm 5 trạng thái server-side.',
  })
  listFacilities(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListAdminFacilitiesQueryDto,
  ) {
    return this.service.listFacilitiesForAdmin(req.user, query);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Quản trị viên xem chi tiết một cơ sở y tế theo ID',
  })
  @ApiParam({ name: 'id', description: 'UUID của cơ sở y tế' })
  @ApiResponse({
    status: 200,
    description: 'Chi tiết thông tin cơ sở y tế.',
    type: FacilityResponseDto,
  })
  getFacilityDetail(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.service.getFacilityDetailForAdmin(req.user, id);
  }

  @Get(':id/legal-document')
  @BypassTransform()
  @ApiQuery({
    name: 'type',
    required: false,
    enum: ['operating', 'business'],
    description:
      'operating = GPHĐ KBCB (mặc định), business = Giấy phép kinh doanh',
  })
  @ApiOperation({ summary: 'Tải bản scan hồ sơ pháp lý của CSYT' })
  async getLegalDocument(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Query('type') type?: string,
  ) {
    const docType = parseFacilityDocumentType(type);
    const { bytes, contentType } = await this.service.getFacilityLegalDocument(
      id,
      req.user,
      docType,
    );
    return createLegalDocumentStream(bytes, contentType);
  }

  @Get(':id/legal-documents')
  @ApiParam({ name: 'id', description: 'UUID của cơ sở y tế' })
  @ApiOperation({
    summary: 'Danh sách toàn bộ tệp scan hồ sơ pháp lý của CSYT',
  })
  listLegalDocuments(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.service.listFacilityLegalDocuments(req.user, id);
  }

  @Get(':id/legal-documents/:documentId/file')
  @BypassTransform()
  @ApiParam({ name: 'id', description: 'UUID của cơ sở y tế' })
  @ApiParam({ name: 'documentId', description: 'UUID tệp scan hồ sơ pháp lý' })
  @ApiOperation({ summary: 'Xem/tải một tệp scan hồ sơ pháp lý của CSYT' })
  async getLegalDocumentById(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Param('documentId') documentId: string,
  ) {
    const { bytes, contentType, fileName } =
      await this.service.getFacilityLegalDocumentById(
        req.user,
        documentId,
        id,
      );
    return createLegalDocumentStream(bytes, contentType, fileName);
  }

  @Patch(':id/verify-legal')
  @ApiOperation({
    summary: 'Quản trị viên thẩm định hồ sơ pháp lý & Kích hoạt đối tác',
    description:
      'Quản trị viên đối soát Giấy phép hoạt động (GPHĐ), Mã số thuế và bản scan hồ sơ pháp lý của CSYT. Khi duyệt thành công, CSYT chuyển sang ACTIVE và đủ điều kiện ký Hợp đồng B2B.',
  })
  @ApiParam({ name: 'id', description: 'UUID của cơ sở y tế' })
  @ApiBody({ type: VerifyFacilityLegalDto })
  @ApiResponse({
    status: 200,
    description:
      'Thẩm định pháp lý thành công, cơ sở y tế đã được kích hoạt ACTIVE hoặc trả về yêu cầu bổ sung.',
    type: FacilityResponseDto,
  })
  verifyFacilityLegal(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: VerifyFacilityLegalDto,
  ): Promise<FacilityResponseDto> {
    return this.service.verifyFacilityLegal(
      req.user,
      id,
      dto,
      req.ip ?? 'unknown',
    );
  }

  @Post(':id/resend-credentials')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Đã xử lý yêu cầu gửi lại email thông tin đăng nhập.')
  @ApiOperation({
    summary: 'Quản trị viên gửi lại email thông tin đăng nhập cho CSYT chưa đổi mật khẩu',
  })
  @ApiParam({ name: 'id', description: 'UUID của cơ sở y tế' })
  @ApiResponse({
    status: 200,
    description: 'Kết quả gửi lại email (SENT hoặc FAILED).',
  })
  @ApiResponse({
    status: 409,
    description: 'Tài khoản đã được kích hoạt hoặc đã đổi mật khẩu.',
  })
  resendFacilityCredentials(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ): Promise<{ emailDeliveryStatus: 'SENT' | 'FAILED' }> {
    return this.service.resendFacilityCredentials(
      req.user,
      id,
      req.ip ?? 'unknown',
    );
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Đã hủy và xóa tài khoản Cơ sở Y tế thành công.')
  @ApiOperation({
    summary: 'Quản trị viên hủy/xóa CSYT tạo nhầm (chỉ PENDING_LEGAL/REJECTED, chưa phát sinh dữ liệu)',
  })
  @ApiParam({ name: 'id', description: 'UUID của cơ sở y tế' })
  @ApiBody({ type: DeleteFacilityDto })
  deleteFacility(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: DeleteFacilityDto,
  ): Promise<{ id: string; deleted: boolean }> {
    return this.service.deleteFacilityByAdmin(
      req.user,
      id,
      dto,
      req.ip ?? 'unknown',
    );
  }
}
