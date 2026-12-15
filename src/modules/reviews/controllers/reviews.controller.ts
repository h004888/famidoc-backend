import {
  Body,
  Controller,
  Get,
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
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../../core/auth/roles.guard';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';
import { LookupDoctorReviewsQueryDto } from '../../public/dtos/public-doctor-reviews.dto';
import { DoctorReviewOversightResponseDto } from '../dtos/doctor-review-oversight.dto';
import {
  SubmitDoctorReviewDto,
  UpdateDoctorReviewDto,
} from '../dtos/submit-doctor-review.dto';
import {
  REVIEWS_SERVICE_TOKEN,
  type IReviewsService,
} from '../services/interfaces/reviews.service.interface';

@ApiTags('Reviews')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/reviews')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('FAMILY_REP')
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
export class ReviewsController {
  constructor(
    @Inject(REVIEWS_SERVICE_TOKEN) private readonly service: IReviewsService,
  ) {}

  @Post('doctors')
  @ApiOperation({
    summary: 'Người đại diện gia đình gửi đánh giá và nhận xét cho bác sĩ',
  })
  @ApiBody({ type: SubmitDoctorReviewDto })
  @ApiResponse({ status: 201, description: 'Gửi đánh giá bác sĩ thành công' })
  @ApiResponse({
    status: 400,
    description: 'Dữ liệu đánh giá không hợp lệ hoặc không có quyền đánh giá',
  })
  submitDoctorReview(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SubmitDoctorReviewDto,
  ) {
    return this.service.submitDoctorReview(req.user, dto);
  }

  @Patch('doctors/:encounterId')
  @ApiOperation({
    summary: 'Người đại diện gia đình chỉnh sửa đánh giá đã gửi cho bác sĩ',
  })
  @ApiParam({ name: 'encounterId', description: 'UUID của buổi khám đã đánh giá' })
  @ApiBody({ type: UpdateDoctorReviewDto })
  @ApiResponse({ status: 200, description: 'Cập nhật đánh giá bác sĩ thành công' })
  updateDoctorReview(
    @Req() req: AuthenticatedRequest,
    @Param('encounterId', new ParseUUIDPipe({ version: '4' }))
    encounterId: string,
    @Body() dto: UpdateDoctorReviewDto,
  ) {
    return this.service.updateDoctorReview(req.user, encounterId, dto);
  }

  @Get('doctors/:doctorId/detail')
  @Roles('ADMIN', 'HEALTHCARE_FACILITY')
  @ApiOperation({
    summary:
      'Admin hoặc CSYT xem chi tiết từng đánh giá của bác sĩ kèm họ tên đầy đủ gia đình',
  })
  @ApiParam({ name: 'doctorId', description: 'UUID của bác sĩ' })
  @ApiResponse({ status: 200, type: DoctorReviewOversightResponseDto })
  listDoctorReviewsDetail(
    @Req() req: AuthenticatedRequest,
    @Param('doctorId', new ParseUUIDPipe({ version: '4' })) doctorId: string,
    @Query() query: LookupDoctorReviewsQueryDto,
  ) {
    return this.service.listDoctorReviewsForOversight(req.user, doctorId, query);
  }
}
