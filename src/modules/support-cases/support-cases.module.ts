import { Module } from '@nestjs/common';
import { AuthAccessModule } from '../../core/auth/auth-access.module';
import { CoreMailerModule } from '../../core/mailer/core-mailer.module';
import { StorageModule } from '../../core/services/storage.module';
import { SupportCasesController } from './controllers/support-cases.controller';
import { SupportCasesService } from './services/support-cases.service';

@Module({
  imports: [AuthAccessModule, CoreMailerModule, StorageModule],
  controllers: [SupportCasesController],
  providers: [SupportCasesService],
  exports: [SupportCasesService],
})
export class SupportCasesModule {}
