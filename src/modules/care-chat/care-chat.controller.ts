import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  MessageEvent,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  Sse,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { Observable } from 'rxjs';
import { JwtAuthGuard } from '../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../core/auth/roles.guard';
import { BypassTransform } from '../../core/decorators/bypass-transform.decorator';
import { CareChatSseService } from './care-chat-sse.service';
import { CareChatActor, CareChatService } from './care-chat.service';
import {
  ListCareConversationsQueryDto,
  ListCareMessagesQueryDto,
  MarkCareConversationReadDto,
  SendCareMessageDto,
} from './dto/care-chat.dto';

@ApiTags('CareChat')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('FAMILY_REP', 'DOCTOR')
@Controller('api/v1/care-chat')
export class CareChatController {
  constructor(
    private readonly careChatService: CareChatService,
    private readonly sseService: CareChatSseService,
  ) {}

  @Sse('stream')
  @BypassTransform()
  @Header('Cache-Control', 'no-cache, no-transform')
  @Header('X-Accel-Buffering', 'no')
  @ApiOperation({
    summary: 'Kết nối SSE nhận tin nhắn và cập nhật chưa đọc theo từng hợp đồng',
  })
  stream(@Req() req: { user: CareChatActor }): Observable<MessageEvent> {
    return this.sseService.subscribe(req.user.id);
  }

  @Get('unread-summary')
  @ApiOperation({
    summary: 'Lấy tổng số tin nhắn chưa đọc và chi tiết theo từng contractId',
  })
  getUnreadSummary(@Req() req: { user: CareChatActor }) {
    return this.careChatService.getUnreadSummary(req.user);
  }

  @Get('conversations')
  @ApiOperation({
    summary: 'Danh sách cuộc hội thoại chăm sóc tách biệt theo từng hợp đồng',
  })
  listConversations(
    @Req() req: { user: CareChatActor },
    @Query() query: ListCareConversationsQueryDto,
  ) {
    return this.careChatService.listConversations(req.user, query);
  }

  @Get('conversations/:contractId/messages')
  @ApiOperation({
    summary: 'Lấy lịch sử tin nhắn phân trang cursor theo contractId (tùy chọn conversationId khi đã tách hội thoại)',
  })
  listMessages(
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Req() req: { user: CareChatActor },
    @Query() query: ListCareMessagesQueryDto,
  ) {
    return this.careChatService.listMessages(
      contractId,
      req.user,
      query.cursor,
      query.limit ?? 30,
      query.conversationId,
    );
  }

  @Post('conversations/:contractId/messages')
  @ApiOperation({ summary: 'Gửi tin nhắn văn bản trong cuộc hội thoại của gói' })
  sendMessage(
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Req() req: { user: CareChatActor },
    @Body() dto: SendCareMessageDto,
    @Query('conversationId') conversationId?: string,
  ) {
    return this.careChatService.sendMessage(
      contractId,
      req.user,
      dto.content,
      conversationId,
    );
  }

  @Post('conversations/:contractId/attachments')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  @ApiOperation({ summary: 'Tải lên ảnh hoặc tài liệu PDF trong cuộc hội thoại' })
  uploadAttachment(
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Req() req: { user: CareChatActor },
    @UploadedFile() file?: Express.Multer.File,
    @Body('caption') caption?: string,
    @Query('conversationId') conversationId?: string,
  ) {
    return this.careChatService.uploadAttachment(
      contractId,
      req.user,
      file,
      caption,
      conversationId,
    );
  }

  @Get('conversations/:contractId/messages/:messageId/attachment')
  @ApiOperation({ summary: 'Tải hoặc xem trước tệp đính kèm trong cuộc hội thoại' })
  async downloadAttachment(
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Req() req: { user: CareChatActor },
    @Res() res: Response,
    @Query('conversationId') conversationId?: string,
  ) {
    const result = await this.careChatService.downloadAttachment(
      contractId,
      messageId,
      req.user,
      conversationId,
    );
    res.setHeader('Content-Type', result.mimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodeURIComponent(result.fileName)}"`,
    );
    res.send(result.buffer);
  }

  @Post('conversations/:contractId/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Đánh dấu đã đọc cuộc hội thoại của gói' })
  markAsRead(
    @Param('contractId', ParseUUIDPipe) contractId: string,
    @Req() req: { user: CareChatActor },
    @Body() dto: MarkCareConversationReadDto,
    @Query('conversationId') conversationId?: string,
  ) {
    return this.careChatService.markAsRead(
      contractId,
      req.user,
      dto.lastReadMessageId,
      conversationId,
    );
  }
}
