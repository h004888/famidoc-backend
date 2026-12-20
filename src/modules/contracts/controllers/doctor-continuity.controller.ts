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
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../../../core/auth/authenticated-request';
import { JwtAuthGuard } from '../../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../../core/auth/roles.guard';
import {
  CloseIncidentDoctorResumedDto,
  DoctorHandoverDecisionDto,
  EscalateIncidentDto,
  FamilyIncidentChoiceDto,
  FamilyReplacementDecisionDto,
  ProposeReplacementDoctorDto,
  TerminateIncidentContractDto,
  WithdrawReplacementProposalDto,
} from '../dtos/doctor-continuity-decision.dto';
import { ListDoctorIncidentsQueryDto } from '../dtos/list-doctor-incidents-query.dto';
import {
  ReportDoctorIncidentDto,
  UpdateDoctorAvailabilityDto,
} from '../dtos/report-doctor-incident.dto';
import { DoctorContinuityService } from '../services/doctor-continuity.service';

@ApiTags('Contracts - Doctor Continuity')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/contracts')
@UseGuards(JwtAuthGuard)
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
export class DoctorContinuityController {
  constructor(private readonly service: DoctorContinuityService) {}

  @Post('doctor-incidents')
  @UseGuards(RolesGuard)
  @Roles('DOCTOR', 'HEALTHCARE_FACILITY', 'ADMIN')
  @ApiOperation({
    summary:
      'Báo sự cố bất khả kháng từ phía bác sĩ phụ trách hợp đồng ACTIVE',
    description:
      'Bác sĩ tự báo hoặc CSYT chủ quản / Admin báo thay khi bác sĩ không thể tiếp tục phụ trách. Hệ thống tạm ngưng nhận hợp đồng mới và tạo hồ sơ xử lý cho các hợp đồng ACTIVE bị ảnh hưởng.',
  })
  @ApiBody({ type: ReportDoctorIncidentDto })
  @ApiResponse({ status: 201, description: 'Đã ghi nhận sự cố bất khả kháng.' })
  reportIncident(
    @Req() req: AuthenticatedRequest,
    @Body() dto: ReportDoctorIncidentDto,
  ) {
    return this.service.reportIncident(req.user, dto, req.ip ?? 'unknown');
  }

  @Patch('doctors/:doctorId/availability')
  @UseGuards(RolesGuard)
  @Roles('HEALTHCARE_FACILITY', 'ADMIN')
  @ApiOperation({
    summary:
      'Khôi phục hoặc tạm ngừng trạng thái tiếp nhận hợp đồng mới của bác sĩ',
  })
  @ApiParam({ name: 'doctorId', description: 'UUID của bác sĩ' })
  @ApiBody({ type: UpdateDoctorAvailabilityDto })
  updateDoctorAvailability(
    @Req() req: AuthenticatedRequest,
    @Param('doctorId', new ParseUUIDPipe({ version: '4' })) doctorId: string,
    @Body() dto: UpdateDoctorAvailabilityDto,
  ) {
    return this.service.updateDoctorAvailability(
      req.user,
      doctorId,
      dto,
      req.ip ?? 'unknown',
    );
  }

  @Get('doctor-incidents')
  @UseGuards(RolesGuard)
  @Roles('DOCTOR', 'HEALTHCARE_FACILITY', 'ADMIN', 'FAMILY_REP')
  @ApiOperation({
    summary: 'Danh sách hồ sơ sự cố gián đoạn bác sĩ theo phạm vi vai trò',
  })
  listIncidents(
    @Req() req: AuthenticatedRequest,
    @Query() query: ListDoctorIncidentsQueryDto,
  ) {
    return this.service.listIncidents(req.user, query);
  }

  @Get('doctor-incidents/:incidentId')
  @UseGuards(RolesGuard)
  @Roles('DOCTOR', 'HEALTHCARE_FACILITY', 'ADMIN', 'FAMILY_REP')
  @ApiOperation({
    summary: 'Chi tiết hồ sơ sự cố gián đoạn bác sĩ và ảnh hưởng lịch hẹn',
  })
  @ApiParam({ name: 'incidentId', description: 'UUID hồ sơ sự cố' })
  getIncidentDetail(
    @Req() req: AuthenticatedRequest,
    @Param('incidentId', new ParseUUIDPipe({ version: '4' }))
    incidentId: string,
  ) {
    return this.service.getIncidentDetail(req.user, incidentId);
  }

