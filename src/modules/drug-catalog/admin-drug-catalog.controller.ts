import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../../core/auth/jwt-auth.guard';
import { Roles, RolesGuard } from '../../core/auth/roles.guard';
import { DrugCatalogErrorCode } from '../../core/constants/error-codes.constant';
import { BaseApiException } from '../../core/exceptions/api.exception';
import { parseDavExcel } from './drug-catalog-import.util';
import { DrugCatalogService } from './drug-catalog.service';
import { SubmitManualDrugDto } from './dtos/submit-manual-drug.dto';
import { UpdateDrugCatalogDto } from './dtos/update-drug-catalog.dto';

@ApiTags('Admin Drug Catalog')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/admin/drug-catalog')
@Roles('ADMIN')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AdminDrugCatalogController {
  constructor(private readonly drugCatalogService: DrugCatalogService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Danh sách và tìm kiếm thuốc trong danh mục (Admin)',
  })
  listCatalog(@Query('q') q = '') {
    return this.drugCatalogService.listCatalog(q);
  }

  @Post('import')
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({ summary: 'Nhập danh mục thuốc từ Excel Cục QLD' })
  async importExcel(@UploadedFile() file?: { buffer?: Buffer }) {
    if (!file?.buffer) {
      throw new BaseApiException({
        errorCode: DrugCatalogErrorCode.DRUG_IMPORT_INVALID_FILE,
        status: HttpStatus.BAD_REQUEST,
        message: 'Vui lòng chọn file Excel (.xlsx) để nhập.',
        detail: 'Vui lòng chọn file Excel (.xlsx) để nhập.',
      });
    }
    const parsed = await parseDavExcel(file.buffer);
    const result = await this.drugCatalogService.importRows(parsed.rows);
    return {
      created: result.created,
      updated: result.updated,
      errors: [...parsed.errors, ...result.errors],
    };
  }

  @Post()
  @ApiOperation({ summary: 'Admin thêm/cập nhật 1 thuốc ACTIVE' })
  create(@Body() dto: SubmitManualDrugDto) {
    return this.drugCatalogService.createActive(dto);
  }

  @Get('pending')
  @ApiOperation({ summary: 'Danh sách thuốc chờ duyệt' })
  listPending() {
    return this.drugCatalogService.listPending();
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Cập nhật thông tin thuốc trong danh mục' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDrugCatalogDto,
  ) {
    return this.drugCatalogService.update(id, dto);
  }

  @Delete(':id')
  @ApiOperation({
    summary:
      'Xóa thuốc trong danh mục (ngừng kích hoạt nếu đã có đơn thuốc tham chiếu)',
  })
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.drugCatalogService.remove(id);
  }

  @Post(':id/approve')
  @ApiOperation({ summary: 'Duyệt thuốc chờ duyệt' })
  approve(@Param('id', ParseUUIDPipe) id: string) {
    return this.drugCatalogService.approve(id);
  }

  @Post(':id/reject')
  @ApiOperation({ summary: 'Từ chối thuốc chờ duyệt' })
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { reason?: string },
  ) {
    return this.drugCatalogService.reject(id, body?.reason);
  }

  @Post(':id/merge')
  @ApiOperation({ summary: 'Ghép thuốc chờ duyệt vào thuốc ACTIVE' })
  merge(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { targetId: string },
  ) {
    return this.drugCatalogService.merge(id, body.targetId);
  }
}
