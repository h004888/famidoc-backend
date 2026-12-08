import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { PaymentEnvironment } from '../sepay/sepay-api.types';

export const SECRET_CONTROL_CHAR_REGEX = /[\r\n\t\0]/;
export const MASKED_VALUE_REGEX = /[•*]{4,}/;
export const GATEWAY_REGEX = /^[A-Za-z0-9 -]{1,100}$/;
export const ACCOUNT_NUMBER_REGEX = /^\d{5,19}$/;
export const UUID_REGEX =
  /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export class PaymentSettingsDraftDto {
  @IsIn(['TEST', 'LIVE']) environment!: PaymentEnvironment;
  @IsInt() @Min(0) expectedRevision!: number;
  @IsString() @Matches(ACCOUNT_NUMBER_REGEX) accountNumber!: string;
  @IsString() @MaxLength(100) gateway!: string;
  @IsUUID() bankAccountId!: string;
  @IsIn(['hmac', 'apikey']) authMethod!: 'hmac' | 'apikey';
  @IsOptional() @IsString() @MaxLength(4096) apiToken?: string;
  @IsOptional() @IsString() @MaxLength(4096) webhookSecret?: string;
  @IsOptional() @IsString() @MaxLength(4096) webhookApiKey?: string;
}
export class PaymentSettingsEnvironmentDto {
  @IsIn(['TEST', 'LIVE']) environment!: PaymentEnvironment;
}
export class PaymentSettingsHistoryQueryDto extends PaymentSettingsEnvironmentDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) limit?: number;
  @IsOptional() @IsUUID() cursor?: string;
}
export class PaymentTestSessionDto extends PaymentSettingsEnvironmentDto {
  @IsInt() @Min(1) revision!: number;
  @IsUUID() requestId!: string;
  @IsInt() @Min(1000) @Max(100000) amountVnd!: number;
  @IsOptional() @IsBoolean() confirmRealMoney?: boolean;
}
export interface PaymentSettingsSnapshot {
  environment: PaymentEnvironment;
  revision: number;
  revisionId: string | null;
  monitoredAccountId: string | null;
  accountNumber: string;
  gateway: string;
  bankAccountId: string;
  authMethod: 'hmac' | 'apikey';
  apiToken: string;
  webhookSecret?: string;
  webhookApiKey?: string;
  ttlMinutes: number;
}
export const normalizeGateway = (gateway: string) =>
  gateway.trim().toLowerCase();
export const maskAccountNumber = (accountNumber: string) =>
  accountNumber ? `••••${accountNumber.slice(-4)}` : 'Chưa cấu hình';
