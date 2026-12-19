import { calculateContractTermsHash } from '../../../contracts/pricing/contract-terms-hash';
import { activateAddendumRights } from '../../../contracts/activation/activate-addendum';
import { verifyContractMembersOnActivation } from '../../../contracts/activation/verify-contract-members';
import { OPEN_CONTRACT_STATUSES } from '../../../contracts/pricing/doctor-quota.helper';
import { PaymentsConfig } from '../../payments.config';
import {
  notifyAdmins,
  notifyContractParties,
  todayInVietnam,
} from '../../../../core/business/business-helpers';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AutoScheduleFirstVisitService } from '../../../encounters/services/impl/auto-schedule-first-visit.service';
import {
  Prisma,
  type Invoice,
  type PaymentTransaction as TransactionRow,
} from '@prisma/client';
import { PrismaService } from '../../../../core/database/prisma.service';
import {
  serializable,
  moneyToNumber,
} from '../../../../core/database/prisma-transaction';
import {
  BillingContractStatus,
  PaymentRequestStatus,
  TransactionOutcome,
  type TransactionReason,
  type BillingContract,
  type PaymentRequest,
  type PaymentTransaction,
} from '../../entities/payment.entity';
import type {
  PaymentsRepository,
  PaymentsSession,
} from '../interfaces/payments.repository.interface';

const contractInclude = Prisma.validator<Prisma.MedicalContractInclude>()({
  signatures: {
    where: { addendumId: null },
    include: { signerUser: { select: { role: true, status: true } } },
  },
  familyUnit: {
    include: { representativeUser: { select: { fullName: true } } },
  },
  facility: { include: { user: true } },
  doctor: { include: { user: true } },
  members: {
    select: {
      patientId: true,
      patient: { select: { status: true } },
    },
  },
});
type ContractRow = Prisma.MedicalContractGetPayload<{
  include: typeof contractInclude;
}>;

