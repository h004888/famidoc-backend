import { PaymentSuccessNoticeService } from '../services/payment-success-notice.service';

describe('PaymentSuccessNoticeService', () => {
  let prisma: { invoice: { findUnique: jest.Mock } };
  let mailer: { sendMail: jest.Mock };
  let service: PaymentSuccessNoticeService;

  const invoiceRow = {
    id: 'inv-1111',
    invoiceCode: 'INV-2026-0001',
    transferContent: 'FD123456',
    paidAt: new Date('2026-12-08T10:00:00.000Z'),
    contract: {
      id: 'ctr-1111',
      contractNumber: 'MCTEST0001',
      contractStatus: 'ACTIVE',
      startDate: new Date(Date.UTC(2026, 0, 1)),
      endDate: new Date(Date.UTC(2026, 11, 31)),
      familyUnit: {
        representativeUser: {
          email: 'dai.dien@famidoc.test',
          fullName: 'Nguyễn Văn An',
        },
      },
      doctor: { user: { fullName: 'BS. Trần Thanh Mai' } },
      facility: { facilityName: 'Phòng khám Đa khoa HMU' },
      servicePackage: { packageName: 'Gói Toàn Diện Gia Đình' },
    },
  };

  beforeEach(() => {
    process.env.APP_PUBLIC_URL = 'https://app.famidoc.test';
    prisma = {
      invoice: { findUnique: jest.fn().mockResolvedValue(invoiceRow) },
    };
    mailer = { sendMail: jest.fn().mockResolvedValue(undefined) };
    service = new PaymentSuccessNoticeService(prisma as any, mailer);
  });

  afterEach(() => {
    delete process.env.APP_PUBLIC_URL;
  });

  it('gửi email xác nhận thanh toán & kích hoạt hợp đồng khi activated = true', async () => {
    await service.sendPaymentSuccessNotice({
      paymentRequestId: 'inv-1111',
      amountVnd: 9600000,
      gateway: 'MBBank',
      referenceCode: 'FT261208001',
      paidAt: '2026-12-08T10:00:00.000Z',
      activated: true,
    });

    expect(mailer.sendMail).toHaveBeenCalledTimes(1);
    const mail = mailer.sendMail.mock.calls[0][0];
    expect(mail.to).toBe('dai.dien@famidoc.test');
    expect(mail.subject).toContain('Thanh toán thành công');
    expect(mail.subject).toContain('kích hoạt');
    expect(mail.text).toContain('MCTEST0001');
    expect(mail.text).toContain('9.600.000 đ');
    expect(mail.text).toContain('FT261208001');
    expect(mail.html).toContain('https://app.famidoc.test/family/subscription?contractId=ctr-1111');
  });

  it('gửi email xác nhận đã nhận thanh toán với link tracking khi activated = false', async () => {
    await service.sendPaymentSuccessNotice({
      paymentRequestId: 'inv-1111',
      amountVnd: 20000,
      activated: false,
    });

    expect(mailer.sendMail).toHaveBeenCalledTimes(1);
    const mail = mailer.sendMail.mock.calls[0][0];
    expect(mail.to).toBe('dai.dien@famidoc.test');
    expect(mail.subject).toContain('Xác nhận đã nhận thanh toán');
    expect(mail.html).toContain('https://app.famidoc.test/booking/tracking?contractId=ctr-1111');
  });

  it('không ném lỗi nếu đại diện hộ thiếu email hoặc sendMail lỗi', async () => {
    prisma.invoice.findUnique.mockResolvedValueOnce({
      ...invoiceRow,
      contract: {
        ...invoiceRow.contract,
        familyUnit: { representativeUser: { email: null, fullName: 'An' } },
      },
    });
    await expect(
      service.sendPaymentSuccessNotice({
        paymentRequestId: 'inv-1111',
        amountVnd: 20000,
        activated: true,
      }),
    ).resolves.toBeUndefined();
    expect(mailer.sendMail).not.toHaveBeenCalled();

    mailer.sendMail.mockRejectedValueOnce(new Error('SMTP timeout'));
    await expect(
      service.sendPaymentSuccessNotice({
        paymentRequestId: 'inv-1111',
        amountVnd: 20000,
        activated: true,
      }),
    ).resolves.toBeUndefined();
  });
});
