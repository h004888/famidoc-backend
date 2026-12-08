import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../core/database/prisma.service';
import {
  renderFamiDocEmailLayout,
  renderKeyValueRows,
} from '../../../core/mailer/templates/famidoc-email-layout';

interface MailerService {
  sendMail(options: Record<string, unknown>): Promise<unknown>;
}

export interface PaymentSuccessNoticeInput {
  paymentRequestId: string;
  amountVnd: number;
  gateway?: string;
  referenceCode?: string;
  paidAt?: string;
  activated: boolean;
}

const SUBJECT_ACTIVATED =
  'FamiDoc - Thanh toán thành công, hợp đồng chăm sóc gia đình đã được kích hoạt';
const SUBJECT_RECEIVED =
  'FamiDoc - Xác nhận đã nhận thanh toán hợp đồng chăm sóc gia đình';

/**
 * Gửi email xác nhận cho đại diện hộ gia đình ngay sau khi thanh toán thành công.
 *
 * Chạy NGOÀI transaction đối chiếu thanh toán: mọi lỗi gửi mail chỉ ghi log cảnh báo,
 * không làm ảnh hưởng kết quả ghi nhận giao dịch hoặc kích hoạt hợp đồng đã commit.
 */
@Injectable()
export class PaymentSuccessNoticeService {
  private readonly logger = new Logger(PaymentSuccessNoticeService.name);

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional()
    @Inject('MAILER_SERVICE')
    private readonly mailerService?: MailerService,
  ) {}

  async sendPaymentSuccessNotice(
    input: PaymentSuccessNoticeInput,
  ): Promise<void> {
    try {
      if (!this.mailerService?.sendMail) {
        this.logger.warn(
          `Không có dịch vụ gửi mail; bỏ qua email xác nhận thanh toán cho hóa đơn ${input.paymentRequestId}`,
        );
        return;
      }

      if (!this.prisma) {
        this.logger.warn(
          `PrismaService chưa sẵn sàng; bỏ qua email xác nhận thanh toán cho hóa đơn ${input.paymentRequestId}`,
        );
        return;
      }

      const invoice = await this.prisma.invoice.findUnique({
        where: { id: input.paymentRequestId },
        select: {
          id: true,
          invoiceCode: true,
          transferContent: true,
          paidAt: true,
          contract: {
            select: {
              id: true,
              contractNumber: true,
              contractStatus: true,
              startDate: true,
              endDate: true,
              familyUnit: {
                select: {
                  representativeUser: {
                    select: { email: true, fullName: true },
                  },
                },
              },
              doctor: { select: { user: { select: { fullName: true } } } },
              facility: { select: { facilityName: true } },
              servicePackage: { select: { packageName: true } },
            },
          },
        },
      });

      const contract = invoice?.contract;
      if (!invoice || !contract) {
        this.logger.warn(
          `Không tìm thấy hóa đơn/hợp đồng ${input.paymentRequestId}; bỏ qua gửi email xác nhận thanh toán`,
        );
        return;
      }

      const representative = contract.familyUnit?.representativeUser;
      const email = representative?.email?.trim();
      if (!email) {
        this.logger.warn(
          `Đại diện hộ gia đình của hợp đồng ${contract.id} không có email; bỏ qua gửi email xác nhận thanh toán`,
        );
        return;
      }

      const representativeName = representative.fullName?.trim() || 'Quý khách';
      const packageName =
        contract.servicePackage?.packageName ?? 'Gói chăm sóc sức khỏe gia đình';
      const amountLabel = `${new Intl.NumberFormat('vi-VN').format(input.amountVnd)} đ`;
      const termLabel = `${this.formatDate(contract.startDate)} - ${this.formatDate(contract.endDate)}`;
      const paidAtLabel = this.formatDateTime(
        input.paidAt ?? invoice.paidAt?.toISOString(),
      );
      const paymentCode = invoice.transferContent ?? invoice.invoiceCode;
      const appUrl = process.env.APP_PUBLIC_URL?.trim()?.replace(/\/+$/, '');
      const trackingUrl = appUrl
        ? input.activated
          ? `${appUrl}/family/subscription?contractId=${contract.id}`
          : `${appUrl}/booking/tracking?contractId=${contract.id}`
        : undefined;

      const subject = input.activated ? SUBJECT_ACTIVATED : SUBJECT_RECEIVED;
      const doctorName = contract.doctor?.user?.fullName;
      const facilityName = contract.facility?.facilityName;

      const rows = [
        { label: 'Mã hợp đồng', value: contract.contractNumber },
        { label: 'Gói chăm sóc', value: packageName },
        ...(doctorName ? [{ label: 'Bác sĩ phụ trách', value: doctorName }] : []),
        ...(facilityName ? [{ label: 'Cơ sở y tế', value: facilityName }] : []),
        { label: 'Thời hạn hợp đồng', value: termLabel },
        { label: 'Mã giao dịch / nội dung CK', value: paymentCode },
        ...(input.referenceCode
          ? [{ label: 'Mã tham chiếu ngân hàng', value: input.referenceCode }]
          : []),
        ...(paidAtLabel ? [{ label: 'Thời điểm thanh toán', value: paidAtLabel }] : []),
        { label: 'Số tiền đã thanh toán', value: amountLabel, highlight: true },
      ];

      const intro = input.activated
        ? `FamiDoc xác nhận đã nhận thanh toán thành công ${amountLabel} cho hợp đồng chăm sóc gia đình #${contract.contractNumber}. Hợp đồng của gia đình bạn đã chính thức được kích hoạt.`
        : `FamiDoc xác nhận đã nhận thanh toán thành công ${amountLabel} cho hợp đồng #${contract.contractNumber}. Hệ thống đang hoàn tất các bước xác nhận cuối cùng để kích hoạt hợp đồng.`;

      const secondaryNote = input.activated
        ? 'Gia đình bạn đã có thể theo dõi lịch khám định kỳ, hồ sơ sức khỏe và đặt lịch tư vấn cùng bác sĩ phụ trách ngay trên FamiDoc.'
        : 'Bạn có thể theo dõi tiến trình xử lý hợp đồng trực tiếp trên trang theo dõi đơn hàng của FamiDoc.';

      const textLines = [
        `Xin chào ${representativeName},`,
        '',
        intro,
        '',
        ...rows.map((r) => `- ${r.label}: ${r.value}`),
        '',
        secondaryNote,
        ...(trackingUrl ? ['', `Xem chi tiết tại: ${trackingUrl}`] : []),
      ];

      const html = renderFamiDocEmailLayout({
        preheader: `Thanh toán thành công ${amountLabel} cho hợp đồng #${contract.contractNumber}`,
        badgeLabel: input.activated
          ? 'Hợp đồng đã kích hoạt'
          : 'Thanh toán thành công',
        tone: 'success',
        title: input.activated
          ? 'Thanh toán thành công & Đã kích hoạt hợp đồng'
          : 'Xác nhận thanh toán thành công',
        greeting: `Xin chào ${representativeName},`,
        intro,
        bodyHtml: renderKeyValueRows(rows),
        cta: trackingUrl
          ? {
              label: input.activated
                ? 'Quản lý gói chăm sóc gia đình'
                : 'Theo dõi trạng thái hợp đồng',
              url: trackingUrl,
            }
          : undefined,
        secondaryNote,
      });

      await this.mailerService.sendMail({
        to: email,
        subject,
        text: textLines.join('\n'),
        html,
      });
    } catch (err) {
      this.logger.warn(
        `Không gửi được email xác nhận thanh toán cho hóa đơn ${input.paymentRequestId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private formatDate(date: Date): string {
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(date);
  }

  private formatDateTime(raw?: string | null): string | null {
    if (!raw) return null;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return null;
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(parsed);
  }
}
