import {
  Injectable,
  ServiceUnavailableException,
  ConflictException,
} from '@nestjs/common';
export interface PaymentDestination {
  accountNumber: string;
  gateway: string;
  ttlMinutes: number;
}
@Injectable()
export class PaymentsConfig {
  assertSimulationEnabled() {
    if (
      process.env.NODE_ENV !== 'development' ||
      process.env.PAYMENTS_MODE !== 'simulation'
    )
      throw new ServiceUnavailableException(
        'Các chức năng hỗ trợ demo chỉ khả dụng ở chế độ mô phỏng cục bộ',
      );
  }
  assertPaymentsEnabled() {
    const mode = process.env.PAYMENTS_MODE;
    if (!['simulation', 'sepay_test', 'live'].includes(mode ?? ''))
      throw new ServiceUnavailableException(
        'Cần cấu hình PAYMENTS_MODE trước khi nhận thanh toán',
      );
    if (mode === 'simulation' && process.env.NODE_ENV !== 'development')
      throw new ServiceUnavailableException(
        'Chế độ mô phỏng cục bộ bị tắt ngoài môi trường phát triển',
      );
  }
  getEnvironment(): 'TEST' | 'LIVE' {
    this.assertPaymentsEnabled();
    return process.env.PAYMENTS_MODE === 'live' ? 'LIVE' : 'TEST';
  }
  assertContractEnvironment(isDemo: boolean) {
    if ((this.getEnvironment() === 'TEST') !== isDemo)
      throw new ConflictException(
        'Hợp đồng dữ liệu thử và hợp đồng thật phải dùng hai môi trường thanh toán riêng biệt.',
      );
  }
  getDestination(): PaymentDestination {
    this.assertPaymentsEnabled();
    const accountNumber = process.env.PAYMENTS_EXPECTED_ACCOUNT?.trim();
    const gateway = process.env.PAYMENTS_EXPECTED_GATEWAY?.trim();
    const ttl = process.env.PAYMENT_REQUEST_TTL_MINUTES ?? '15';
    if (
      !accountNumber ||
      !/^\d{5,19}$/.test(accountNumber) ||
      !gateway ||
      gateway.length > 100 ||
      !/^\d+$/.test(ttl) ||
      Number(ttl) < 1 ||
      Number(ttl) > 1440
    )
      throw new ServiceUnavailableException(
        'Cần cấu hình tài khoản ngân hàng, mã ngân hàng và thời hạn thanh toán',
      );
    if (process.env.PAYMENTS_MODE !== 'simulation' && Number(ttl) !== 15)
      throw new ServiceUnavailableException(
        'Hóa đơn hợp đồng phải hết hạn sau 15 phút',
      );
    if (
      process.env.PAYMENTS_MODE === 'live' &&
      (/^0+$/.test(accountNumber) || /test/i.test(gateway))
    )
      throw new ServiceUnavailableException(
        'Vui lòng thay thông tin ngân hàng mẫu trước khi bật thanh toán thật',
      );
    return { accountNumber, gateway, ttlMinutes: Number(ttl) };
  }
  getWebhookSecret() {
    this.assertPaymentsEnabled();
    const secret = process.env.SEPAY_WEBHOOK_SECRET;
    if (!secret || secret.length < 32)
      throw new ServiceUnavailableException(
        'Cần cấu hình SEPAY_WEBHOOK_SECRET tối thiểu 32 ký tự',
      );
    return secret;
  }
  getWebhookApiKey() {
    this.assertPaymentsEnabled();
    const key = process.env.SEPAY_WEBHOOK_API_KEY;
    if (!key || key.length < 32)
      throw new ServiceUnavailableException(
        'Cần cấu hình SEPAY_WEBHOOK_API_KEY tối thiểu 32 ký tự',
      );
    return key;
  }
  getWebhookAuthMethod() {
    const method = process.env.SEPAY_WEBHOOK_AUTH ?? 'hmac';
    if (!['hmac', 'apikey'].includes(method))
      throw new ServiceUnavailableException(
        'Chỉ dùng xác thực webhook kiểu hmac hoặc apikey',
      );
    return method;
  }
}