function requestEntity(
  row: Invoice & { contract: { familyId: string } | null },
): PaymentRequest {
  if (
    !row.contractId ||
    !row.contract ||
    !row.expectedAccountNumber ||
    !row.expectedGateway
  ) {
    throw new ConflictException('Hóa đơn không phải khoản thanh toán hợp đồng được hỗ trợ');
  }
  return {
    id: row.id,
    contractId: row.contractId,
    familyId: row.contract.familyId,
    addendumId: row.addendumId ?? undefined,
    environment: row.environment as 'TEST' | 'LIVE',
    attempt: row.attempt,
    paymentCode: row.invoiceCode,
    transferContent: row.transferContent ?? row.invoiceCode,
    adminTransferDescription: row.adminTransferDescription ?? undefined,
    amountVnd: moneyToNumber(row.totalPayable),
    currency: 'VND',
    expectedAccountNumber: row.expectedAccountNumber,
    expectedGateway: row.expectedGateway,
    status: row.paymentStatus as PaymentRequestStatus,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiredAt.toISOString(),
    paidAt: row.paidAt?.toISOString() ?? null,
    acceptedTransactionId: row.acceptedTransactionId,
  };
}
function transactionEntity(
  row: TransactionRow & {
    invoice?: {
      contract?: {
        contractNumber?: string | null;
        familyUnit?: {
          representativeUser?: {
            fullName?: string | null;
            phone?: string | null;
          } | null;
        } | null;
      } | null;
    } | null;
  },
): PaymentTransaction {
  const payload =
    row.webhookPayload &&
    typeof row.webhookPayload === 'object' &&
    !Array.isArray(row.webhookPayload)
      ? (row.webhookPayload as Record<string, unknown>)
      : null;
  const rawContent = payload?.content ?? payload?.transaction_content;
  const transferContent =
    typeof rawContent === 'string' && rawContent.trim()
      ? rawContent.trim()
      : null;
  const contractNumber = row.invoice?.contract?.contractNumber ?? null;
  const rep = row.invoice?.contract?.familyUnit?.representativeUser;
  const payerName = rep?.fullName ?? null;
  const phone = rep?.phone ?? null;
  const payerPhoneLast4 = phone && phone.length >= 4 ? phone.slice(-4) : null;
  return {
    id: row.id,
    environment: row.environment as 'TEST' | 'LIVE',
    providerTransactionId: row.gatewayTransactionId,
    fingerprint: row.fingerprint,
    bankReferenceKey: row.bankReferenceKey,
    gateway: row.gateway,
    accountNumber: row.accountNumber,
    transferType: row.transferType as 'in' | 'out',
    amountVnd: moneyToNumber(row.amountReceived),
    paymentCode: row.paymentCode,
    paymentRequestId: row.invoiceId,
    referenceCode: row.referenceCode,
    transactionAt: row.paymentTime.toISOString(),
    receivedAt: row.createdAt.toISOString(),
    outcome: row.outcome as TransactionOutcome,
    reason: row.reason as TransactionReason | null,
    sepayWebhookTransactionId: row.sepayWebhookTransactionId,
    sepayApiTransactionId: row.sepayApiTransactionId,
    ingestionSource: row.ingestionSource as 'WEBHOOK' | 'SEPAY_API',
    reconciledAt: row.reconciledAt?.toISOString() ?? null,
    reconciliationRunId: row.reconciliationRunId,
    transferContent,
    contractNumber,
    payerName,
    payerPhoneLast4,
  };
}
@Injectable()
export class PaymentsRepositoryImpl implements PaymentsRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: PaymentsConfig,
    @Optional()
    private readonly autoScheduleFirstVisit?: AutoScheduleFirstVisitService,
  ) {}
  transaction<T>(action: (session: PaymentsSession) => Promise<T>): Promise<T> {
    // Không gọi dịch vụ ngoài: ghi sổ, đối soát và kích hoạt cùng một transaction DB.
    return serializable(this.prisma, (tx) =>
      action(
        new PrismaPaymentsSession(
          tx,
          this.config.getEnvironment(),
          this.autoScheduleFirstVisit,
        ),
      ),
    );
  }
}
export class PrismaPaymentsSession implements PaymentsSession {
  constructor(
    private readonly tx: Prisma.TransactionClient,
    private readonly environment: 'TEST' | 'LIVE',
    private readonly autoScheduleFirstVisit?: AutoScheduleFirstVisitService,
  ) {}
  async nextPaymentNumber(): Promise<number> {
    // nextval cấp số chung cho mọi kết nối. Transaction bị hủy có thể bỏ qua số, nhưng không dùng lại.
    const [row] = await this.tx.$queryRaw<{ number: bigint }[]>`
      SELECT nextval('payment_code_number_seq') AS number`;
    return Number(row.number);
  }
  private async contractEntity(row: ContractRow): Promise<BillingContract> {
    if (!row.billingSnapshot)
      throw new ConflictException(
        'Điều khoản thanh toán đã ký chưa được ghi nhận',
      );
    if (row.isDemo !== (this.environment === 'TEST'))
      throw new ConflictException('Môi trường của hợp đồng và thanh toán không khớp');
    const activeCount = await this.tx.medicalContract.count({
      where: {
        doctorId: row.doctorId,
        contractStatus: 'ACTIVE',
        ...(row.upgradedFromId
          ? { id: { notIn: [row.id, row.upgradedFromId] } }
          : { id: { not: row.id } }),
      },
    });
    const now = todayInVietnam();
    const staffing = await this.tx.b2bStaffingContract.findFirst({
      where: {
        facilityId: row.facilityId,
        status: 'ACTIVE',
        startDate: { lte: now },
        endDate: { gt: now },
      },
      select: { id: true },
    });
    const snapshot =
      row.billingSnapshot as unknown as BillingContract['packageSnapshot'];
    if (
      snapshot.package.id !== row.packageId ||
      snapshot.pricing.totalPriceVnd !== moneyToNumber(row.totalAmount)
    ) {
      throw new ConflictException(
        'Bản chụp hợp đồng không khớp với số tiền hoặc gói đã ký',
      );
    }
    const requirements = await this.buildContractRequirements(
      row,
      activeCount,
      Boolean(staffing),
      now,
    );
    return {
      id: row.id,
      familyId: row.familyId,
      payerDisplayName: row.familyUnit.representativeUser.fullName,
      simulation: row.isDemo,
      status: this.mapContractRowStatus(row.contractStatus),
      upgradedFromId: row.upgradedFromId ?? null,
      holdExpiresAt: row.holdExpiresAt?.toISOString() ?? null,
      packageSnapshot: snapshot,
      requirements,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      activeFrom:
        row.contractStatus === 'ACTIVE' ? row.startDate.toISOString() : null,
      activeUntil:
        row.contractStatus === 'ACTIVE' ? row.endDate.toISOString() : null,
      plannedFrom: row.startDate.toISOString(),
      plannedUntil: row.endDate.toISOString(),
    };
  }

