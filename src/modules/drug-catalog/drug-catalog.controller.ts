import {
  Body,
  Controller,
  Get,
  Header,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../../core/auth/authenticated-request';
import { JwtAuthGuard } from '../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../core/auth/roles.guard';
import { DrugCatalogService } from './drug-catalog.service';
import { SubmitManualDrugDto } from './dtos/submit-manual-drug.dto';

@ApiTags('Drug Catalog')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/drug-catalog')
@UseGuards(JwtAuthGuard, RolesGuard)
export class DrugCatalogController {
  constructor(private readonly drugCatalogService: DrugCatalogService) {}

  @Get()
  @Roles('DOCTOR', 'ADMIN')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Tìm kiếm thuốc trong danh mục' })
  search(@Req() req: AuthenticatedRequest, @Query('q') q = '') {
    return this.drugCatalogService.search(q, req.user);
  }

  @Post('manual')
  @Roles('DOCTOR')
  @ApiOperation({ summary: 'Bác sĩ thêm thuốc ngoài danh mục (chờ duyệt)' })
  submitManual(
    @Req() req: AuthenticatedRequest,
    @Body() dto: SubmitManualDrugDto,
  ) {
    return this.drugCatalogService.submitManual(req.user, dto);
  }
}
