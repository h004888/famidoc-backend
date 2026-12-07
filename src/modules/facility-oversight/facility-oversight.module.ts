import { Module } from '@nestjs/common';
import { AuthAccessModule } from '../../core/auth/auth-access.module';
import { PrismaModule } from '../../core/database/prisma.module';
import { FacilityOversightController } from './controllers/facility-oversight.controller';
import { FACILITY_OVERSIGHT_REPOSITORY } from './repositories/facility-oversight.repository.interface';
import { PrismaFacilityOversightRepository } from './repositories/prisma-facility-oversight.repository';
import { FacilityOversightService } from './services/facility-oversight.service';

/** CSYT giám sát hoạt động chuyên môn của bác sĩ: lịch sử khám (tầng A) và hồ sơ chuyên môn có kiểm soát (tầng B). */
@Module({
  imports: [AuthAccessModule, PrismaModule],
  controllers: [FacilityOversightController],
  providers: [
    FacilityOversightService,
    { provide: FACILITY_OVERSIGHT_REPOSITORY, useClass: PrismaFacilityOversightRepository },
  ],
})
export class FacilityOversightModule {}
