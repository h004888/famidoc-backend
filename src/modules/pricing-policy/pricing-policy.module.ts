import { Global, Module } from '@nestjs/common';
import { AuthAccessModule } from '../../core/auth/auth-access.module';
import { PrismaModule } from '../../core/database/prisma.module';
import {
  AdminFacilityTierController,
  AdminPricingPolicyController,
  PublicPricingPolicyController,
} from './pricing-policy.controller';
import { PricingPolicyService } from './pricing-policy.service';
import { AdminTierCatalogCrudController } from './tier-catalog-crud.controller';
import { TierCatalogCrudService } from './tier-catalog-crud.service';

/** Phụ thu giá gói theo hạng CSYT và trình độ bác sĩ (dùng chung cho báo giá, hợp đồng, ghép bác sĩ). */
@Global()
@Module({
  imports: [AuthAccessModule, PrismaModule],
  controllers: [
    PublicPricingPolicyController,
    AdminPricingPolicyController,
    AdminFacilityTierController,
    AdminTierCatalogCrudController,
  ],
  providers: [PricingPolicyService, TierCatalogCrudService],
  exports: [PricingPolicyService, TierCatalogCrudService],
})
export class PricingPolicyModule {}
