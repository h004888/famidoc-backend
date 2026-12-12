import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Optional,
  type RawBodyRequest,
  UnauthorizedException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { PaymentErrorCode } from '../../../core/constants/error-codes.constant';
import { UnauthorizedApiException } from '../../../core/exceptions/api.exception';
import type { Request } from 'express';
import { PaymentsClock } from '../payments.clock';
import { PaymentsConfig } from '../payments.config';
import { PaymentSettingsService } from '../settings/payment-settings.service';

export const WEBHOOK_SIGNATURE_INVALID_MESSAGE =
  'Chữ ký webhook không hợp lệ hoặc đã hết hạn. Yêu cầu bị từ chối.';

/** Độ lệch tối đa (giây) giữa timestamp ký webhook và giờ máy chủ. */
const SIGNATURE_TOLERANCE_SECONDS = 300;
const SANDBOX_TEST_WEBHOOK_PATH = '/webhooks/sepay/test';

type WebhookRequest = RawBodyRequest<Request>;

function isJsonContentType(request: WebhookRequest): boolean {
  return (
    request.headers['content-type']?.split(';')[0].trim().toLowerCase() ===
    'application/json'
  );
}

function isTestRouteDisabled(request: WebhookRequest): boolean {
  return (
    request.path === SANDBOX_TEST_WEBHOOK_PATH &&
    process.env.PAYMENTS_MODE !== 'simulation'
  );
}

function extractApiKey(request: WebhookRequest): Buffer {
  return Buffer.from(
    request.headers.authorization?.match(/^Apikey ([^\s]+)$/i)?.[1] ?? '',
  );
}

function computeSignature(
  secret: string,
  timestamp: string,
  rawBody: Buffer,
): Buffer {
  // SePay ký HMAC-SHA256 theo công thức đã đối chiếu tài liệu: timestamp + '.' + raw_body.
  // Không JSON.stringify(request.body) vì khoảng trắng/Unicode có thể khác byte gốc.
  return createHmac('sha256', secret)
    .update(timestamp)
    .update('.')
    .update(rawBody)
    .digest();
}

export interface VerifiedPaymentContext {
  environment: 'TEST' | 'LIVE';
  monitoredAccountIds: string[];
}

@Injectable()
export class SePayWebhookGuard implements CanActivate {
  constructor(
    private readonly config: PaymentsConfig,
    private readonly clock: PaymentsClock,
    @Optional() private readonly settings?: PaymentSettingsService,
  ) {}

  canActivate(context: ExecutionContext): boolean | Promise<boolean> {
    return this.settings
      ? this.verifySnapshot(context)
      : this.verifyLegacy(context);
  }

  private isTimestampOutsideWindow(timestamp: string): boolean {
    const nowSeconds = Math.floor(this.clock.now().getTime() / 1000);
    return (
      Math.abs(nowSeconds - Number(timestamp)) > SIGNATURE_TOLERANCE_SECONDS
    );
  }

  /** Xác thực theo cấu hình thanh toán lưu trong DB (nhiều tài khoản/credential). */
  private async verifySnapshot(context: ExecutionContext) {
    this.config.assertPaymentsEnabled();
    const request = context
      .switchToHttp()
      .getRequest<
        WebhookRequest & { verifiedPaymentContext?: VerifiedPaymentContext }
      >();
    if (!isJsonContentType(request))
      throw new UnsupportedMediaTypeException(
        'Use application/json for this webhook',
      );
    if (isTestRouteDisabled(request)) throw new UnauthorizedException();
    if (!Buffer.isBuffer(request.rawBody) || request.rawBody.length > 100_000)
      throw new UnauthorizedException('Nội dung webhook không hợp lệ');
    const environment = this.config.getEnvironment();
    const body = request.body as { accountNumber?: unknown; gateway?: unknown };
    if (
      typeof body.accountNumber !== 'string' ||
      typeof body.gateway !== 'string' ||
      body.gateway.length > 100 ||
      body.accountNumber.length > 34
    )
      throw new UnauthorizedException('Tài khoản webhook không hợp lệ');
    const candidates = await this.settings!.repository.credentials(
      environment,
      body.gateway,
      body.accountNumber,
      this.clock.now(),
    );
    if (
      !candidates.length &&
      !(await this.settings!.repository.current(environment))
    )
      return this.verifyLegacy(context);
    const verified = candidates.filter((candidate) => {
      if (candidate.authMethod === 'apikey') {
        const actual = extractApiKey(request);
        const expected = Buffer.from(candidate.webhookApiKey ?? '');
        return (
          actual.length > 0 &&
          actual.length === expected.length &&
          timingSafeEqual(actual, expected)
        );
      }
      const timestamp = request.headers['x-sepay-timestamp'],
        signature = request.headers['x-sepay-signature'];
      if (
        typeof timestamp !== 'string' ||
        !/^\d{1,12}$/.test(timestamp) ||
        typeof signature !== 'string' ||
        !/^sha256=[a-f0-9]{64}$/i.test(signature) ||
        this.isTimestampOutsideWindow(timestamp)
      )
        return false;
      const expected = computeSignature(
        candidate.webhookSecret ?? '',
        timestamp,
        request.rawBody!,
      );
      return timingSafeEqual(Buffer.from(signature.slice(7), 'hex'), expected);
    });
    if (!verified.length)
      throw new UnauthorizedException('Thông tin xác thực webhook không hợp lệ');
    request.verifiedPaymentContext = {
      environment,
      monitoredAccountIds: [
        ...new Set(verified.map((row) => row.monitoredAccountId!)),
      ],
    };
    return true;
  }

