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
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { AllowOnboarding } from '../../../core/auth/allow-onboarding.decorator';
import { Roles, RolesGuard } from '../../../core/auth/roles.guard';
import { ContractRemindersService } from '../services/contract-reminders.service';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';
import { ListNotificationsDto } from '../dtos/list-notifications.dto';
import { MarkAllNotificationsReadDto } from '../dtos/mark-all-notifications-read.dto';
import {
  NOTIFICATIONS_SERVICE_TOKEN,
  type INotificationsService,
} from '../services/interfaces/notifications.service.interface';

@ApiTags('Notifications')
@ApiBearerAuth('JWT-auth')
@Controller(['api/v1/notifications', 'api/v1/me/notifications'])
@UseGuards(JwtAuthGuard)
@UsePipes(
  new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  }),
)
export class NotificationsController {
  constructor(
    private readonly reminders: ContractRemindersService,
    @Inject(NOTIFICATIONS_SERVICE_TOKEN)
    private readonly service: INotificationsService,
  ) {}

  @Post('reminders/run')
  @UseGuards(RolesGuard)
  @Roles('ADMIN')
  @ApiOperation({
    summary:
      'Admin chạy nhắc hết hạn hợp đồng (trước 7 ngày cho hợp đồng gia đình, trước 30 ngày cho hợp đồng B2B); không tạo thông báo trùng',
  })
  runExpiryReminders() {
    return this.reminders.runExpiryReminders();
  }

  @Get()
  @AllowOnboarding()
  @ApiOperation({ summary: 'Lấy danh sách thông báo của người dùng hiện tại' })
  @ApiResponse({ status: 200, description: 'Danh sách thông báo người dùng' })
  getUserNotifications(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListNotificationsDto,
  ) {
    return this.service.getUserNotifications(req.user.id, query);
  }

  @Patch('read-all')
  @AllowOnboarding()
  @ApiOperation({
    summary:
      'Đánh dấu đã đọc toàn bộ thông báo chưa đọc của người dùng hiện tại (có thể lọc theo type)',
  })
  @ApiResponse({
    status: 200,
    description: 'Đã đánh dấu đã đọc toàn bộ thông báo phù hợp',
  })
  markAllNotificationsAsRead(
    @Req() req: AuthenticatedRequest,
    @Query() query?: MarkAllNotificationsReadDto,
    @Body() body?: MarkAllNotificationsReadDto,
  ) {
    return this.service.markAllNotificationsAsRead(
      req.user.id,
      query?.type ?? body?.type,
    );
  }

  @Patch(':id/read')
  @AllowOnboarding()
  @ApiOperation({ summary: 'Đánh dấu thông báo đã đọc theo ID' })
  @ApiParam({ name: 'id', description: 'UUID của thông báo' })
  @ApiResponse({
    status: 200,
    description: 'Đã đánh dấu thông báo đọc thành công',
  })
  @ApiResponse({ status: 404, description: 'Không tìm thấy thông báo' })
  markNotificationAsRead(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.service.markNotificationAsRead(req.user.id, id);
  }
}
