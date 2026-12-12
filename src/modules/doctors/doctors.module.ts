import { Module } from '@nestjs/common';
import { PrismaModule } from '../../core/database/prisma.module';
import { AuthAccessModule } from '../../core/auth/auth-access.module';
import { StorageModule } from '../../core/services/storage.module';
import { VietnamAddressModule } from '../../core/services/vietnam-address.module';
import { ContractsModule } from '../contracts/contracts.module';
import { FacilitiesDoctorsController } from './controllers/facilities-doctors.controller';
import { DoctorsController } from './controllers/doctors.controller';
import { DoctorFamiliesController } from './controllers/doctor-families.controller';
import { DoctorFamiliesService } from './services/doctor-families.service';
import { ProfileBasicService } from './services/profile-basic.service';
import { ProfileRevisionService } from './services/profile-revision.service';
import {
  AdminRevisionsController,
  DoctorRevisionsController,
  FacilityDoctorRevisionsController,
  FacilityRevisionsController,
  RevisionFilesController,
} from './controllers/profile-revisions.controller';
import { FacilitiesController } from './controllers/facilities.controller';
import { AdminFacilitiesController } from './controllers/admin-facilities.controller';
import { DoctorQuotaProposalsController } from './controllers/doctor-quota-proposals.controller';
import { DoctorsServiceImpl } from './services/impl/doctors.service.impl';
import { DoctorQuotaProposalsService } from './services/doctor-quota-proposals.service';
import { DOCTORS_SERVICE_TOKEN } from './services/interfaces/doctors.service.interface';

@Module({
  imports: [PrismaModule, AuthAccessModule, StorageModule, VietnamAddressModule, ContractsModule],
  controllers: [
    FacilitiesDoctorsController,
    DoctorFamiliesController,
    DoctorsController,
    FacilitiesController,
    AdminFacilitiesController,
    DoctorQuotaProposalsController,
    DoctorRevisionsController,
    FacilityRevisionsController,
    FacilityDoctorRevisionsController,
    AdminRevisionsController,
    RevisionFilesController,
  ],
  providers: [
    {
      provide: DOCTORS_SERVICE_TOKEN,
      useClass: DoctorsServiceImpl,
    },
    DoctorQuotaProposalsService,
    DoctorFamiliesService,
    ProfileBasicService,
    ProfileRevisionService,
  ],
  exports: [DOCTORS_SERVICE_TOKEN, DoctorQuotaProposalsService],
})
export class DoctorsModule {}
