import {
  Body,
  Controller,
  Get,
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
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../../core/auth/roles.guard';
import {
  CreateTechnicalIssueDto,
  ListTechnicalIssuesQueryDto,
  UpdateTechnicalIssueStatusDto,
} from '../dtos/technical-issue.dto';
import { TechnicalIssuesService } from '../services/technical-issues.service';

@ApiTags('Technical Issues')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/technical-issues')
@UseGuards(JwtAuthGuard, RolesGuard)
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
export class TechnicalIssuesController {
  constructor(private readonly service: TechnicalIssuesService) {}

  @Post()
  @Roles('FAMILY_REP', 'DOCTOR', 'HEALTHCARE_FACILITY')
  @ApiOperation({ summary: 'Báo lỗi kỹ thuật của nền tảng cho Admin' })
  create(
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateTechnicalIssueDto,
  ) {
    return this.service.create(req.user, dto);
  }

  @Get()
  @Roles('FAMILY_REP', 'DOCTOR', 'HEALTHCARE_FACILITY', 'ADMIN')
  @ApiOperation({
    summary: 'Danh sách báo lỗi: người báo xem của mình, Admin xem tất cả',
  })
  list(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListTechnicalIssuesQueryDto,
  ) {
    return this.service.list(req.user, query);
  }

  @Get(':id')
  @Roles('FAMILY_REP', 'DOCTOR', 'HEALTHCARE_FACILITY', 'ADMIN')
  @ApiOperation({ summary: 'Chi tiết một báo lỗi kỹ thuật' })
  detail(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
  ) {
    return this.service.detail(req.user, id);
  }

  @Patch(':id/status')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Admin cập nhật trạng thái xử lý báo lỗi' })
  updateStatus(
    @Req() req: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateTechnicalIssueStatusDto,
  ) {
    return this.service.updateStatus(req.user, id, dto);
  }
}