  private mapContractRowStatus(contractStatus: string): BillingContractStatus {
    if (contractStatus === 'ACTIVE') return BillingContractStatus.ACTIVE;
    if (contractStatus === 'PENDING_ACTIVATION') {
      return BillingContractStatus.PENDING_ACTIVATION;
    }
    if (
      [
        'EXPIRED',
        'TERMINATED',
        'CANCELLED',
        'APPROVAL_REJECTED',
        'APPROVAL_EXPIRED',
        'PENDING_DOCTOR_REVIEW',
      ].includes(contractStatus)
    ) {
      return BillingContractStatus.CANCELLED;
    }
    return BillingContractStatus.PENDING;
  }

  private async buildContractRequirements(
    row: ContractRow,
    activeCount: number,
    hasStaffing: boolean,
    now: Date,
  ): Promise<BillingContract['requirements']> {
    const isRenewal = Boolean(row.upgradedFromId);
    const isR8Renewal =
      isRenewal &&
      Boolean(
        (row.billingSnapshot as Record<string, unknown> | null)
          ?.renewalConfirmation,
      );
    const signature = (role: string, userId?: string) =>
      row.signatures.some(
        (s) =>
          s.signerRole === role &&
          (!userId || s.signerUserId === userId) &&
          s.signerUser.status === 'ACTIVE' &&
          (role !== 'ADMIN' || s.signerUser.role === 'ADMIN') &&
          s.signatureHash.length > 0 &&
          (!row.upgradedFromId ||
            isR8Renewal ||
            s.termsHash === calculateContractTermsHash(row)),
      );

    // Đọc chữ ký, phân công và sức chứa từ DB; không nhận cờ tự khai từ client.
    return {
      familySigned: signature(
        'FAMILY_REP',
        row.familyUnit.representativeUserId,
      ),
      adminSigned: isRenewal ? true : signature('ADMIN'),
      facilitySigned: isRenewal
        ? true
        : signature('HEALTHCARE_FACILITY', row.facility.userId),
      doctorSigned: isRenewal
        ? true
        : row.doctor
          ? signature('ASSIGNED_DOCTOR', row.doctor.userId)
          : false,
      facilityId: row.facilityId,
      doctorId: row.doctorId,
      doctorVerified: Boolean(
        row.doctor &&
        row.doctor.onboardingStatus === 'ACTIVE' &&
        (row.contractStatus === 'ACTIVE' ||
          (row.doctor as { acceptingNewContracts?: boolean })
            .acceptingNewContracts !== false) &&
        row.doctor.user.status === 'ACTIVE' &&
        row.facility.verificationStatus === 'ACTIVE' &&
        row.facility.user.status === 'ACTIVE' &&
        row.familyUnit.status === 'ACTIVE' &&
        row.doctor.facilityId === row.facilityId &&
        hasStaffing,
      ),
      panelCapacityAvailable: Boolean(
        row.doctor && activeCount < row.doctor.maxPanelCapacity,
      ),
      familyCoverageComplete: await (async () => {
        const enrolledMembers = Array.isArray((row as any).members)
          ? ((row as any).members as Array<{
              patientId?: string;
              patient?: { status?: string } | null;
            }>)
          : [];
        if (enrolledMembers.length > 0) {
          const activeEnrolledCount = enrolledMembers.filter(
            (m) => !m.patient || m.patient.status === 'ACTIVE',
          ).length;
          return (
            activeEnrolledCount > 0 && activeEnrolledCount <= row.memberCount
          );
        }
        return (
          (await this.tx.patient.count({
            where: { familyId: row.familyId, status: 'ACTIVE' },
          })) <= row.memberCount
        );
      })(),
      contractTermValid: isRenewal
        ? row.endDate > now && row.endDate > row.startDate
        : row.startDate <= now && row.endDate > now,
    };
  }
  async findContract(id: string, addendumId?: string) {
    await this.tx
      .$queryRaw`SELECT id FROM medical_contracts WHERE id=${id}::uuid FOR UPDATE`;
    const row = await this.tx.medicalContract.findUnique({
      where: { id },
      include: contractInclude,
    });
    if (!row) return null;
    const contract = await this.contractEntity(row);
    if (!addendumId) return contract;
    const item = await this.tx.contractAddendum.findUnique({
      where: { id: addendumId },
      include: {
        signatures: {
          include: { signerUser: { select: { status: true, role: true } } },
        },
      },
    });
    if (!item || item.contractId !== id) return null;
    if (!row.doctor || !row.doctorId) return null;
    const roles = {
      FAMILY_REP: row.familyUnit.representativeUserId,
      HEALTHCARE_FACILITY: row.facility.userId,
      ASSIGNED_DOCTOR: row.doctor.userId,
    };
    const signed = (
      role: 'FAMILY_REP' | 'ADMIN' | 'HEALTHCARE_FACILITY' | 'ASSIGNED_DOCTOR',
    ) =>
      item.signatures.some(
        (s) =>
          s.signerRole === role &&
          s.termsHash === item.termsHash &&
          s.signerUser.status === 'ACTIVE' &&
          (role === 'ADMIN'
            ? s.signerUser.role === 'ADMIN'
            : s.signerUserId === roles[role]),
      );
    const drafted = item.termsSnapshot as {
      familyId?: string;
      facilityId?: string;
      doctorId?: string;
      additionalMembers?: number;
      memberIds?: string[];
    };
    if (
      drafted.familyId !== row.familyId ||
      drafted.facilityId !== row.facilityId ||
      drafted.doctorId !== row.doctorId
    )
      contract.requirements.doctorVerified = false;
    contract.addendumId = item.id;
    contract.status =
      row.contractStatus !== 'ACTIVE' || item.status === 'CANCELLED'
        ? BillingContractStatus.CANCELLED
        : item.status === 'ACTIVE'
          ? BillingContractStatus.ACTIVE
          : BillingContractStatus.PENDING;
    contract.packageSnapshot = structuredClone(contract.packageSnapshot);
    contract.packageSnapshot.pricing.totalPriceVnd = moneyToNumber(
      item.additionalAmount,
    );
    const enrolledActiveIds = new Set(
      (Array.isArray((row as any).members)
        ? ((row as any).members as Array<{
            patientId?: string;
            patient?: { status?: string } | null;
          }>)
        : []
      )
        .filter((m) => !m.patient || m.patient.status === 'ACTIVE')
        .map((m) => m.patientId)
        .filter((pid): pid is string => typeof pid === 'string' && pid.length > 0),
    );
    const additionalSlots =
      item.addendumType === 'MEMBER_EXTENSION'
        ? (drafted.additionalMembers ?? drafted.memberIds?.length ?? 0)
        : 0;
    const projectedMemberIds = new Set(enrolledActiveIds);
    if (
      item.addendumType === 'MEMBER_EXTENSION' &&
      Array.isArray(drafted.memberIds)
    ) {
      for (const pid of drafted.memberIds) {
        if (typeof pid === 'string' && pid.length > 0) {
          projectedMemberIds.add(pid);
        }
      }
    }
    let addendumMembersEligible = true;
    const requestedAddendumMemberIds =
      item.addendumType === 'MEMBER_EXTENSION' &&
      Array.isArray(drafted.memberIds)
        ? Array.from(
            new Set(
              drafted.memberIds.filter(
                (pid): pid is string => typeof pid === 'string' && pid.length > 0,
              ),
            ),
          )
        : [];
    if (
      requestedAddendumMemberIds.length > 0 &&
      typeof this.tx.contractMember?.findFirst === 'function'
    ) {
      const [activeAddedCount, otherOpenConflict] = await Promise.all([
        typeof this.tx.patient?.count === 'function'
          ? this.tx.patient.count({
              where: {
                id: { in: requestedAddendumMemberIds },
                familyId: row.familyId,
                status: 'ACTIVE',
              },
            })
          : Promise.resolve(requestedAddendumMemberIds.length),
        this.tx.contractMember.findFirst({
          where: {
            patientId: { in: requestedAddendumMemberIds },
            contractId: { not: row.id },
            contract: {
              contractStatus: { in: [...OPEN_CONTRACT_STATUSES] },
            },
          },
          select: { patientId: true },
        }),
      ]);
      if (
        activeAddedCount !== requestedAddendumMemberIds.length ||
        Boolean(otherOpenConflict)
      ) {
        addendumMembersEligible = false;
      }
    }
    const effectiveContractMemberCount =
      enrolledActiveIds.size > 0 || (drafted.memberIds?.length ?? 0) > 0
        ? projectedMemberIds.size
        : await this.tx.patient.count({
            where: { familyId: row.familyId, status: 'ACTIVE' },
          });
    contract.requirements = {
      ...contract.requirements,
      // Tính số thành viên theo đúng phạm vi contract.members của hợp đồng mục tiêu (không đếm cả FamilyUnit).
      familyCoverageComplete:
        addendumMembersEligible &&
        effectiveContractMemberCount <= row.memberCount + additionalSlots,
      familySigned: signed('FAMILY_REP'),
      adminSigned: signed('ADMIN'),
      facilitySigned: signed('HEALTHCARE_FACILITY'),
      doctorSigned: signed('ASSIGNED_DOCTOR'),
    };
    return contract;
  }
  async listContracts() {
    const rows = await this.tx.medicalContract.findMany({
      where: { contractStatus: 'ACTIVE' },
      select: { id: true, familyId: true },
    });
    // Service chỉ dùng ID, familyId và trạng thái để kiểm tra hợp đồng khác đang hoạt động.
    return rows.map((row) => ({
      ...row,
      status: BillingContractStatus.ACTIVE,
    }));
  }
  async saveContract(contract: BillingContract): Promise<void> {
    const old = await this.tx.medicalContract.findUnique({
      where: { id: contract.id },
      include: contractInclude,
    });
    if (!old)
      throw new NotFoundException(
        'Vui lòng tạo hợp đồng qua quy trình ký, không tạo qua API thanh toán',
      );
    if (old.isDemo !== (this.environment === 'TEST'))
      throw new ConflictException('Môi trường của hợp đồng và thanh toán không khớp');
    if (contract.addendumId) {
      await activateAddendumRights(this.tx, old.id, contract.addendumId);
      return;
    }
    if (
      [
        'PENDING_DOCTOR_REVIEW',
        'APPROVAL_REJECTED',
        'APPROVAL_EXPIRED',
      ].includes(old.contractStatus)
    ) {
      throw new ConflictException(
        'Hợp đồng không ở trạng thái hợp lệ để thanh toán hoặc kích hoạt',
      );
    }
    const justActivated =
      contract.status === BillingContractStatus.ACTIVE &&
      old.contractStatus !== 'ACTIVE';
    if (justActivated) {
      await this.lockDoctorAndUpdatePanelCount(old);
    }
    const justPendingActivation =
      contract.status === BillingContractStatus.PENDING_ACTIVATION &&
      old.contractStatus !== 'PENDING_ACTIVATION';
    await this.tx.medicalContract.update({
      where: { id: contract.id },
      data: {
        contractStatus:
          contract.status === BillingContractStatus.ACTIVE
            ? 'ACTIVE'
            : contract.status === BillingContractStatus.PENDING_ACTIVATION
              ? 'PENDING_ACTIVATION'
              : contract.status === BillingContractStatus.CANCELLED
                ? 'TERMINATED'
                : old.contractStatus === 'PENDING_APPROVAL'
                  ? 'PENDING_APPROVAL'
                  : 'PENDING_PAYMENT',
        ...(justPendingActivation || justActivated
          ? { holdExpiresAt: null }
          : {}),
        ...(justActivated &&
        old.upgradedFromId &&
        contract.activeFrom &&
        contract.activeUntil
          ? {
              startDate: new Date(contract.activeFrom),
              endDate: new Date(contract.activeUntil),
            }
          : {}),
        updatedAt: new Date(contract.updatedAt),
        // Không sửa giá, chữ ký hay kỳ hạn đã thỏa thuận khi nhận tiền.
      },
    });

    if (justPendingActivation || (justActivated && old.upgradedFromId)) {
      await notifyContractParties(
        this.tx,
        old,
        'Hợp đồng đã được gia hạn',
        justPendingActivation
          ? `Hợp đồng gia hạn đã thanh toán thành công và sẽ tự động có hiệu lực từ ngày ${old.startDate.toISOString().slice(0, 10)}.`
          : 'Hợp đồng gia hạn đã thanh toán thành công và đã có hiệu lực.',
        'CONTRACT_RENEWED',
      );
    }

    if (justPendingActivation || justActivated) {
      await notifyAdmins(
        this.tx,
        old.upgradedFromId
          ? 'Hợp đồng gia hạn đã thanh toán'
          : 'Hợp đồng 4 bên đã thanh toán và kích hoạt',
        old.upgradedFromId
          ? 'Hợp đồng gia hạn đã thanh toán thành công.'
          : 'Gia đình đã thanh toán thành công gói dịch vụ và hợp đồng đã được kích hoạt.',
        old.upgradedFromId ? 'CONTRACT_RENEWED' : 'CONTRACT_ACTIVATED',
        {
          referenceId: contract.id,
          contractNumber: old.contractNumber,
          careGroupName: old.careGroupName,
        },
      );
    }

    if (justPendingActivation) {
      await this.syncContractMembersOnActivation(
        contract.id,
        old.familyId,
        old.memberCount,
      );
      await this.tryAutoScheduleFirstVisit(contract.id);
    }

    if (justActivated) {
      await this.syncContractMembersOnActivation(
        contract.id,
        old.familyId,
        old.memberCount,
      );
      await verifyContractMembersOnActivation(this.tx, {
        contractId: contract.id,
        doctorId: old.doctorId,
        doctorUserId: old.doctor?.userId ?? null,
      });
      await this.tryAutoScheduleFirstVisit(contract.id);
    }
  }

