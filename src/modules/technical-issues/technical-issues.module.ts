import { Module } from '@nestjs/common';
import { AuthAccessModule } from '../../core/auth/auth-access.module';
import { CoreMailerModule } from '../../core/mailer/core-mailer.module';
import { TechnicalIssuesController } from './controllers/technical-issues.controller';
import { TechnicalIssuesService } from './services/technical-issues.service';

@Module({
  imports: [AuthAccessModule, CoreMailerModule],
  controllers: [TechnicalIssuesController],
  providers: [TechnicalIssuesService],
})
export class TechnicalIssuesModule {}
