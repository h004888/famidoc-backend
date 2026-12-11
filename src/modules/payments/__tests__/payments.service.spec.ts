import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CarePackagesServiceImpl } from '../../care-packages/services/impl/care-packages.service.impl';
import { QuotaPeriod } from '../../care-packages/entities/care-package.entity';
import { InMemoryCarePackagesRepository } from '../../care-packages/repositories/impl/in-memory-care-packages.repository';
import type { SePayWebhookDto } from '../dtos/sepay-webhook.dto';
import type { SePayApiTransaction } from '../sepay/sepay-api.types';
import {
  BillingContractStatus,
  PaymentRequestStatus,
  TransactionOutcome,
  TransactionReason,
  type BillingContract,
  type PaymentRequest,
} from '../entities/payment.entity';
import { PaymentsClock } from '../payments.clock';
import { PaymentsConfig } from '../payments.config';
import { PaymentsServiceImpl as RealPaymentsServiceImpl } from '../services/impl/payments.service.impl';
import { PaymentTestService as PaymentsServiceImpl } from './payment-test-fixture';
import { InMemoryPaymentsRepository } from '../repositories/impl/in-memory-payments.repository';
import type { PrismaService } from '../../../core/database/prisma.service';

const variables = [
  'NODE_ENV',
  'PAYMENTS_MODE',
  'PAYMENTS_EXPECTED_ACCOUNT',
  'PAYMENTS_EXPECTED_GATEWAY',
  'PAYMENT_REQUEST_TTL_MINUTES',
];
const readyRequirements = () => ({
  familySigned: true,
  adminSigned: true,
  facilitySigned: true,
  doctorSigned: true,
  facilityId: randomUUID(),
  doctorId: randomUUID(),
  doctorVerified: true,
  panelCapacityAvailable: true,
});

