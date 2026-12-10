import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../../core/auth/authenticated-request';
import { JwtAuthGuard } from '../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../core/auth/roles.guard';
import {
  AdminSetFacilityTierDto,
  DeclareFacilityTierDto,
  PublishPricingPolicyDto,
} from './pricing-policy.dto';
import { PricingPolicyService } from './pricing-policy.service';

@ApiTags('Pricing policy (Public)')
@Controller('api/v1/pricing-policy')
export class PublicPricingPolicyController {
  constructor(private readonly service: PricingPolicyService) {}

  @Get()
  @ApiOperation({ summary: 'Phụ thu hiện hành theo hạng CSYT và trình độ bác sĩ' })
  getActive() {
    return this.service.getPublic();
  }
}

@ApiTags('Admin – Chính sách giá')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('api/v1/admin/pricing-policy')
export class AdminPricingPolicyController {
  constructor(private readonly service: PricingPolicyService) {}

  @Get()
  @ApiOperation({ summary: 'Chính sách giá đang hiệu lực và lịch sử phiên bản' })
  async get() {
    const [active, history] = await Promise.all([
      this.service.getActive(),
      this.service.history(),
    ]);
    return { active, history };
  }

  @Get('options')
  @ApiOperation({
    summary: 'Danh mục hạng CSYT và nhóm trình độ bác sĩ đang áp dụng (từ DB)',
  })
  getOptions() {
    return this.service.getPricingOptions();
  }

  @Post()
  @ApiOperation({ summary: 'Lưu phiên bản chính sách giá mới (hợp đồng cũ giữ nguyên giá đã chốt)' })
  publish(@Req() req: AuthenticatedRequest, @Body() dto: PublishPricingPolicyDto) {
    return this.service.publish(dto, req.user.id);
  }
}

@ApiTags('Facilities – Hạng CSYT')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('HEALTHCARE_FACILITY')
@Controller('api/v1/facilities/me/pricing-tier')
export class FacilityPricingTierController {
  constructor(private readonly service: PricingPolicyService) {}

  @Get()
  @ApiOperation({ summary: 'Hạng CSYT đã khai và trạng thái xác nhận' })
  get(@Req() req: AuthenticatedRequest) {
    return this.service.getFacilityTierForUser(req.user.id);
  }

  @Put()
  @ApiOperation({ summary: 'CSYT khai hạng (chờ Admin xác nhận)' })
  declare(@Req() req: AuthenticatedRequest, @Body() dto: DeclareFacilityTierDto) {
    return this.service.declareFacilityTier(req.user.id, dto);
  }
}

@ApiTags('Admin – Hạng CSYT')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('api/v1/admin/facility-tiers')
export class AdminFacilityTierController {
  constructor(private readonly service: PricingPolicyService) {}

  @Get()
  @ApiOperation({
    summary: 'Danh mục hạng và cấp chuyên môn kỹ thuật CSYT đang áp dụng',
  })
  listCatalog() {
    return this.service.listActiveFacilityTierCatalog();
  }

  @Get('pending')
  @ApiOperation({ summary: 'CSYT khai hạng cao, đang chờ xác nhận' })
  pending() {
    return this.service.listPendingFacilityTiers();
  }

  @Get(':facilityId')
  get(@Param('facilityId', ParseUUIDPipe) facilityId: string) {
    return this.service.getFacilityTierById(facilityId);
  }

  @Patch(':facilityId')
  @ApiOperation({ summary: 'Admin đặt/xác nhận hạng CSYT' })
  set(
    @Req() req: AuthenticatedRequest,
    @Param('facilityId', ParseUUIDPipe) facilityId: string,
    @Body() dto: AdminSetFacilityTierDto,
  ) {
    return this.service.adminSetFacilityTier(facilityId, dto, req.user.id);
  }
}
