import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../core/auth/roles.guard';
import {
  CreateDoctorClinicalTierCatalogDto,
  CreateDoctorGroupMappedCatalogDto,
  CreateDoctorPricingGroupDto,
  CreateFacilityPricingTierDto,
  CreateFacilityTierCatalogDto,
  UpdateDoctorClinicalTierCatalogDto,
  UpdateDoctorGroupMappedCatalogDto,
  UpdateDoctorPricingGroupDto,
  UpdateFacilityPricingTierDto,
  UpdateFacilityTierCatalogDto,
} from './tier-catalog-crud.dto';
import { TierCatalogCrudService } from './tier-catalog-crud.service';

@ApiTags('Admin – Danh mục Phân hạng CSYT & Bác sĩ')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('api/v1/admin/tier-catalogs')
export class AdminTierCatalogCrudController {
  constructor(private readonly crud: TierCatalogCrudService) {}

  // ── Facility Pricing Tiers ────────────────────────────────────────────────

  @Get('facility-pricing-tiers')
  @ApiOperation({ summary: 'Danh sách bậc giá CSYT' })
  listFacilityPricingTiers(@Query('activeOnly') activeOnly?: string) {
    return this.crud.listFacilityPricingTiers(activeOnly === 'true');
  }

  @Post('facility-pricing-tiers')
  @ApiOperation({ summary: 'Thêm bậc giá CSYT' })
  createFacilityPricingTier(@Body() dto: CreateFacilityPricingTierDto) {
    return this.crud.createFacilityPricingTier(dto);
  }

  @Patch('facility-pricing-tiers/:id')
  @ApiOperation({ summary: 'Cập nhật bậc giá CSYT' })
  updateFacilityPricingTier(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFacilityPricingTierDto,
  ) {
    return this.crud.updateFacilityPricingTier(id, dto);
  }

  @Delete('facility-pricing-tiers/:id')
  @ApiOperation({ summary: 'Xóa hoặc ngừng áp dụng bậc giá CSYT' })
  deleteFacilityPricingTier(@Param('id', ParseUUIDPipe) id: string) {
    return this.crud.deleteFacilityPricingTier(id);
  }

  // ── Doctor Pricing Groups ─────────────────────────────────────────────────

  @Get('doctor-pricing-groups')
  @ApiOperation({ summary: 'Danh sách nhóm giá trình độ bác sĩ' })
  listDoctorPricingGroups(@Query('activeOnly') activeOnly?: string) {
    return this.crud.listDoctorPricingGroups(activeOnly === 'true');
  }

  @Post('doctor-pricing-groups')
  @ApiOperation({ summary: 'Thêm nhóm giá trình độ bác sĩ' })
  createDoctorPricingGroup(@Body() dto: CreateDoctorPricingGroupDto) {
    return this.crud.createDoctorPricingGroup(dto);
  }

  @Patch('doctor-pricing-groups/:id')
  @ApiOperation({ summary: 'Cập nhật nhóm giá trình độ bác sĩ' })
  updateDoctorPricingGroup(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDoctorPricingGroupDto,
  ) {
    return this.crud.updateDoctorPricingGroup(id, dto);
  }

  @Delete('doctor-pricing-groups/:id')
  @ApiOperation({ summary: 'Xóa hoặc ngừng áp dụng nhóm giá trình độ bác sĩ' })
  deleteDoctorPricingGroup(@Param('id', ParseUUIDPipe) id: string) {
    return this.crud.deleteDoctorPricingGroup(id);
  }

  // ── Facility Tier Catalogs ────────────────────────────────────────────────

  @Get('facility-tiers')
  @ApiOperation({ summary: 'Danh mục hạng & cấp chuyên môn CSYT chi tiết' })
  listFacilityTierCatalogs(@Query('activeOnly') activeOnly?: string) {
    return this.crud.listFacilityTierCatalogs(activeOnly === 'true');
  }

  @Post('facility-tiers')
  @ApiOperation({ summary: 'Thêm hạng CSYT chi tiết' })
  createFacilityTierCatalog(@Body() dto: CreateFacilityTierCatalogDto) {
    return this.crud.createFacilityTierCatalog(dto);
  }

  @Patch('facility-tiers/:id')
  @ApiOperation({ summary: 'Cập nhật hạng CSYT chi tiết' })
  updateFacilityTierCatalog(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFacilityTierCatalogDto,
  ) {
    return this.crud.updateFacilityTierCatalog(id, dto);
  }