// Ngày giao dịch trong payload dùng giờ Việt Nam đúng đến giây như SePay gửi.
const bankDate = (date: Date): string =>
  new Date(date.getTime() + 7 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');

describe('PaymentsServiceImpl (simulation)', () => {
  let service: PaymentsServiceImpl;
  let packages: CarePackagesServiceImpl;
  let repository: InMemoryPaymentsRepository;
  let now: Date;
  let packageId: string;
  let saved: Record<string, string | undefined>;

  beforeEach(async () => {
    saved = Object.fromEntries(variables.map((key) => [key, process.env[key]]));
    process.env.NODE_ENV = 'development';
    process.env.PAYMENTS_MODE = 'simulation';
    process.env.PAYMENTS_EXPECTED_ACCOUNT = '0000000000';
    process.env.PAYMENTS_EXPECTED_GATEWAY = 'TEST_BANK';
    process.env.PAYMENT_REQUEST_TTL_MINUTES = '15';
    now = new Date('2026-10-27T01:00:00.000Z');
    const clock = new PaymentsClock();
    clock.now = () => new Date(now);
    repository = new InMemoryPaymentsRepository();
    packages = new CarePackagesServiceImpl(
      new InMemoryCarePackagesRepository(),
    );
    service = new PaymentsServiceImpl(
      repository,
      packages,
      new PaymentsConfig(),
      clock,
    );
    // Giá giả: 500.000/1 tháng/2 người, thêm người 250.000/tháng, tối đa 4 người.
    const item = await packages.create({
      code: 'DEMO',
      name: 'Demo package',
      description: 'Example care package description.',
      durationMonths: 1,
      priceVnd: 950_000,
      includedMembers: 2,
      maxMembers: 4,
      additionalMemberMonthlyPriceVnd: 100_000,
      quotaPeriod: QuotaPeriod.PER_TERM,
      quotas: { videoConsultations: 1, homeVisits: 1 },
    } as any);
    packageId = item.id;
  });

  afterEach(() => {
    for (const key of variables) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  async function readyContract(
    familyId = randomUUID(),
  ): Promise<BillingContract> {
    const contract = await service.createDemoContract({
      familyId,
      packageId,
      memberCount: 3,
    });
    await service.updateDemoRequirements(contract.id, readyRequirements());
    return service.getContract(contract.id);
  }

  async function pendingPayment(
    familyId = randomUUID(),
  ): Promise<PaymentRequest> {
    return service.createVietQRPayment((await readyContract(familyId)).id);
  }

  function payload(
    payment: PaymentRequest,
    overrides: Partial<SePayWebhookDto> = {},
  ): SePayWebhookDto {
    return {
      id: 1,
      gateway: 'TEST_BANK',
      accountNumber: '0000000000',
      transactionDate: bankDate(now),
      code: payment.paymentCode,
      content: payment.transferContent ?? payment.paymentCode,
      transferType: 'in',
      transferAmount: payment.amountVnd,
      referenceCode: 'TEST_REF_1',
      ...overrides,
    };
  }

  function apiTransaction(
    payment: PaymentRequest,
    overrides: Partial<SePayApiTransaction> = {},
  ): SePayApiTransaction {
    return {
      id: randomUUID(),
      transaction_date: now.toISOString(),
      account_number: payment.expectedAccountNumber,
      amount_in: payment.amountVnd,
      amount_out: 0,
      accumulated: payment.amountVnd,
      transaction_content: payment.transferContent ?? payment.paymentCode,
      reference_number: 'TEST_REF_1',
      code: payment.paymentCode,
      bank_brand_name: payment.expectedGateway,
      bank_account_id: randomUUID(),
      va_id: null,
      webhook_success: 1,
      transfer_type: 'in',
      ...overrides,
    };
  }

  it('fails closed when simulation is not explicitly enabled', async () => {
    delete process.env.PAYMENTS_MODE;
    await expect(
      service.createDemoContract({
        familyId: randomUUID(),
        packageId,
        memberCount: 2,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('creates an unpaid contract with all requirements false and a server-calculated snapshot', async () => {
    const contract = await service.createDemoContract({
      familyId: randomUUID(),
      packageId,
      memberCount: 3,
    });
    expect(contract.simulation).toBe(true);
    expect(contract.packageSnapshot.pricing.totalPriceVnd).toBe(1_050_000);
    const result = await service.tryActivate(contract.id);
    expect(result.activated).toBe(false);
    expect(result.blockingReasons).toContain('VERIFIED_PAYMENT_REQUIRED');
    expect(result.blockingReasons).toContain('ADMIN_SIGNATURE_REQUIRED');
    await expect(
      service.createVietQRPayment(contract.id),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('requires a valid configured test destination', async () => {
    const contract = await readyContract();
    process.env.PAYMENTS_EXPECTED_ACCOUNT = '';
    await expect(
      service.createVietQRPayment(contract.id),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('creates only one live request per contract, even for concurrent calls', async () => {
    const contract = await readyContract();
    const [a, b] = await Promise.all([
      service.createVietQRPayment(contract.id),
      service.createVietQRPayment(contract.id),
    ]);
    expect(a.id).toBe(b.id);
    expect(a.amountVnd).toBe(1_050_000);
    expect(a.paymentCode).toMatch(
      /^FD(?=[2-9A-HJ-NP-Z]*[2-9])[2-9A-HJ-NP-Z]{8}$/,
    );
    expect(a.transferContent).toBe(
      `${a.paymentCode} TT FAMIDOC NGUYEN HOAI NAM`,
    );
    expect(Date.parse(a.expiresAt) - Date.parse(a.createdAt)).toBe(15 * 60_000);
  });

  it('keeps agreed snapshot prices after the catalog publishes a newer version', async () => {
    const contract = await readyContract();
    const second = await packages.createVersion(packageId);
    await packages.update(second.id, { priceVnd: 1_000_000 });
    await packages.publish(second.id);
    const payment = await service.createVietQRPayment(contract.id);
    expect(payment.amountVnd).toBe(1_050_000);
    expect(
      (await service.getContract(contract.id)).packageSnapshot.package.version,
    ).toBe(1);
  });

  it('keeps the Admin adjustment when a payer requests a new code after expiry', async () => {
    const old = await pendingPayment();
    const payer = {
      id: randomUUID(),
      role: 'FAMILY_REP' as const,
      familyUnitId: old.familyId,
    };
    const admin = {
      id: randomUUID(),
      role: 'ADMIN' as const,
      familyUnitId: null,
    };
    const input = {
      contractId: old.contractId,
      amountVnd: 1_055_000,
      transferDescription: 'THU PHI MOI',
      reason: 'Điều chỉnh tiền thu.',
    };
    expect(() => service.createAdminPaymentRequest(input, payer)).toThrow(
      'Chỉ Admin',
    );
    const adjusted = await service.createAdminPaymentRequest(input, admin);
    expect(adjusted.id).not.toBe(old.id);
    expect((await service.getPaymentStatus(old.id)).status).toBe(
      PaymentRequestStatus.CANCELLED,
    );
    expect((await service.createAdminPaymentRequest(input, admin)).id).toBe(
      adjusted.id,
    );
    expect(
      (await service.createVietQRPayment(old.contractId, undefined, payer)).id,
    ).toBe(adjusted.id);
    now = new Date(now.getTime() + 16 * 60_000);
    const next = await service.createVietQRPayment(
      old.contractId,
      undefined,
      payer,
    );
    expect(next.amountVnd).toBe(1_055_000);
    expect(next.paymentCode).not.toBe(adjusted.paymentCode);
    expect(next.transferContent).toBe(`${next.paymentCode} THU PHI MOI`);
  });

  it('expires a request and allocates a different code for its next attempt', async () => {
    const old = await pendingPayment();
    now = new Date(now.getTime() + 16 * 60_000);
    expect((await service.getPaymentStatus(old.id)).status).toBe(
      PaymentRequestStatus.EXPIRED,
    );
    const next = await service.createVietQRPayment(old.contractId);
    expect(next.attempt).toBe(2);
    expect(next.paymentCode).not.toBe(old.paymentCode);
    expect((await service.getPaymentStatus(old.id)).status).toBe(
      PaymentRequestStatus.EXPIRED,
    );
  });

  it('records valid funds and activates with the contracted benefits', async () => {
    const payment = await pendingPayment();
    const result = await service.handleVietQRWebhook(payload(payment));
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    expect(result.activation?.activated).toBe(true);
    const contract = await service.getContract(payment.contractId);
    expect(contract.status).toBe(BillingContractStatus.ACTIVE);
    expect(contract.activeFrom).toBe(now.toISOString());
    expect(contract.activeUntil).toBe('2026-11-27T01:00:00.000Z');
    expect(contract.packageSnapshot.benefits.quotas.videoConsultations).toBe(1);
    expect(
      (await service.getPaymentStatus(payment.id)).acceptedTransactionId,
    ).toBe(result.transaction.id);
  });

  it('does not double-credit concurrent retries or extend dates on replay', async () => {
    const payment = await pendingPayment();
    const dto = payload(payment);
    const results = await Promise.all([
      service.handleVietQRWebhook(dto),
      service.handleVietQRWebhook(dto),
    ]);
    expect(results.filter((result) => result.duplicate)).toHaveLength(1);
    const original = await service.getContract(payment.contractId);
    now = new Date(now.getTime() + 60_000);
    expect((await service.handleVietQRWebhook(dto)).duplicate).toBe(true);
    expect(await service.getContract(payment.contractId)).toEqual(original);
    expect((await service.listTransactions({ page: 1, limit: 20 })).total).toBe(
      1,
    );
  });

  it('rejects reuse of a provider ID with altered payment data', async () => {
    const payment = await pendingPayment();
    await service.handleVietQRWebhook(payload(payment));
    await expect(
      service.handleVietQRWebhook(payload(payment, { transferAmount: 1 })),
    ).rejects.toBeInstanceOf(ConflictException);
    expect((await service.listTransactions({ page: 1, limit: 20 })).total).toBe(
      1,
    );
  });

  it.each([
    [{ transferAmount: 1_049_999 }, TransactionReason.AMOUNT_MISMATCH],
    [{ transferAmount: 1_050_001 }, TransactionReason.AMOUNT_MISMATCH],
    [{ accountNumber: '1111111111' }, TransactionReason.WRONG_ACCOUNT],
    [{ gateway: 'OTHER_BANK' }, TransactionReason.WRONG_ACCOUNT],
    [{ code: null, content: '' }, TransactionReason.MISSING_CODE],
    [
      { code: 'FD' + 'A'.repeat(32), content: '' },
      TransactionReason.UNKNOWN_CODE,
    ],
  ] as const)(
    'keeps a mismatched transfer for review: %j',
    async (changes, reason) => {
      const payment = await pendingPayment();
      const result = await service.handleVietQRWebhook(
        payload(payment, changes),
      );
      expect(result.transaction.reason).toBe(reason);
      expect(result.transaction.outcome).toBe(
        TransactionOutcome.REVIEW_REQUIRED,
      );
      expect((await service.getPaymentStatus(payment.id)).status).toBe(
        PaymentRequestStatus.PENDING,
      );
      expect((await service.getContract(payment.contractId)).status).toBe(
        BillingContractStatus.PENDING,
      );
    },
  );

  it('ignores outgoing money and does not use the account balance as payment evidence', async () => {
    const payment = await pendingPayment();
    const result = await service.handleVietQRWebhook(
      payload(payment, { transferType: 'out', accumulated: 1_000_000 }),
    );
    expect(result.transaction.outcome).toBe(TransactionOutcome.IGNORED);
    expect(result.transaction.reason).toBe(TransactionReason.OUTGOING_TRANSFER);
  });

  it('matches a complete token from content when code is null', async () => {
    const payment = await pendingPayment();
    const result = await service.handleVietQRWebhook(
      payload(payment, {
        code: null,
        content: `Thanh toan ${payment.paymentCode.toLowerCase()} dich vu`,
      }),
    );
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
  });

  it('does not match a code embedded inside another alphanumeric token', async () => {
    const payment = await pendingPayment();
    const result = await service.handleVietQRWebhook(
      payload(payment, { code: null, content: `X${payment.paymentCode}Y` }),
    );
    expect(result.transaction.reason).toBe(TransactionReason.MISSING_CODE);
  });

  it('refuses ambiguous references rather than picking a request', async () => {
    const payment = await pendingPayment();
    const result = await service.handleVietQRWebhook(
      payload(payment, {
        content: `${payment.paymentCode} FD${'A'.repeat(32)}`,
      }),
    );
    expect(result.transaction.reason).toBe(TransactionReason.AMBIGUOUS_CODE);
  });

  it('does not use the same bank reference for another provider transaction', async () => {
    const first = await pendingPayment();
    const second = await pendingPayment();
    await service.handleVietQRWebhook(payload(first));
    const result = await service.handleVietQRWebhook(
      payload(second, { id: 2 }),
    );
    expect(result.transaction.reason).toBe(
      TransactionReason.DUPLICATE_BANK_REFERENCE,
    );
    expect((await service.getPaymentStatus(second.id)).status).toBe(
      PaymentRequestStatus.PENDING,
    );
  });

  it('keeps a second distinct transfer to an already-paid code for review', async () => {
    const payment = await pendingPayment();
    await service.handleVietQRWebhook(payload(payment));
    const result = await service.handleVietQRWebhook(
      payload(payment, { id: 2, referenceCode: 'SECOND_TRANSFER' }),
    );
    expect(result.transaction.reason).toBe(TransactionReason.ALREADY_PAID);
    expect((await service.listTransactions({ page: 1, limit: 20 })).total).toBe(
      2,
    );
  });

  it('activates on before-tolerance transfer when amount and code match (time check skipped)', async () => {
    const payment = await pendingPayment();
    const result = await service.handleVietQRWebhook(
      payload(payment, {
        transactionDate: bankDate(new Date(now.getTime() - 360_000)),
      }),
    );
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    expect(result.activation?.activated).toBe(true);
  });

  it('matches MBBank transfers whose seconds are truncated to :00 in the same minute and clamps invoice paidAt', async () => {
    now = new Date('2026-11-19T03:36:22.699Z');
    const payment = await pendingPayment();
    now = new Date('2026-11-19T03:36:54.131Z');
    const result = await service.handleVietQRWebhook(
      payload(payment, {
        transactionDate: '2026-11-19 10:36:00',
      }),
    );
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    expect(result.transaction.reason).toBeNull();
    expect(result.transaction.transactionAt).toBe('2026-11-19T03:36:00.000Z');
    const status = await service.getPaymentStatus(payment.id);
    expect(status.status).toBe(PaymentRequestStatus.PAID);
    expect(status.paidAt).toBe(payment.createdAt);
  });

  it('matches transfers across a minute boundary within the 5-minute clock-skew tolerance', async () => {
    now = new Date('2026-11-19T03:36:02.000Z');
    const payment = await pendingPayment();
    now = new Date('2026-11-19T03:36:05.000Z');
    const result = await service.handleVietQRWebhook(
      payload(payment, {
        transactionDate: '2026-11-19 10:35:00',
      }),
    );
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    expect(result.activation?.activated).toBe(true);
  });

  it('flags a transaction timestamp too far in the future', async () => {
    const payment = await pendingPayment();
    const result = await service.handleVietQRWebhook(
      payload(payment, {
        transactionDate: bankDate(new Date(now.getTime() + 360_000)),
      }),
    );
    expect(result.transaction.reason).toBe(
      TransactionReason.FUTURE_TRANSACTION,
    );
  });

  it('accepts delayed delivery if the bank received payment within the deadline', async () => {
    const payment = await pendingPayment();
    const dto = payload(payment);
    now = new Date(now.getTime() + 16 * 60_000);
    expect((await service.getPaymentStatus(payment.id)).status).toBe(
      PaymentRequestStatus.EXPIRED,
    );
    const result = await service.handleVietQRWebhook(dto);
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    expect(result.activation?.activated).toBe(true);
  });

  it('activates on superseaded old code when amount and code match (time check skipped)', async () => {
    const old = await pendingPayment();
    const dto = payload(old);
    now = new Date(now.getTime() + 16 * 60_000);
    await service.createVietQRPayment(old.contractId);
    const result = await service.handleVietQRWebhook(dto);
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    expect(result.activation?.activated).toBe(true);
  });

  it('activates on late payment when amount and code match (time check skipped)', async () => {
    const payment = await pendingPayment();
    now = new Date(payment.expiresAt);
    const result = await service.handleVietQRWebhook(payload(payment));
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    expect(result.activation?.activated).toBe(true);
  });

  it('does not activate a cancelled request and never implements automatic refunds', async () => {
    const payment = await pendingPayment();
    await service.cancelRequest(payment.id);
    const result = await service.handleVietQRWebhook(payload(payment));
    expect(result.transaction.reason).toBe(TransactionReason.CANCELLED_REQUEST);
    expect((await service.getPaymentStatus(payment.id)).status).toBe(
      PaymentRequestStatus.CANCELLED,
    );
    expect(result.activation).toBeNull();
  });

  it('records money while waiting for changed requirements, then activates after they are restored', async () => {
    const payment = await pendingPayment();
    await service.updateDemoRequirements(payment.contractId, {
      doctorVerified: false,
    });
    const result = await service.handleVietQRWebhook(payload(payment));
    expect((await service.getPaymentStatus(payment.id)).status).toBe(
      PaymentRequestStatus.PAID,
    );
    expect(result.activation?.blockingReasons).toContain(
      'DOCTOR_VERIFICATION_REQUIRED',
    );
    expect((await service.getContract(payment.contractId)).status).toBe(
      BillingContractStatus.PENDING,
    );
    const restored = await service.updateDemoRequirements(payment.contractId, {
      doctorVerified: true,
    });
    expect(restored.activation.activated).toBe(true);
  });

  it('allows 4 or more concurrent active contracts per family without cap rejection', async () => {
    const familyId = randomUUID();
    const first = await pendingPayment(familyId);
    const second = await pendingPayment(familyId);
    const third = await pendingPayment(familyId);
    const fourth = await pendingPayment(familyId);
    const results = await Promise.all([
      service.handleVietQRWebhook(payload(first)),
      service.handleVietQRWebhook(
        payload(second, { id: 2, referenceCode: 'REF_2' }),
      ),
      service.handleVietQRWebhook(
        payload(third, { id: 3, referenceCode: 'REF_3' }),
      ),
      service.handleVietQRWebhook(
        payload(fourth, { id: 4, referenceCode: 'REF_4' }),
      ),
    ]);
    expect(
      results.filter((result) => result.activation?.activated),
    ).toHaveLength(4);
    expect((await service.getPaymentStatus(first.id)).status).toBe(
      PaymentRequestStatus.PAID,
    );
    expect((await service.getPaymentStatus(second.id)).status).toBe(
      PaymentRequestStatus.PAID,
    );
    expect((await service.getPaymentStatus(third.id)).status).toBe(
      PaymentRequestStatus.PAID,
    );
    expect((await service.getPaymentStatus(fourth.id)).status).toBe(
      PaymentRequestStatus.PAID,
    );
    const fifth = await readyContract(familyId);
    const fifthPayment = await service.createVietQRPayment(fifth.id);
    expect(fifthPayment.paymentCode).toBeTruthy();
  });

  it('cannot force activation, cancel paid requests or edit an active contract', async () => {
    const payment = await pendingPayment();
    expect(
      (await service.tryActivate(payment.contractId)).blockingReasons,
    ).toContain('VERIFIED_PAYMENT_REQUIRED');
    await service.handleVietQRWebhook(payload(payment));
    await expect(service.cancelRequest(payment.id)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(
      service.cancelDemoContract(payment.contractId),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.updateDemoRequirements(payment.contractId, {
        doctorSigned: false,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('cancels an unpaid demo contract and all its outstanding requests', async () => {
    const payment = await pendingPayment();
    const cancelled = await service.cancelDemoContract(payment.contractId);
    expect(await service.cancelDemoContract(payment.contractId)).toEqual(
      cancelled,
    );
    expect((await service.getPaymentStatus(payment.id)).status).toBe(
      PaymentRequestStatus.CANCELLED,
    );
    expect(
      (await service.tryActivate(payment.contractId)).blockingReasons,
    ).toContain('CONTRACT_CANCELLED');
  });

  it('filters the transaction log and returns an empty later page', async () => {
    const payment = await pendingPayment();
    await service.handleVietQRWebhook(payload(payment, { transferAmount: 1 }));
    expect(
      (
        await service.listTransactions({
          page: 1,
          limit: 1,
          outcome: TransactionOutcome.REVIEW_REQUIRED,
        })
      ).total,
    ).toBe(1);
    expect(
      (await service.listTransactions({ page: 2, limit: 1 })).items,
    ).toEqual([]);
  });

  it('reports missing records without fabricating a contract or request', async () => {
    await expect(service.getPaymentStatus(randomUUID())).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.getContract(randomUUID())).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rolls back tentative writes if a transaction fails and releases the queue', async () => {
    const contract = await readyContract();
    await expect(
      repository.transaction(async (session) => {
        const item = (await session.findContract(contract.id))!;
        item.status = BillingContractStatus.CANCELLED;
        await session.saveContract(item);
        throw new Error('Simulated write failure');
      }),
    ).rejects.toThrow('Simulated write failure');
    expect((await service.getContract(contract.id)).status).toBe(
      BillingContractStatus.PENDING,
    );
    expect((await service.createVietQRPayment(contract.id)).status).toBe(
      PaymentRequestStatus.PENDING,
    );
  });

  it('does not expose mutable internal references', async () => {
    const contract = await readyContract();
    contract.packageSnapshot.pricing.totalPriceVnd = 1;
    expect(
      (await service.getContract(contract.id)).packageSnapshot.pricing
        .totalPriceVnd,
    ).toBe(1_050_000);
  });

  it('rejects an impossible calendar date without recording any transaction', async () => {
    const payment = await pendingPayment();
    await expect(
      service.handleVietQRWebhook(
        payload(payment, { transactionDate: '2026-02-30 08:00:00' }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect((await service.listTransactions({ page: 1, limit: 20 })).total).toBe(
      0,
    );
  });
  it('uses the full payment code in bank content when the provider extracts a shorter code', async () => {
    const payment = await pendingPayment();
    const result = await service.handleVietQRWebhook(
      payload(payment, { code: payment.paymentCode.slice(0, 10) }),
    );
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
  });

  it('fills the QR account, bank, invoice amount and unique transfer content on the server', async () => {
    const payment = await pendingPayment();
    expect(payment.qrUrl).toBeNull();
    process.env.PAYMENTS_MODE = 'sepay_test';
    const result = await service.getPaymentStatus(payment.id);
    const url = new URL(result.qrUrl!);
    expect(url.origin + url.pathname).toBe('https://vietqr.app/img');
    expect(url.searchParams.get('acc')).toBe(payment.expectedAccountNumber);
    expect(url.searchParams.get('bank')).toBe(payment.expectedGateway);
    expect(url.searchParams.get('amount')).toBe('1050000');
    expect(url.searchParams.get('des')).toBe(
      `${payment.paymentCode} TT FAMIDOC NGUYEN HOAI NAM`,
    );
    expect(url.searchParams.get('template')).toBe('qronly');
    expect(result.status).toBe(PaymentRequestStatus.PENDING);
  });

  it('surfaces activation state on a paid request: activated when the contract is active', async () => {
    const payment = await pendingPayment();
    await service.handleVietQRWebhook(payload(payment));
    const status = await service.getPaymentStatus(payment.id);
    expect(status.status).toBe(PaymentRequestStatus.PAID);
    expect(status.activation).toEqual({
      activated: true,
      blockingReasons: [],
    });
  });

  it('surfaces blocking reasons when a paid request is not yet activated', async () => {
    // Mã cấp khi hợp đồng đã sẵn sàng, sau đó điều kiện thay đổi trước khi tiền vào.
    const contract = await readyContract();
    const payment = await service.createVietQRPayment(contract.id);
    await service.updateDemoRequirements(contract.id, {
      doctorVerified: false,
    });
    const result = await service.handleVietQRWebhook(payload(payment));
    expect(result.activation?.activated).toBe(false);
    const status = await service.getPaymentStatus(payment.id);
    expect(status.status).toBe(PaymentRequestStatus.PAID);
    expect(status.activation?.activated).toBe(false);
    expect(status.activation?.blockingReasons).toContain(
      'DOCTOR_VERIFICATION_REQUIRED',
    );
  });

  it('surfaces the latest reviewed transaction on a pending request', async () => {
    const payment = await pendingPayment();
    await service.handleVietQRWebhook(
      payload(payment, { transferAmount: payment.amountVnd + 1 }),
    );
    const status = await service.getPaymentStatus(payment.id);
    expect(status.status).toBe(PaymentRequestStatus.PENDING);
    expect(status.latestTransaction?.outcome).toBe(
      TransactionOutcome.REVIEW_REQUIRED,
    );
    expect(status.latestTransaction?.reason).toBe(
      TransactionReason.AMOUNT_MISMATCH,
    );
    expect(status.latestTransaction?.amountVnd).toBe(payment.amountVnd + 1);
  });

  it('activates on late payment when amount and code match (time check skipped)', async () => {
    const payment = await pendingPayment();
    now = new Date(Date.parse(payment.expiresAt) + 60_000);
    const result = await service.handleVietQRWebhook(
      payload(payment, {
        transactionDate: '2026-10-27 08:20:00',
      }),
    );
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    expect(result.activation?.activated).toBe(true);
    expect((await service.getPaymentStatus(payment.id)).status).toBe(
      PaymentRequestStatus.PAID,
    );
  });

  it('activates on before-request payment when amount and code match (time check skipped)', async () => {
    const payment = await pendingPayment();
    // Giao dịch xảy ra 10 phút TRƯỚC khi mã được tạo
    const pastDate = new Date(Date.parse(payment.createdAt) - 600_000);
    const transactionDate = pastDate
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);
    const result = await service.handleVietQRWebhook(
      payload(payment, {
        transactionDate,
      }),
    );
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    expect(result.activation?.activated).toBe(true);
    expect((await service.getPaymentStatus(payment.id)).status).toBe(
      PaymentRequestStatus.PAID,
    );
  });

  it('activates on superseaded request when amount and code match (time check skipped)', async () => {
    // Tạo 2 payment requests: mã cũ (attempt 1) và mã mới (attempt 2)
    const contract = await readyContract();
    const addendumId = contract.addendumId;

    // Mã cũ (attempt 1)
    const oldPayment = await service.createVietQRPayment(
      contract.id,
      addendumId,
    );
    // Tạo mã mới (attempt 2) — sẽ thay thế mã cũ
    await service.createVietQRPayment(contract.id, addendumId);

    // Giao dịch vào mã CŨ (oldPayment.paymentCode) nhưng đúng số tiền
    const result = await service.handleVietQRWebhook(
      payload(oldPayment, {
        // Sử dụng paymentCode của mã cũ
      }),
    );
    // Mã cũ vẫn được MATCHED vì đã bỏ qua SUPERSEDED_REQUEST
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    expect(result.activation?.activated).toBe(true);
  });

  it('continues matching an existing 32-character code when SePay extracts only its first 24 characters', async () => {
    const payment = await pendingPayment();
    payment.paymentCode = 'FD' + '1234567890ABCDEF'.repeat(2);
    payment.transferContent = `NGUYEN HOAI NAM - ${payment.paymentCode}`;
    await repository.transaction((session) => session.saveRequest(payment));
    const result = await service.handleVietQRWebhook(
      payload(payment, {
        code: payment.paymentCode.slice(0, 26),
      }),
    );
    expect(result.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    expect(result.activation?.activated).toBe(true);
  });

  it('does not accept a truncated code from an edited transfer description', async () => {
    const payment = await pendingPayment();
    const result = await service.handleVietQRWebhook(
      payload(payment, {
        content: payment.paymentCode + 'Z',
      }),
    );
    expect(result.transaction.reason).toBe(TransactionReason.MISSING_CODE);
    expect((await service.getPaymentStatus(payment.id)).status).toBe(
      PaymentRequestStatus.PENDING,
    );
  });
  it('keeps the original transfer name when the account name changes after issuing the QR', async () => {
    const payment = await pendingPayment();
    await repository.transaction(async (session) => {
      const contract = (await session.findContract(payment.contractId))!;
      contract.payerDisplayName = 'Tên mới sau khi tạo hóa đơn';
      await session.saveContract(contract);
    });
    const result = await service.getPaymentStatus(payment.id);
    expect(result.transferContent).toBe(
      `${payment.paymentCode} TT FAMIDOC NGUYEN HOAI NAM`,
    );
  });

  it('links the API v2 UUID to a transaction already received by webhook', async () => {
    const payment = await pendingPayment();
    await service.handleVietQRWebhook(payload(payment));
    const remote = apiTransaction(payment);
    const result = await service.handleSePayApiTransaction(
      remote,
      randomUUID(),
    );
    expect(result).toMatchObject({ duplicate: true, linked: true });
    expect(result.transaction.sepayApiTransactionId).toBe(remote.id);
    expect(result.transaction.reconciledAt).not.toBeNull();
    expect((await service.listTransactions({ page: 1, limit: 20 })).total).toBe(
      1,
    );
  });

  it('backfills a missed webhook from API v2 and deduplicates a late webhook', async () => {
    const payment = await pendingPayment();
    const remote = apiTransaction(payment);
    const backfilled = await service.handleSePayApiTransaction(
      remote,
      randomUUID(),
    );
    expect(backfilled).toMatchObject({ duplicate: false, linked: false });
    expect(backfilled.transaction.outcome).toBe(TransactionOutcome.MATCHED);
    const lateWebhook = await service.handleVietQRWebhook(payload(payment));
    expect(lateWebhook.duplicate).toBe(true);
    expect((await service.listTransactions({ page: 1, limit: 20 })).total).toBe(
      1,
    );
  });

  describe('recheckActivation', () => {
    it('allows the owner FAMILY_REP to recheck a PAID request and activates once requirements are met', async () => {
      const payment = await pendingPayment();
      await service.updateDemoRequirements(payment.contractId, {
        doctorVerified: false,
      });
      await service.handleVietQRWebhook(payload(payment));
      const owner = {
        id: randomUUID(),
        role: 'FAMILY_REP' as const,
        familyUnitId: payment.familyId,
      };
      const blocked = await service.recheckActivation(payment.id, owner);
      expect(blocked.activated).toBe(false);
      expect(blocked.blockingReasons).toContain('DOCTOR_VERIFICATION_REQUIRED');

      await repository.transaction(async (session) => {
        const contract = (await session.findContract(payment.contractId))!;
        contract.requirements.doctorVerified = true;
        await session.saveContract(contract);
      });
      const activated = await service.recheckActivation(payment.id, owner);
      expect(activated.activated).toBe(true);
      expect(activated.blockingReasons).toEqual([]);
      expect((await service.getContract(payment.contractId)).status).toBe(
        BillingContractStatus.ACTIVE,
      );
    });

    it('rejects FAMILY_REP from another family (403) or on an unpaid request (400) with Vietnamese error codes', async () => {
      const payment = await pendingPayment();
      const owner = {
        id: randomUUID(),
        role: 'FAMILY_REP' as const,
        familyUnitId: payment.familyId,
      };
      await expect(
        service.recheckActivation(payment.id, owner),
      ).rejects.toMatchObject({
        errorCode: 'PAYMENT_NOT_RECORDED',
        status: 400,
      });

      await service.handleVietQRWebhook(payload(payment));
      const otherFamily = {
        id: randomUUID(),
        role: 'FAMILY_REP' as const,
        familyUnitId: randomUUID(),
      };
      await expect(
        service.recheckActivation(payment.id, otherFamily),
      ).rejects.toMatchObject({
        errorCode: 'PAYMENT_RECHECK_FORBIDDEN',
        status: 403,
      });
    });

    it('keeps ADMIN able to recheck activation for any family or status', async () => {
      const payment = await pendingPayment();
      const admin = {
        id: randomUUID(),
        role: 'ADMIN' as const,
        familyUnitId: null,
      };
      const pendingResult = await service.recheckActivation(payment.id, admin);
      expect(pendingResult.activated).toBe(false);
      expect(pendingResult.blockingReasons).toContain(
        'VERIFIED_PAYMENT_REQUIRED',
      );
    });
  });

  describe('listMyPaymentRequests', () => {
    const familyActor = {
      id: 'user-rep-1',
      role: 'FAMILY_REP' as const,
      familyUnitId: 'fam-1',
    };

    const makeInvoiceRow = (overrides: Record<string, unknown> = {}) => ({
      id: 'inv-1',
      invoiceCode: 'INV-20261101-001',
      transferContent: 'FAMIDOC INV001',
      contractId: 'ctr-1',
      addendumId: null,
      grossAmount: '2850000.00',
      vatAmount: '0.00',
      totalPayable: '2850000.00',
      paymentGateway: 'VIETQR',
      paymentStatus: 'PAID',
      expectedAccountNumber: '0123456789',
      expectedGateway: 'MBBank',
      createdAt: new Date('2026-11-01T02:00:00.000Z'),
      expiredAt: new Date('2026-11-01T02:15:00.000Z'),
      paidAt: new Date('2026-11-01T02:05:00.000Z'),
      contract: {
        id: 'ctr-1',
        contractNumber: 'HD-2026-0042',
        contractStatus: 'ACTIVE',
        startDate: new Date('2026-11-01T00:00:00.000Z'),
        endDate: new Date('2027-01-31T00:00:00.000Z'),
        memberCount: 4,
        facility: { facilityName: 'BV Đại học Y Dược' },
        servicePackage: { packageName: 'Gói Đồng Hành Gia Đình (3 Tháng)' },
      },
      addendum: null,
      paymentTransactions: [
        {
          id: 'tx-1',
          gatewayTransactionId: 'SEPAY-TX-1',
          amountReceived: '2850000.00',
          paymentTime: new Date('2026-11-01T02:05:00.000Z'),
          outcome: 'MATCHED',
          reason: null,
          referenceCode: 'FT2630591827',
          gateway: 'MBBank',
        },
      ],
      supportCases: [],
      ...overrides,
    });

    it('throws ForbiddenException when actor is not FAMILY_REP', async () => {
      const realService = new RealPaymentsServiceImpl(
        repository,
        new PaymentsConfig(),
        new PaymentsClock(),
        { invoice: { findMany: jest.fn() } } as unknown as PrismaService,
      );

      await expect(
        realService.listMyPaymentRequests({
          id: 'admin-1',
          role: 'ADMIN',
          familyUnitId: null,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('returns extended receipt breakdown fields for base contract and addendum invoices', async () => {
      const findMany = jest
        .fn()
        .mockResolvedValueOnce([
          makeInvoiceRow(),
          makeInvoiceRow({
            id: 'inv-add-1',
            invoiceCode: 'INV-20261110-104',
            addendumId: 'add-1',
            grossAmount: '500000.00',
            vatAmount: '50000.00',
            totalPayable: '550000.00',
            createdAt: new Date('2026-11-10T07:00:00.000Z'),
            paidAt: new Date('2026-11-10T07:02:00.000Z'),
            addendum: {
              addendumNumber: 'PL-01',
              addendumType: 'ADD_MEMBER',
            },
          }),
        ])
        .mockResolvedValueOnce([]);

      const realService = new RealPaymentsServiceImpl(
        repository,
        new PaymentsConfig(),
        new PaymentsClock(),
        { invoice: { findMany } } as unknown as PrismaService,
      );

      const items = await realService.listMyPaymentRequests(familyActor);
      expect(items).toHaveLength(2);
      expect(items[0]).toMatchObject({
        id: 'inv-add-1',
        addendumId: 'add-1',
        addendumNumber: 'PL-01',
        addendumType: 'ADD_MEMBER',
        grossAmountVnd: 500000,
        vatAmountVnd: 50000,
        amountVnd: 550000,
      });
      expect(items[1]).toMatchObject({
        id: 'inv-1',
        paymentCode: 'INV-20261101-001',
        grossAmountVnd: 2850000,
        vatAmountVnd: 0,
        amountVnd: 2850000,
        paymentGateway: 'VIETQR',
        addendumId: null,
        addendumNumber: null,
        addendumType: null,
        memberCount: 4,
        contractStartDate: '2026-11-01T00:00:00.000Z',
        contractEndDate: '2027-01-31T00:00:00.000Z',
      });
    });

    it('queries PAID/PENDING separately from EXPIRED/CANCELLED so >30 expired QRs never hide paid receipts', async () => {
      const paidOld = makeInvoiceRow({
        id: 'inv-paid-old',
        createdAt: new Date('2026-10-01T02:00:00.000Z'),
      });
      const expiredRecent = Array.from({ length: 30 }, (_, idx) =>
        makeInvoiceRow({
          id: `inv-exp-${idx}`,
          paymentStatus: 'EXPIRED',
          paidAt: null,
          paymentTransactions: [],
          createdAt: new Date(
            `2026-11-${String((idx % 28) + 1).padStart(2, '0')}T03:00:00.000Z`,
          ),
        }),
      );

      const findMany = jest
        .fn()
        .mockResolvedValueOnce([paidOld])
        .mockResolvedValueOnce(expiredRecent);

      const realService = new RealPaymentsServiceImpl(
        repository,
        new PaymentsConfig(),
        new PaymentsClock(),
        { invoice: { findMany } } as unknown as PrismaService,
      );

      const items = await realService.listMyPaymentRequests(familyActor);
      expect(findMany).toHaveBeenCalledTimes(2);
      expect(items.some((item) => item.id === 'inv-paid-old')).toBe(true);
      expect(items).toHaveLength(31);
    });

    it('scopes both invoice queries by contractId when provided', async () => {
      const findMany = jest.fn().mockResolvedValue([]);
      const realService = new RealPaymentsServiceImpl(
        repository,
        new PaymentsConfig(),
        new PaymentsClock(),
        { invoice: { findMany } } as unknown as PrismaService,
      );

      const contractId = '22222222-2222-4222-8222-222222222222';
      await realService.listMyPaymentRequests(familyActor, contractId);
      expect(findMany).toHaveBeenCalledTimes(2);
      for (const call of findMany.mock.calls) {
        expect(call[0].where).toMatchObject({
          contractId,
          contract: {
            familyUnit: { representativeUserId: familyActor.id },
          },
        });
      }
    });
  });
});
