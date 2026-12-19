import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../../core/auth/authenticated-request';
import { JwtAuthGuard } from '../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../core/auth/roles.guard';
import {
  AdminSetFacilityTierDto,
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