  @Delete('facility-tiers/:id')
  @ApiOperation({ summary: 'Xóa hoặc ngừng áp dụng hạng CSYT chi tiết' })
  deleteFacilityTierCatalog(@Param('id', ParseUUIDPipe) id: string) {
    return this.crud.deleteFacilityTierCatalog(id);
  }

  // ── Doctor Degrees ────────────────────────────────────────────────────────

  @Get('doctor-degrees')
  @ApiOperation({ summary: 'Danh mục học vị bác sĩ' })
  listDoctorDegrees(@Query('activeOnly') activeOnly?: string) {
    return this.crud.listDoctorDegrees(activeOnly === 'true');
  }

  @Post('doctor-degrees')
  @ApiOperation({ summary: 'Thêm học vị bác sĩ' })
  createDoctorDegree(@Body() dto: CreateDoctorGroupMappedCatalogDto) {
    return this.crud.createDoctorDegree(dto);
  }

  @Patch('doctor-degrees/:id')
  @ApiOperation({ summary: 'Cập nhật học vị bác sĩ' })
  updateDoctorDegree(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDoctorGroupMappedCatalogDto,
  ) {
    return this.crud.updateDoctorDegree(id, dto);
  }

  @Delete('doctor-degrees/:id')
  @ApiOperation({ summary: 'Xóa hoặc ngừng áp dụng học vị bác sĩ' })
  deleteDoctorDegree(@Param('id', ParseUUIDPipe) id: string) {
    return this.crud.deleteDoctorDegree(id);
  }

  // ── Doctor Academic Titles ────────────────────────────────────────────────

  @Get('doctor-academic-titles')
  @ApiOperation({ summary: 'Danh mục học hàm bác sĩ' })
  listDoctorAcademicTitles(@Query('activeOnly') activeOnly?: string) {
    return this.crud.listDoctorAcademicTitles(activeOnly === 'true');
  }

  @Post('doctor-academic-titles')
  @ApiOperation({ summary: 'Thêm học hàm bác sĩ' })
  createDoctorAcademicTitle(@Body() dto: CreateDoctorGroupMappedCatalogDto) {
    return this.crud.createDoctorAcademicTitle(dto);
  }

  @Patch('doctor-academic-titles/:id')
  @ApiOperation({ summary: 'Cập nhật học hàm bác sĩ' })
  updateDoctorAcademicTitle(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDoctorGroupMappedCatalogDto,
  ) {
    return this.crud.updateDoctorAcademicTitle(id, dto);
  }

  @Delete('doctor-academic-titles/:id')
  @ApiOperation({ summary: 'Xóa hoặc ngừng áp dụng học hàm bác sĩ' })
  deleteDoctorAcademicTitle(@Param('id', ParseUUIDPipe) id: string) {
    return this.crud.deleteDoctorAcademicTitle(id);
  }

  // ── Doctor Clinical Tiers ─────────────────────────────────────────────────

  @Get('doctor-clinical-tiers')
  @ApiOperation({ summary: 'Danh mục hạng lâm sàng bác sĩ' })
  listDoctorClinicalTiers(@Query('activeOnly') activeOnly?: string) {
    return this.crud.listDoctorClinicalTiers(activeOnly === 'true');
  }

  @Post('doctor-clinical-tiers')
  @ApiOperation({ summary: 'Thêm hạng lâm sàng bác sĩ' })
  createDoctorClinicalTier(@Body() dto: CreateDoctorClinicalTierCatalogDto) {
    return this.crud.createDoctorClinicalTier(dto);
  }

  @Patch('doctor-clinical-tiers/:id')
  @ApiOperation({ summary: 'Cập nhật hạng lâm sàng bác sĩ' })
  updateDoctorClinicalTier(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDoctorClinicalTierCatalogDto,
  ) {
    return this.crud.updateDoctorClinicalTier(id, dto);
  }

  @Delete('doctor-clinical-tiers/:id')
  @ApiOperation({ summary: 'Xóa hoặc ngừng áp dụng hạng lâm sàng bác sĩ' })
  deleteDoctorClinicalTier(@Param('id', ParseUUIDPipe) id: string) {
    return this.crud.deleteDoctorClinicalTier(id);
  }
}
