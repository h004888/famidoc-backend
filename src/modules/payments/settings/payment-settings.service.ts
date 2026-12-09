import {
  ConflictException,
  Injectable,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PaymentsConfig } from '../payments.config';
import { SePayReconciliationConfig } from '../sepay/sepay-reconciliation.config';
import { PaymentSettingsRepository } from './payment-settings.repository';
import {
  ACCOUNT_NUMBER_REGEX,
  GATEWAY_REGEX,
  MASKED_VALUE_REGEX,
  SECRET_CONTROL_CHAR_REGEX,
  UUID_REGEX,
  maskAccountNumber,
  type PaymentSettingsDraftDto,
  type PaymentSettingsSnapshot,
} from './payment-settings.dto';
import { PrismaService } from '../../../core/database/prisma.service';

export interface PaymentSettingsFieldError {
  field: string;
  code: string;
  message: string;
}

@Injectable()
export class PaymentSettingsService {
  constructor(
    readonly repository: PaymentSettingsRepository,
    readonly config: PaymentsConfig,
    readonly sepay: SePayReconciliationConfig,
  ) {}
  environmentSnapshot(
    environment: 'TEST' | 'LIVE',
  ): PaymentSettingsSnapshot | null {
    try {
      const destination = this.config.getDestination();
      const authMethod = this.config.getWebhookAuthMethod() as
        'hmac' | 'apikey';
      return {
        environment,
        revision: 0,
        revisionId: null,
        monitoredAccountId: null,
        ...destination,
        bankAccountId: this.sepay.getBankAccountId(environment),
        apiToken: this.sepay.getToken(environment),
        authMethod,
        ...(authMethod === 'hmac'
          ? { webhookSecret: this.config.getWebhookSecret() }
          : { webhookApiKey: this.config.getWebhookApiKey() }),
      };
    } catch {
      return null;
    }
  }
  async resolveSnapshot(environment: 'TEST' | 'LIVE') {
    const snapshot = await this.repository.current(environment);
    if (snapshot) return snapshot;
    const legacy = this.environmentSnapshot(environment);
    if (!legacy)
      throw new ServiceUnavailableException('PAYMENT_SETTINGS_UNCONFIGURED');
    return legacy;
  }
  async resolveDraft(
    dto: PaymentSettingsDraftDto,
  ): Promise<PaymentSettingsSnapshot> {
    if (!['TEST', 'LIVE'].includes(dto.environment))
      throw new UnprocessableEntityException('INVALID_ENVIRONMENT');
    const current =
      (await this.repository.current(dto.environment)) ??
      this.environmentSnapshot(dto.environment);
    if (
      !Number.isInteger(dto.expectedRevision) ||
      dto.expectedRevision !== (current?.revision ?? 0)
    )
      throw new ConflictException('SETTINGS_REVISION_CONFLICT');
    const rawAccountNumber = dto.accountNumber;
    const rawGateway = dto.gateway;
    const gateway =
      typeof rawGateway === 'string'
        ? rawGateway.replace(/[\u0000-\u001F\u200B\uFEFF]/g, '').trim()
        : '';
    const bankAccountId =
      typeof dto.bankAccountId === 'string'
        ? dto.bankAccountId.trim().toLowerCase()
        : '';
    const fieldErrors: PaymentSettingsFieldError[] = [];

    if (
      typeof rawAccountNumber !== 'string' ||
      MASKED_VALUE_REGEX.test(rawAccountNumber) ||
      !ACCOUNT_NUMBER_REGEX.test(rawAccountNumber)
    ) {
      fieldErrors.push({
        field: 'accountNumber',
        code: MASKED_VALUE_REGEX.test(String(rawAccountNumber ?? ''))
          ? 'MASKED_VALUE_REJECTED'
          : 'INVALID_ACCOUNT_NUMBER',
        message:
          'Nhập đúng 5–19 chữ số (0–9), giữ số 0 đầu, không chứa khoảng trắng hoặc ký tự đặc biệt.',
      });
    } else if (dto.environment === 'LIVE' && /^0+$/.test(rawAccountNumber)) {
      fieldErrors.push({
        field: 'accountNumber',
        code: 'LIVE_DUMMY_ACCOUNT_FORBIDDEN',
        message: 'Môi trường THẬT (LIVE) cần số tài khoản thật.',
      });
    }

    if (!gateway || !GATEWAY_REGEX.test(gateway)) {
      fieldErrors.push({
        field: 'gateway',
        code: 'INVALID_GATEWAY',
        message:
          'Nhập tên ngân hàng chuẩn SePay (1–100 ký tự, chỉ chữ, số, khoảng trắng, gạch ngang).',
      });
    } else if (dto.environment === 'LIVE' && /test/i.test(gateway)) {
      fieldErrors.push({
        field: 'gateway',
        code: 'LIVE_TEST_GATEWAY_FORBIDDEN',
        message: 'Môi trường THẬT (LIVE) không chấp nhận ngân hàng thử nghiệm.',
      });
    }

    if (!UUID_REGEX.test(bankAccountId)) {
      fieldErrors.push({
        field: 'bankAccountId',
        code: 'INVALID_UUID',
        message: 'Nhập đúng mã UUID tài khoản do SePay cung cấp.',
      });
    }

    if (!['hmac', 'apikey'].includes(dto.authMethod)) {
      fieldErrors.push({
        field: 'authMethod',
        code: 'INVALID_AUTH_METHOD',
        message: 'Phương thức xác thực webhook không hợp lệ.',
      });
    }

    const validateSecretInput = (
      field: 'apiToken' | 'webhookSecret' | 'webhookApiKey',
      raw: string | undefined,
      minLen: number,
      required: boolean,
    ): string | undefined => {
      if (raw !== undefined && typeof raw !== 'string') {
        fieldErrors.push({
          field,
          code: 'INVALID_SECRET_FORMAT',
          message: 'Giá trị khóa phải là chuỗi hợp lệ.',
        });
        return undefined;
      }
      if (raw && SECRET_CONTROL_CHAR_REGEX.test(raw)) {
        fieldErrors.push({
          field,
          code: 'INVALID_SECRET_FORMAT',
          message: 'Khóa bảo mật không được chứa ký tự xuống dòng hoặc tab.',
        });
        return undefined;
      }
      const trimmed = raw?.trim() ?? '';
      if (trimmed && MASKED_VALUE_REGEX.test(trimmed)) {
        fieldErrors.push({
          field,
          code: 'MASKED_VALUE_REJECTED',
          message: 'Không gửi chuỗi đã che làm khóa mới.',
        });
        return undefined;
      }
      if (!trimmed) {
        if (required) {
          fieldErrors.push({
            field,
            code:
              field === 'apiToken'
                ? 'REQUIRED_API_TOKEN'
                : 'REQUIRED_WEBHOOK_SECRET',
            message:
              field === 'apiToken'
                ? 'Cần nhập API Token từ SePay.'
                : 'Khóa xác thực webhook cần từ 32 đến 4096 ký tự.',
          });
        }
        return undefined;
      }
      if (trimmed.length < minLen || trimmed.length > 4096) {
        fieldErrors.push({
          field,
          code: 'SECRET_LENGTH_OUT_OF_RANGE',
          message:
            field === 'apiToken'
              ? 'API Token từ 1 đến 4096 ký tự.'
              : 'Khóa xác thực webhook cần từ 32 đến 4096 ký tự.',
        });
        return undefined;
      }
      return trimmed;
    };

    const nextApiToken = validateSecretInput(
      'apiToken',
      dto.apiToken,
      1,
      !current?.apiToken,
    );
    const nextWebhookSecret = validateSecretInput(
      'webhookSecret',
      dto.webhookSecret,
      32,
      dto.authMethod === 'hmac' && !current?.webhookSecret,
    );
    const nextWebhookApiKey = validateSecretInput(
      'webhookApiKey',
      dto.webhookApiKey,
      32,
      dto.authMethod === 'apikey' && !current?.webhookApiKey,
    );

    if (fieldErrors.length > 0) {
      throw new UnprocessableEntityException({
        errorCode: 'VALIDATION_FAILED',
        message: 'Dữ liệu cấu hình không hợp lệ.',
        fieldErrors,
      });
    }

    const accountNumber = rawAccountNumber;
    const apiToken = nextApiToken || current?.apiToken || '';
    const webhookSecret = nextWebhookSecret || current?.webhookSecret;
    const webhookApiKey = nextWebhookApiKey || current?.webhookApiKey;
    return {
      environment: dto.environment,
      revision: current?.revision ?? 0,
      revisionId: current?.revisionId ?? null,
      monitoredAccountId: current?.monitoredAccountId ?? null,
      accountNumber,
      gateway,
      bankAccountId,
      authMethod: dto.authMethod,
      apiToken,
      webhookSecret,
      webhookApiKey,
      ttlMinutes: 15,
    };
  }
  publicSettings(
    snapshot: PaymentSettingsSnapshot | null,
    environment: 'TEST' | 'LIVE',
    lastVerifiedAt: Date | null = null,
  ) {
    const webhookUrl = '/api/v1/payments/webhook/vietqr';
    const rawBaseUrl = (process.env.API_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
    const baseUrl =
      environment === 'LIVE' && rawBaseUrl.startsWith('http://')
        ? rawBaseUrl.replace(/^http:\/\//, 'https://')
        : rawBaseUrl;
    return {
      environment,
      activeEnvironment: this.config.getEnvironment(),
      revision: snapshot?.revision ?? 0,
      persisted: Boolean(snapshot?.revisionId),
      accountNumber: snapshot?.accountNumber ?? '',
      gateway: snapshot?.gateway ?? '',
      bankAccountId: snapshot?.bankAccountId ?? '',
      authMethod: snapshot?.authMethod ?? 'hmac',
      ttlMinutes: 15,
      hasApiToken: Boolean(snapshot?.apiToken),
      hasWebhookSecret: Boolean(snapshot?.webhookSecret),
      hasWebhookApiKey: Boolean(snapshot?.webhookApiKey),
      webhookUrl,
      webhookFullUrl: baseUrl ? `${baseUrl}${webhookUrl}` : webhookUrl,
      lastVerifiedAt: lastVerifiedAt ? lastVerifiedAt.toISOString() : null,
      simulation: process.env.PAYMENTS_MODE === 'simulation',
    };
  }
  private buildChangeSummary(
    previous: PaymentSettingsSnapshot | null,
    next: PaymentSettingsSnapshot,
  ): string {
    if (!previous || !previous.revisionId) {
      return `Khởi tạo cấu hình: ${next.gateway} ${maskAccountNumber(next.accountNumber)}`;
    }
    const parts: string[] = [];
    if (
      previous.gateway !== next.gateway ||
      previous.accountNumber !== next.accountNumber
    ) {
      parts.push(
        `Đổi tài khoản: ${previous.gateway} ${maskAccountNumber(previous.accountNumber)} -> ${next.gateway} ${maskAccountNumber(next.accountNumber)}`,
      );
    }
    if (previous.bankAccountId !== next.bankAccountId) {
      parts.push('Cập nhật ID tài khoản SePay');
    }
    if (previous.apiToken !== next.apiToken) {
      parts.push('Thay API Token');
    }
    if (previous.authMethod !== next.authMethod) {
      parts.push(
        `Đổi xác thực Webhook sang ${next.authMethod === 'hmac' ? 'HMAC-SHA256' : 'API Key'}`,
      );
    }
    if (
      next.authMethod === 'hmac' &&
      previous.webhookSecret !== next.webhookSecret
    ) {
      parts.push('Thay khóa HMAC-SHA256');
    }
    if (
      next.authMethod === 'apikey' &&
      previous.webhookApiKey !== next.webhookApiKey
    ) {
      parts.push('Thay Webhook API Key');
    }
    return parts.length > 0 ? parts.join('; ') : 'Cập nhật cấu hình thanh toán';
  }
  async get(environment: 'TEST' | 'LIVE') {
    const snapshot =
      (await this.repository.current(environment)) ??
      this.environmentSnapshot(environment);
    const lastVerifiedAt =
      (await this.repository.getLastVerifiedAt?.(environment)) ?? null;
    return this.publicSettings(snapshot, environment, lastVerifiedAt);
  }
  async listHistory(
    environment: 'TEST' | 'LIVE',
    limit = 20,
    cursor?: string,
  ) {
    const safeLimit = Math.min(Math.max(Number.isInteger(limit) ? limit : 20, 1), 20);
    return this.repository.listRevisions(environment, safeLimit, cursor);
  }
  async save(
    dto: PaymentSettingsDraftDto,
    actorId: string,
    prisma: PrismaService,
  ) {
    const snapshot = await this.resolveDraft(dto);
    const current = await this.repository.current(dto.environment);
    const legacy = this.environmentSnapshot(dto.environment);
    if (!current)
      await this.assertLegacyMapping(prisma, dto.environment, legacy);
    const changeSummary = this.buildChangeSummary(current ?? legacy, snapshot);
    const saved = await this.repository.save(
      snapshot,
      dto.expectedRevision,
      actorId,
      legacy,
      changeSummary,
    );
    const lastVerifiedAt =
      (await this.repository.getLastVerifiedAt?.(dto.environment)) ?? null;
    return this.publicSettings(saved, dto.environment, lastVerifiedAt);
  }
  async assertLegacyMapping(
    prisma: PrismaService,
    environment: string,
    legacy: PaymentSettingsSnapshot | null,
  ) {
    const historical = await prisma.invoice.findMany({
      where: { environment, paymentStatus: 'PENDING' },
      distinct: ['expectedAccountNumber', 'expectedGateway'],
      select: { expectedAccountNumber: true, expectedGateway: true },
    });
    if (
      historical.some(
        (row) =>
          row.expectedAccountNumber &&
          (!legacy ||
            row.expectedAccountNumber !== legacy.accountNumber ||
            row.expectedGateway?.trim().toLowerCase() !==
              legacy.gateway.trim().toLowerCase()),
      )
    )
      throw new ConflictException('LEGACY_ACCOUNT_UNCONFIGURED');
  }
}