  private async syncContractMembersOnActivation(
    contractId: string,
    familyId: string,
    memberCount: number,
  ): Promise<void> {
    // Đồng bộ danh sách thành viên ACTIVE hiện có của gia đình (tối đa memberCount)
    // vào contract_members nếu hợp đồng chưa chốt danh sách thành viên.
    const txAny = this.tx as unknown as {
      contractMember?: {
        count?: unknown;
        createMany?: unknown;
      };
      patient?: { findMany?: unknown };
    };
    if (
      typeof txAny.contractMember?.count !== 'function' ||
      typeof txAny.contractMember?.createMany !== 'function' ||
      typeof txAny.patient?.findMany !== 'function'
    ) {
      return;
    }
    const existingMemberCount = await this.tx.contractMember.count({
      where: { contractId },
    });
    if (existingMemberCount > 0) return;

    const activePatients = await this.tx.patient.findMany({
      where: { familyId, status: 'ACTIVE' },
      orderBy: { createdAt: 'asc' },
      take: memberCount,
      select: { id: true },
    });
    if (activePatients.length > 0) {
      await this.tx.contractMember.createMany({
        data: activePatients.map((p) => ({
          contractId,
          patientId: p.id,
        })),
        skipDuplicates: true,
      });
    }
  }

  private async lockDoctorAndUpdatePanelCount(old: ContractRow): Promise<void> {
    // Khóa dòng gia đình & bác sĩ để hai hợp đồng kích hoạt đồng thời không vượt trần gia đình hay panel cap.
    // Serializable sẽ retry nếu snapshot cũ xung đột với lần cập nhật trước.
    await this.tx
      .$queryRaw`SELECT id FROM family_units WHERE id = ${old.familyId}::uuid FOR UPDATE`;
    await this.tx
      .$queryRaw`SELECT id FROM doctors WHERE id = ${old.doctorId}::uuid FOR UPDATE`;
    const fresh = await this.contractEntity(old);
    if (
      Object.values(fresh.requirements).some((v) => v === false || v === null)
    )
      throw new ConflictException('Điều kiện kích hoạt đã thay đổi');
    if (old.endDate <= new Date())
      throw new ConflictException('Thời hạn hợp đồng đã ký đã hết');
    if (!old.doctorId) {
      throw new ConflictException('Hợp đồng chưa có bác sĩ phụ trách');
    }
    await this.tx.doctor.update({
      where: { id: old.doctorId },
      data: {
        activePanelCount:
          1 +
          (await this.tx.medicalContract.count({
            where: { doctorId: old.doctorId, contractStatus: 'ACTIVE' },
          })),
      },
    });
  }

