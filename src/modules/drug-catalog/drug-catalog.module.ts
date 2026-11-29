import { Module } from '@nestjs/common';
import { AuthAccessModule } from '../../core/auth/auth-access.module';
import { PrismaModule } from '../../core/database/prisma.module';
import { AdminDrugCatalogController } from './admin-drug-catalog.controller';
import { DrugCatalogController } from './drug-catalog.controller';
import { DrugCatalogService } from './drug-catalog.service';

@Module({
  imports: [AuthAccessModule, PrismaModule],
  controllers: [DrugCatalogController, AdminDrugCatalogController],
  providers: [DrugCatalogService],
  exports: [DrugCatalogService],
})
export class DrugCatalogModule {}