  /** Xác thực theo cấu hình biến môi trường (một khóa/secret duy nhất). */
  private verifyLegacy(context: ExecutionContext): boolean {
    this.config.assertPaymentsEnabled();
    const request = context.switchToHttp().getRequest<WebhookRequest>();
    if (!isJsonContentType(request)) {
      throw new UnsupportedMediaTypeException(
        'Use application/json for this webhook',
      );
    }
    if (isTestRouteDisabled(request)) {
      throw new UnauthorizedException('Đường dẫn kiểm thử cục bộ đã bị tắt');
    }
    if (this.config.getWebhookAuthMethod() === 'apikey') {
      const actual = extractApiKey(request);
      const expected = Buffer.from(this.config.getWebhookApiKey());
      if (
        actual.length !== expected.length ||
        !timingSafeEqual(actual, expected)
      ) {
        throw new UnauthorizedException('Khóa API webhook không hợp lệ');
      }
      return true;
    }
    const timestamp = request.headers['x-sepay-timestamp'];
    const signature = request.headers['x-sepay-signature'];
    if (this.isLocalDemoPing(request, timestamp, signature)) return true;
    const secret = this.config.getWebhookSecret();
    if (
      typeof timestamp !== 'string' ||
      !/^\d{1,12}$/.test(timestamp) ||
      typeof signature !== 'string' ||
      !/^sha256=[a-fA-F0-9]{64}$/.test(signature) ||
      !Buffer.isBuffer(request.rawBody)
    ) {
      throw new UnauthorizedApiException(
        PaymentErrorCode.WEBHOOK_SIGNATURE_INVALID,
        WEBHOOK_SIGNATURE_INVALID_MESSAGE,
      );
    }
    // Chặn request quá cũ hoặc quá xa trong tương lai; retry hợp lệ cần chữ ký mới.
    if (this.isTimestampOutsideWindow(timestamp)) {
      throw new UnauthorizedException(
        'Thời điểm webhook nằm ngoài khoảng cho phép',
      );
    }
    const expected = computeSignature(secret, timestamp, request.rawBody);
    const actual = Buffer.from(signature.slice(7), 'hex');
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      throw new UnauthorizedApiException(
        PaymentErrorCode.WEBHOOK_SIGNATURE_INVALID,
        WEBHOOK_SIGNATURE_INVALID_MESSAGE,
      );
    }
    return true;
  }

  /**
   * Bản tin id=0 chỉ xác nhận đường nhận webhook và không ghi giao dịch;
   * chỉ chấp nhận trên môi trường demo cục bộ.
   */
  private isLocalDemoPing(
    request: WebhookRequest,
    timestamp: unknown,
    signature: unknown,
  ): boolean {
    const databaseUrl = process.env.DATABASE_URL ?? '';
    if (
      process.env.LOCAL_SEPAY_DEMO === '1' &&
      process.env.NODE_ENV === 'development' &&
      process.env.PAYMENTS_MODE === 'simulation' &&
      request.path === '/api/v1/payments/webhook/vietqr' &&
      request.body?.id === 0 &&
      timestamp === undefined &&
      signature === undefined &&
      ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
        request.socket.remoteAddress ?? '',
      ) &&
      !request.headers.forwarded &&
      !request.headers['x-forwarded-for'] &&
      URL.canParse(databaseUrl)
    ) {
      const database = new URL(databaseUrl);
      return (
        database.host === '127.0.0.1:55432' &&
        database.pathname === '/famidoc_payment_local'
      );
    }
    return false;
  }
}