  private async tryAutoScheduleFirstVisit(contractId: string): Promise<void> {
    // Savepoint: lỗi giữa chừng phải hoàn tác toàn bộ ca/encounter đã tạo dở,
    // không để lại dòng BOOKED mồ côi khi transaction thanh toán vẫn commit.
    const canSavepoint =
      typeof (this.tx as { $executeRawUnsafe?: unknown }).$executeRawUnsafe ===
      'function';
    try {
      if (canSavepoint)
        await this.tx.$executeRawUnsafe('SAVEPOINT auto_schedule');
      await this.autoScheduleFirstVisit?.scheduleOnContractActivated(
        this.tx,
        contractId,
      );
      if (canSavepoint)
        await this.tx.$executeRawUnsafe('RELEASE SAVEPOINT auto_schedule');
    } catch (err) {
      const logger = new Logger(PaymentsRepositoryImpl.name);
      logger.warn(
        `Xếp lịch tự động thất bại cho hợp đồng ${contractId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      if (canSavepoint) {
        const rolledBack = await this.tx
          .$executeRawUnsafe('ROLLBACK TO SAVEPOINT auto_schedule')
          .then(() => true)
          .catch(() => false);
        // R20: hợp đồng vẫn ACTIVE; sau khi hoàn tác phần xếp dở, báo CSYT + gia đình để bấm "Xếp lịch lại".
        if (rolledBack && this.autoScheduleFirstVisit) {
          try {
            await this.tx.$executeRawUnsafe('SAVEPOINT auto_schedule_notify');
            await this.autoScheduleFirstVisit.notifyAutoScheduleFailed(
              this.tx,
              contractId,
            );
            await this.tx.$executeRawUnsafe(
              'RELEASE SAVEPOINT auto_schedule_notify',
            );
          } catch (notifyErr) {
            await this.tx
              .$executeRawUnsafe('ROLLBACK TO SAVEPOINT auto_schedule_notify')
              .catch(() => undefined);
            logger.warn(
              `Không gửi được thông báo xếp lịch thất bại cho hợp đồng ${contractId}: ${
                notifyErr instanceof Error
                  ? notifyErr.message
                  : String(notifyErr)
              }`,
            );
          }
        }
      }
    }
  }
  async findRequest(id: string) {
    const row = await this.tx.invoice.findUnique({
      where: { id },
      include: { contract: { select: { familyId: true } } },
    });
    return row && row.environment === this.environment
      ? requestEntity(row)
      : null;
  }
  async findRequestByCode(invoiceCode: string) {
    const row = await this.tx.invoice.findUnique({
      where: { invoiceCode },
      include: { contract: { select: { familyId: true } } },
    });
    return row && row.environment === this.environment
      ? requestEntity(row)
      : null;
  }
  async listRequests(contractId: string, addendumId?: string) {
    return (
      await this.tx.invoice.findMany({
        where: {
          contractId,
          addendumId: addendumId ?? null,
          encounterId: null,
          environment: this.environment,
        },
        orderBy: { attempt: 'asc' },
        include: { contract: { select: { familyId: true } } },
      })
    ).map(requestEntity);
  }
  async saveRequest(item: PaymentRequest): Promise<void> {
    await this.tx.invoice.upsert({
      where: { id: item.id },
      create: {
        id: item.id,
        contractId: item.contractId,
        addendumId: item.addendumId,
        environment: item.environment,
        invoiceCode: item.paymentCode,
        transferContent: item.transferContent ?? item.paymentCode,
        adminTransferDescription: item.adminTransferDescription,
        attempt: item.attempt,
        grossAmount: item.amountVnd,
        vatAmount: 0,
        totalPayable: item.amountVnd,
        paymentGateway: item.environment === 'TEST' ? 'VIETQR_TEST' : 'VIETQR',
        expectedAccountNumber: item.expectedAccountNumber,
        expectedGateway: item.expectedGateway,
        paymentStatus: item.status,
        createdAt: item.createdAt,
        expiredAt: item.expiresAt,
        paidAt: item.paidAt,
        acceptedTransactionId: item.acceptedTransactionId,
      },
      update: {
        paymentStatus: item.status,
        paidAt: item.paidAt,
        acceptedTransactionId: item.acceptedTransactionId,
      },
    });
  }
  async recordPaymentOverride(
    entry: Parameters<PaymentsSession['recordPaymentOverride']>[0],
  ) {
    await this.tx.auditLog.create({
      data: {
        actorUserId: entry.actorId,
        clientIp: entry.clientIp,
        action: 'ADMIN_ADJUST_PAYMENT_REQUEST',
        resourceName: 'Invoice',
        resourceId: entry.request.id,
        details: {
          contractId: entry.request.contractId,
          addendumId: entry.request.addendumId ?? null,
          environment: entry.request.environment,
          originalAmountVnd: entry.originalAmountVnd,
          previousRequestId: entry.previous?.id ?? null,
          previousAmountVnd:
            entry.previous?.amountVnd ?? entry.originalAmountVnd,
          amountVnd: entry.request.amountVnd,
          transferContent:
            entry.request.transferContent ?? entry.request.paymentCode,
          reason: entry.reason,
        },
      },
    });
  }
  async findTransaction(
    gatewayTransactionId: string,
    environment: 'TEST' | 'LIVE' = this.environment,
  ) {
    const row = await this.tx.paymentTransaction.findUnique({
      where: {
        environment_gatewayTransactionId: { environment, gatewayTransactionId },
      },
    });
    return row ? transactionEntity(row) : null;
  }
  async findTransactionByWebhookId(id: string) {
    const row = await this.tx.paymentTransaction.findFirst({
      where: {
        environment: this.environment,
        OR: [{ sepayWebhookTransactionId: id }, { gatewayTransactionId: id }],
      },
    });
    return row ? transactionEntity(row) : null;
  }
  async findTransactionByApiId(id: string) {
    const row = await this.tx.paymentTransaction.findUnique({
      where: {
        environment_sepayApiTransactionId: {
          environment: this.environment,
          sepayApiTransactionId: id,
        },
      },
    });
    return row ? transactionEntity(row) : null;
  }
  async findTransactionByReference(bankReferenceKey: string) {
    const row = await this.tx.paymentTransaction.findFirst({
      where: { bankReferenceKey, environment: this.environment },
      orderBy: { createdAt: 'asc' },
    });
    return row ? transactionEntity(row) : null;
  }
  async findTransactionByBankIdentity(
    accountNumber: string,
    referenceCode: string,
  ) {
    const row = await this.tx.paymentTransaction.findFirst({
      where: {
        environment: this.environment,
        accountNumber,
        referenceCode,
      },
      orderBy: { createdAt: 'asc' },
    });
    return row ? transactionEntity(row) : null;
  }
  // Giao dịch soát xét gần nhất gắn với một yêu cầu thanh toán: tiền đã vào nhưng chưa đủ
  // điều kiện đối soát tự động (LATE_PAYMENT, WRONG_ACCOUNT...), dùng để bề mặt hóa cho gia đình.
  async findLatestTransactionByRequestId(
    paymentRequestId: string,
  ): Promise<PaymentTransaction | null> {
    const row = await this.tx.paymentTransaction.findFirst({
      where: {
        environment: this.environment,
        invoiceId: paymentRequestId,
        outcome: 'REVIEW_REQUIRED',
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 1,
    });
    return row ? transactionEntity(row) : null;
  }
  async listTransactions() {
    return (
      await this.tx.paymentTransaction.findMany({
        where: { environment: this.environment },
        include: {
          invoice: {
            select: {
              contract: {
                select: {
                  contractNumber: true,
                  familyUnit: {
                    select: {
                      representativeUser: {
                        select: {
                          fullName: true,
                          phone: true,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      })
    ).map(transactionEntity);
  }
  async saveTransaction(item: PaymentTransaction): Promise<void> {
    // Sổ giao dịch chỉ thêm mới. Payload gốc phục vụ kiểm toán, không trả cho gia đình.
    await this.tx.paymentTransaction.create({
      data: {
        id: item.id,
        invoiceId: item.paymentRequestId,
        gatewayTransactionId: item.providerTransactionId,
        amountReceived: item.amountVnd,
        paymentTime: item.transactionAt,
        signatureVerified: true,
        webhookPayload: (item.rawPayload ?? {}) as Prisma.InputJsonValue,
        createdAt: item.receivedAt,
        environment: item.environment,
        fingerprint: item.fingerprint,
        bankReferenceKey: item.bankReferenceKey,
        gateway: item.gateway,
        accountNumber: item.accountNumber,
        transferType: item.transferType,
        paymentCode: item.paymentCode,
        referenceCode: item.referenceCode,
        outcome: item.outcome,
        reason: item.reason,
        sepayWebhookTransactionId: item.sepayWebhookTransactionId,
        sepayApiTransactionId: item.sepayApiTransactionId,
        ingestionSource: item.ingestionSource ?? 'WEBHOOK',
        reconciledAt: item.reconciledAt,
        reconciliationRunId: item.reconciliationRunId,
      },
    });
  }
  async linkReconciledTransaction(
    id: string,
    data: {
      sepayWebhookTransactionId?: string;
      sepayApiTransactionId?: string;
      reconciliationRunId?: string;
      reconciledAt?: string;
    },
  ) {
    return transactionEntity(
      await this.tx.paymentTransaction.update({
        where: { id },
        data: {
          sepayWebhookTransactionId: data.sepayWebhookTransactionId,
          sepayApiTransactionId: data.sepayApiTransactionId,
          reconciliationRunId: data.reconciliationRunId,
          reconciledAt: data.reconciledAt,
        },
      }),
    );
  }
}
