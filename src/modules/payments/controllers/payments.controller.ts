import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
  UsePipes,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AdminPaymentRequestDto,
  CreatePaymentRequestDto,
} from '../dtos/create-payment-request.dto';
import { ListTransactionsDto } from '../dtos/list-transactions.dto';
import { paymentsValidationPipe } from '../payments-validation.pipe';
import {
  PAYMENTS_SERVICE_TOKEN,
  type IPaymentsService,
} from '../services/interfaces/payments.service.interface';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { ResponseMessage } from '../../../core/decorators/response-message.decorator';
import { Roles, RolesGuard } from '../../../core/auth/roles.guard';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';
import {
  SePayWebhookEvents,
  SePayWebhookEventsQuery,
} from '../sepay/sepay-webhook-events';

@ApiTags('Payments')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/payments')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('FAMILY_REP', 'ADMIN')
@UsePipes(paymentsValidationPipe)
export class PaymentsController {
  constructor(
    @Inject(PAYMENTS_SERVICE_TOKEN) private readonly service: IPaymentsService,
    private readonly webhookEvents: SePayWebhookEvents,
  ) {}

  // Giữ route cũ để không phá client; route vietqr khớp bảng phân công API của Nam.
  @Post(['vietqr', 'requests'])
  @ApiOperation({
    summary: 'Tạo mã QR thanh toán VietQR cho hợp đồng hoặc phụ lục',
  })
  @ApiBody({ type: CreatePaymentRequestDto })
  @ApiResponse({
    status: 201,
    description:
      'Tạo yêu cầu thanh toán VietQR thành công, trả về qrUrl và transferContent',
  })
  @ApiResponse({
    status: 400,
    description:
      'Dữ liệu không hợp lệ hoặc trạng thái hợp đồng không được phép thanh toán',
  })
  createVietQRPayment(
    @Body() dto: CreatePaymentRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.service.createVietQRPayment(
      dto.contractId,
      dto.addendumId,
      req.user,
    );
  }

  @Post('admin/requests')
  @Roles('ADMIN')
  @ApiOperation({
    summary: 'Cấp mã thu tiền với số tiền và mô tả do Admin điều chỉnh',
  })
  createAdminPayment(
    @Body() dto: AdminPaymentRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.service.createAdminPaymentRequest(dto, req.user, req.ip);
  }

  @Get('admin/eligibility')
  @Roles('ADMIN')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Kiểm tra điều kiện tạo mã thu tiền cho hợp đồng hoặc phụ lục',
  })
  getAdminPaymentEligibility(
    @Query() query: CreatePaymentRequestDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.service.getAdminPaymentEligibility(
      query.contractId,
      query.addendumId,
      req.user,
    );
  }

  @Get('my-requests')
  @Roles('FAMILY_REP')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary:
      'Gia đình xem danh sách các yêu cầu thanh toán gần đây kèm giao dịch SePay mới nhất và trạng thái hỗ trợ chuyển khoản',
  })
  listMyPaymentRequests(
    @Req() req: AuthenticatedRequest,
    @Query('contractId', new ParseUUIDPipe({ optional: true }))
    contractId?: string,
  ) {
    return this.service.listMyPaymentRequests(req.user, contractId);
  }

  @Get([':paymentId/status', 'requests/:paymentId'])
  @ApiOperation({
    summary: 'Kiểm tra trạng thái thanh toán của hóa đơn/yêu cầu',
  })
  @ApiParam({
    name: 'paymentId',
    description: 'UUID của yêu cầu thanh toán (invoice id)',
  })
  @ApiResponse({
    status: 200,
    description:
      'Trạng thái thanh toán (PENDING, PAID, EXPIRED, CANCELLED), kèm activation khi PAID chưa kích hoạt và latestTransaction khi đang soát xét',
  })
  @ApiResponse({
    status: 404,
    description: 'Không tìm thấy yêu cầu thanh toán',
  })
  getPaymentStatus(
    @Param('paymentId', new ParseUUIDPipe({ version: '4' })) paymentId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.service.getPaymentStatus(paymentId, req.user);
  }

  @Post('requests/:id/cancel')
  @ApiOperation({ summary: 'Hủy yêu cầu thanh toán' })
  @ApiParam({ name: 'id', description: 'UUID của yêu cầu thanh toán' })
  @ApiResponse({
    status: 200,
    description: 'Hủy yêu cầu thanh toán thành công',
  })
  @ApiResponse({
    status: 400,
    description: 'Yêu cầu thanh toán không ở trạng thái cho phép hủy',
  })
  async cancel(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.service.cancelRequest(id, req.user);
  }

  @Post('requests/:id/recheck-activation')
  @HttpCode(HttpStatus.OK)
  @Roles('FAMILY_REP', 'ADMIN')
  @ResponseMessage(
    'Đã kiểm tra lại thanh toán và kích hoạt hợp đồng thành công',
  )
  @ApiOperation({
    summary:
      'Kích hoạt bù hợp đồng/phụ lục nếu webhook bị sót; family chủ hộ tự kiểm tra được khi đã PAID',
  })
  @ApiParam({ name: 'id', description: 'UUID của yêu cầu thanh toán' })
  @ApiResponse({
    status: 200,
    description:
      'Trả về kết quả kích hoạt: activated và blockingReasons (nếu chưa đủ điều kiện)',
  })
  @ApiResponse({
    status: 403,
    description:
      'PAYMENT_RECHECK_FORBIDDEN — chỉ gia đình sở hữu thanh toán hoặc quản trị viên',
  })
  @ApiResponse({
    status: 400,
    description: 'PAYMENT_NOT_RECORDED — hệ thống chưa ghi nhận thanh toán',
  })
  async recheckPaymentActivation(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.service.recheckActivation(id, req.user);
  }

  @Get('transactions')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Admin tra cứu danh sách các giao dịch thanh toán' })
  @ApiResponse({ status: 200, description: 'Danh sách lịch sử giao dịch' })
  @ApiResponse({ status: 403, description: 'Chỉ ADMIN mới có quyền truy cập' })
  listTransactions(@Query() query: ListTransactionsDto) {
    return this.service.listTransactions(query);
  }

  @Get('webhook-events')
  @Roles('ADMIN')
  @ApiOperation({
    summary:
      'Nhật ký tiếp nhận webhook SePay, bao gồm lỗi từ chối và lỗi đối chiếu',
  })
  listWebhookEvents(@Query() query: SePayWebhookEventsQuery) {
    return this.webhookEvents.list(query);
  }
}