  @Get('doctor-incidents/:incidentId/candidates')
  @UseGuards(RolesGuard)
  @Roles('HEALTHCARE_FACILITY', 'ADMIN')
  @ApiOperation({
    summary:
      'Danh sách bác sĩ ứng viên thay thế đủ điều kiện trong cùng CSYT kèm dự báo trùng lịch',
  })
  @ApiParam({ name: 'incidentId', description: 'UUID hồ sơ sự cố' })
  listCandidateDoctors(
    @Req() req: AuthenticatedRequest,
    @Param('incidentId', new ParseUUIDPipe({ version: '4' }))
    incidentId: string,
  ) {
    return this.service.listCandidateDoctors(req.user, incidentId);
  }

  @Post('doctor-incidents/:incidentId/propose-replacement')
  @UseGuards(RolesGuard)
  @Roles('HEALTHCARE_FACILITY')
  @ApiOperation({
    summary: 'CSYT đề xuất bác sĩ thay thế tương đương trong cùng cơ sở y tế',
  })
  @ApiParam({ name: 'incidentId', description: 'UUID hồ sơ sự cố' })
  @ApiBody({ type: ProposeReplacementDoctorDto })
  proposeReplacementDoctor(
    @Req() req: AuthenticatedRequest,
    @Param('incidentId', new ParseUUIDPipe({ version: '4' }))
    incidentId: string,
    @Body() dto: ProposeReplacementDoctorDto,
  ) {
    return this.service.proposeReplacementDoctor(
      req.user,
      incidentId,
      dto,
      req.ip ?? 'unknown',
    );
  }

  @Post('doctor-incidents/:incidentId/doctor-decision')
  @UseGuards(RolesGuard)
  @Roles('DOCTOR')
  @ApiOperation({
    summary:
      'Bác sĩ được đề xuất thay thế phản hồi Chấp nhận hoặc Từ chối nhận bàn giao',
  })
  @ApiParam({ name: 'incidentId', description: 'UUID hồ sơ sự cố' })
  @ApiBody({ type: DoctorHandoverDecisionDto })
  decideDoctorHandover(
    @Req() req: AuthenticatedRequest,
    @Param('incidentId', new ParseUUIDPipe({ version: '4' }))
    incidentId: string,
    @Body() dto: DoctorHandoverDecisionDto,
  ) {
    return this.service.decideDoctorHandover(
      req.user,
      incidentId,
      dto,
      req.ip ?? 'unknown',
    );
  }

  @Post('doctor-incidents/:incidentId/family-choice')
  @UseGuards(RolesGuard)
  @Roles('FAMILY_REP')
  @ApiOperation({
    summary:
      'Gia đình chọn hướng xử lý sự cố (đợi CSYT đề xuất bác sĩ khác hoặc hủy hợp đồng ở bất kỳ bước nào trước khi hoàn tất)',
  })
  @ApiParam({ name: 'incidentId', description: 'UUID hồ sơ sự cố' })
  @ApiBody({ type: FamilyIncidentChoiceDto })
  submitFamilyIncidentChoice(
    @Req() req: AuthenticatedRequest,
    @Param('incidentId', new ParseUUIDPipe({ version: '4' }))
    incidentId: string,
    @Body() dto: FamilyIncidentChoiceDto,
  ) {
    return this.service.submitFamilyIncidentChoice(
      req.user,
      incidentId,
      dto,
      req.ip ?? 'unknown',
    );
  }

