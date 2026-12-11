import { Module } from '@nestjs/common';
import { AuthAccessModule } from '../../core/auth/auth-access.module';
import { PrismaModule } from '../../core/database/prisma.module';
import { StorageModule } from '../../core/services/storage.module';
import { CareChatSseService } from './care-chat-sse.service';
import { CareChatController } from './care-chat.controller';
import { CareChatRepository } from './care-chat.repository';
import { CareChatService } from './care-chat.service';

@Module({
  imports: [AuthAccessModule, PrismaModule, StorageModule],
  controllers: [CareChatController],
  providers: [CareChatRepository, CareChatSseService, CareChatService],
  exports: [CareChatService],
})
export class CareChatModule {}
