import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export class ListCareConversationsQueryDto {
  @ApiPropertyOptional({ enum: ['ALL', 'UNREAD', 'ACTIVE', 'EXPIRED'] })
  @IsOptional()
  @IsIn(['ALL', 'UNREAD', 'ACTIVE', 'EXPIRED'])
  filter?: 'ALL' | 'UNREAD' | 'ACTIVE' | 'EXPIRED';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class ListCareMessagesQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  cursor?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  conversationId?: string;

  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class SendCareMessageDto {
  @ApiProperty({ minLength: 1, maxLength: 2000 })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  content!: string;
}

export class MarkCareConversationReadDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  lastReadMessageId?: string;
}