  @Post('doctor-incidents/:incidentId/family-decision')
  @UseGuards(RolesGuard)
  @Roles('FAMILY_REP')
  @ApiOperation({
    summary:
      'Đại diện hộ gia đình (Bên A) đồng thuận hoặc từ chối bác sĩ thay thế',
  })
  @ApiParam({ name: 'incidentId', description: 'UUID hồ sơ sự cố' })
  @ApiBody({ type: FamilyReplacementDecisionDto })
  decideFamilyReplacement(
    @Req() req: AuthenticatedRequest,
    @Param('incidentId', new ParseUUIDPipe({ version: '4' }))
    incidentId: string,
    @Body() dto: FamilyReplacementDecisionDto,
  ) {
    return this.service.decideFamilyReplacement(
      req.user,
      incidentId,
      dto,
      req.ip ?? 'unknown',
    );
  }

  @Post('doctor-incidents/:incidentId/escalate')
  @UseGuards(RolesGuard)
  @Roles('HEALTHCARE_FACILITY', 'ADMIN')
  @ApiOperation({
    summary:
      'Xác nhận chưa thể bố trí bác sĩ thay thế -> chuyển trạng thái ESCALATED_NO_REPLACEMENT',
  })
  @ApiParam({ name: 'incidentId', description: 'UUID hồ sơ sự cố' })
  @ApiBody({ type: EscalateIncidentDto })
  escalateNoReplacement(
    @Req() req: AuthenticatedRequest,
    @Param('incidentId', new ParseUUIDPipe({ version: '4' }))
    incidentId: string,
    @Body() dto: EscalateIncidentDto,
  ) {
    return this.service.escalateNoReplacement(
      req.user,
      incidentId,
      dto,
      req.ip ?? 'unknown',
    );
  }

  @Post('doctor-incidents/:incidentId/terminate-contract')
  @UseGuards(RolesGuard)
  @Roles('ADMIN')
  @ApiOperation({
    summary:
      'Quản trị viên chấm dứt hợp đồng từ hồ sơ ESCALATED_NO_REPLACEMENT',
  })
  @ApiParam({ name: 'incidentId', description: 'UUID hồ sơ sự cố' })
  @ApiBody({ type: TerminateIncidentContractDto })
  terminateContractFromIncident(
    @Req() req: AuthenticatedRequest,
    @Param('incidentId', new ParseUUIDPipe({ version: '4' }))
    incidentId: string,
    @Body() dto: TerminateIncidentContractDto,
  ) {
    return this.service.terminateContractFromIncident(
      req.user,
      incidentId,
      dto,
      req.ip ?? 'unknown',
    );
  }

  @Post('doctor-incidents/:incidentId/withdraw-proposal')
  @UseGuards(RolesGuard)
  @Roles('HEALTHCARE_FACILITY')
  @ApiOperation({
    summary: 'CSYT rút đề xuất đang chờ bác sĩ thay thế phản hồi',
  })
  @ApiParam({ name: 'incidentId', description: 'UUID hồ sơ sự cố' })
  @ApiBody({ type: WithdrawReplacementProposalDto })
  withdrawProposal(
    @Req() req: AuthenticatedRequest,
    @Param('incidentId', new ParseUUIDPipe({ version: '4' }))
    incidentId: string,
    @Body() dto: WithdrawReplacementProposalDto,
  ) {
    return this.service.withdrawProposal(
      req.user,
      incidentId,
      dto,
      req.ip ?? 'unknown',
    );
  }

  @Post('doctor-incidents/:incidentId/close-doctor-resumed')
  @UseGuards(RolesGuard)
  @Roles('HEALTHCARE_FACILITY', 'ADMIN')
  @ApiOperation({
    summary: 'Đóng hồ sơ sự cố vì bác sĩ đã hồi phục và tiếp tục phụ trách',
  })
  @ApiParam({ name: 'incidentId', description: 'UUID hồ sơ sự cố' })
  @ApiBody({ type: CloseIncidentDoctorResumedDto })
  closeDoctorResumed(
    @Req() req: AuthenticatedRequest,
    @Param('incidentId', new ParseUUIDPipe({ version: '4' }))
    incidentId: string,
    @Body() dto: CloseIncidentDoctorResumedDto,
  ) {
    return this.service.closeDoctorResumed(
      req.user,
      incidentId,
      dto,
      req.ip ?? 'unknown',
    );
  }
}
