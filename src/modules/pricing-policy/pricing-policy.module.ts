import { Global, Module } from '@nestjs/common';
import { AuthAccessModule } from '../../core/auth/auth-access.module';
import { PrismaModule } from '../../core/database/prisma.module';
import {
  AdminFacilityTierController,
  AdminPricingPolicyController,
  FacilityPricingTierController,
  PublicPricingPolicyController,
} from './pricing-policy.controller';
import { PricingPolicyService } from './pricing-policy.service';

/** Phụ thu giá gói theo hạng CSYT và trình độ bác sĩ (dùng chung cho báo giá, hợp đồng, ghép bác sĩ). */
@Global()
@Module({
  imports: [AuthAccessModule, PrismaModule],
  controllers: [
    PublicPricingPolicyController,
    AdminPricingPolicyController,
    FacilityPricingTierController,
    AdminFacilityTierController,
  ],
  providers: [PricingPolicyService],
  exports: [PricingPolicyService],
})
export class PricingPolicyModule {}
