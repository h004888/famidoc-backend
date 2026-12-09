import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../../core/auth/roles.guard';
import {
  ClinicalAccessDto,
  DoctorActivityQuery,
  FacilityEncountersQuery,
} from '../dto/facility-oversight.dto';
import { FacilityOversightService } from '../services/facility-oversight.service';

@ApiTags('Facility oversight – Giám sát hoạt động chuyên môn')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('HEALTHCARE_FACILITY')
@Controller('api/v1/facilities/me')
export class FacilityOversightController {
  constructor(private readonly service: FacilityOversightService) {}

  @Get('encounters/filters')
  @ApiOperation({ summary: 'Danh sách bác sĩ của CSYT để lọc lịch sử khám' })
  filters(@Req() req: AuthenticatedRequest) {
    return this.service.filters(req.user);
  }

  @Get('encounters')
  @ApiOperation({ summary: 'Lịch sử khám của bác sĩ thuộc CSYT (tầng vận hành, không có nội dung lâm sàng)' })
  listEncounters(@Req() req: AuthenticatedRequest, @Query() query: FacilityEncountersQuery) {
    return this.service.listEncounters(req.user, query);
  }

  @Get('encounters/:encounterId')
  @ApiOperation({ summary: 'Chi tiết đầy đủ một ca khám (vận hành, diễn biến, bệnh án, đơn thuốc) & tự động ghi audit log' })
  getEncounter(
    @Req() req: AuthenticatedRequest,
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
  ) {
    return this.service.getEncounter(req.user, encounterId, {
      clientIp: req.ip ?? 'unknown',
      userAgent: req.headers['user-agent'],
    });
  }

  @Post('encounters/:encounterId/clinical-access')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Mở hồ sơ chuyên môn (chẩn đoán, đơn thuốc). Cần khiếu nại đang mở hoặc lý do kiểm tra chất lượng; luôn ghi audit log',
  })
  openClinicalRecord(
    @Req() req: AuthenticatedRequest,
    @Param('encounterId', ParseUUIDPipe) encounterId: string,
    @Body() dto: ClinicalAccessDto,
  ) {
    return this.service.openClinicalRecord(req.user, encounterId, dto, {
      clientIp: req.ip ?? 'unknown',
      userAgent: req.headers['user-agent'],
    });
  }

  @Get('doctors/:doctorId/activity')
  @ApiOperation({ summary: 'Thống kê hoạt động khám của một bác sĩ thuộc CSYT' })
  doctorActivity(
    @Req() req: AuthenticatedRequest,
    @Param('doctorId', ParseUUIDPipe) doctorId: string,
    @Query() query: DoctorActivityQuery,
  ) {
    return this.service.doctorActivity(req.user, doctorId, query);
  }
}
