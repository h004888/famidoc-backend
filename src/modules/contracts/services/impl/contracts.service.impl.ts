import type {
  ContractRenewalPreview,
  ContractSummary,
  RenewalBlockingItem,
  RenewalCaseType,
} from '../../entities/contract-change.entity';
import {
  computeGraceEndDate,
  computeRenewalPaymentDeadline,
  computeRenewalTermsHash,
  formatIsoDate,
  toVnCalendarMidnight,
} from '../../pricing/contract-renewal.helper';
import { calculateContractTermsHash } from '../../pricing/contract-terms-hash';
import {
  clampRenewalGraceDays,
  DEFAULT_MAX_PANEL_CAPACITY,
} from '../../pricing/doctor-quota.helper';
import { SlotLedgerService } from '../../../scheduling/slot-ledger.service';
import { planContractVisits } from '../../../scheduling/planner/visit-planner';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  type ContractDocumensoSigner,
  type SignerRole,
  type ContractSignature,
} from '@prisma/client';
import { PricingPolicyService } from '../../../pricing-policy/pricing-policy.service';
import {
  DoctorPriceGroup,
  FacilityTier,
  type TierSurchargeSelection,
} from '../../../pricing-policy/pricing-tiers';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedUser } from '../../../../core/auth/authenticated-request';
import {
  createTermsHash,
  getContractSignerRole,
  isValidHomeVisitAddress,
  notifyAdmins,
  todayInVietnam,
} from '../../../../core/business/business-helpers';
import { moneyToNumber } from '../../../../core/database/prisma-transaction';
import { BusinessConflictException } from '../../../../core/exceptions/api.exception';
import { BaseApiException } from '../../../../core/exceptions/api.exception';
import {
  ContractErrorCode,
  DoctorErrorCode,
} from '../../../../core/constants/error-codes.constant';
import { calculateCarePackageQuote } from '../../../care-packages/pricing/calculate-care-package-quote';
import type { CarePackageQuote } from '../../../care-packages/entities/care-package-quote.entity';
import { assertRemainingVisitsFit } from '../../../care-packages/rules/care-package-rules';
import {
  CarePackageStatus,
  QuotaPeriod,
  type CarePackage,
} from '../../../care-packages/entities/care-package.entity';
import { addContractMonths } from '../../../payments/activation/contract-activation';
import {
  CONTRACTS_REPOSITORY_TOKEN,
  type IContractsRepository,
  type ChangeContract,
  type ContractsSession,
  type DetailedMedicalContract,
} from '../../repositories/interfaces/contracts.repository.interface';
import type {
  FindMedicalContractOptions,
  IContractsService,
} from '../interfaces/contracts.service.interface';
import type {
  ConfirmContractRenewalDto,
  CreateContractAddendumDto,
  CreatePackageUpgradeDto,
  SignContractChangeDto,
  TerminateContractDto,
} from '../../dtos/contract-change.dto';
import type {
  CreateStaffingContractDto,
  UpdateStaffingContractDto,
  SignStaffingContractDto,
  RejectStaffingContractDto,
  RequestStaffingTerminationDto,
  TerminateStaffingContractDto,
  StaffingTerminationImpactDto,
  ListStaffingContractsDto,
  StaffingContractResponseDto,
} from '../../dtos/staffing-contract.dto';
import type { CreateMedicalContractDto } from '../../dtos/create-medical-contract.dto';
import type { AssignDoctorToPackageDto } from '../../dtos/assign-doctor.dto';
import type { ListMedicalContractsQueryDto } from '../../dtos/list-medical-contracts-query.dto';
import type {
  CareNeedsSummaryDto,
  PatientCareSummaryDto,
} from '../../dtos/care-needs-summary.dto';
import { ContractDocumentRendererService } from '../contract-document-renderer.service';
import { ContractPaymentNoticeService } from '../contract-payment-notice.service';
import { ContractPdfRendererService } from '../contract-pdf-renderer.service';
import {
  DocumensoClientService,
  type DocumensoEnvelopeCreatedResult,
  type DocumensoRecipientInput,
} from '../documenso-client.service';
import { DocumensoSyncService } from '../documenso-sync.service';
import {
  isSignedPdfReady,
  resolveSignedPdfUrl,
} from '../contract-signed-pdf-gate';
import {
  buildDocumensoContractFieldValues,
  buildDocumensoContractHtml,
  isStrictRealPartyMode,
  validateRealPartyContractData,
} from '../../templates/build-documenso-contract-html';
import type { BuildDocumensoContractHtmlInput } from '../../templates/build-documenso-contract-html';
import {
  buildB2bStaffingContractHtml,
  normalizeB2bSupplementaryTerms,
} from '../../templates/build-b2b-staffing-contract-html';
import { resolvePlatformLegalIdentity } from '../../templates/platform-legal-identity';
import {
  calculateHomeVisitAddendum,
  calculateMemberAddendum,
  readFrozenContractTerms,
} from '../../pricing/contract-change-pricing';
import { assertSigningDeadline } from '../signing-deadline';
import { computeContractHoldExpiresAt } from '../../pricing/doctor-quota.helper';
import {
  buildTierSurchargeFromSnapshot,
  type TierLabelMaps,
} from '../../tier-surcharge-from-snapshot';
import { buildPricingBreakdown } from '../../contract-pricing-breakdown';
import { terminateContractInSession } from '../../utils/contract-termination.util';
interface TerminationConsent {
  role: SignerRole;
  userId: string;
  acceptedAt: string;
  termsHash: string;
}
/** Dòng "Phụ thu theo hạng" trên hợp đồng PDF, lấy từ báo giá đã chốt. */
/** Di động 10 số (03/05/07/08/09), cố định 11 số (02x), chấp nhận tiền tố +84 thay cho 0. */
const VN_PHONE_REGEX = /^(?:0|\+84)(?:[35789]\d{8}|2\d{9})$/;

function isValidOnSiteContactName(name: string | null): name is string {
  if (!name || name.length < 2 || name.length > 100) return false;
  if (!/^[\p{L}\s]+$/u.test(name)) return false;
  return (name.match(/\p{L}/gu)?.length ?? 0) >= 2;
}

/** Địa chỉ khám phải đủ dài và có chữ/số thật, không chấp nhận chuỗi ký tự vô nghĩa. */
function isMeaningfulAddress(address: string): boolean {
  const trimmed = address.trim();
  return trimmed.length >= 5 && /[\p{L}\d]/u.test(trimmed);
}

function buildTierSurchargeContractLine(quote: CarePackageQuote) {
  return buildTierSurchargeFromSnapshot(quote.pricing, quote.benefits);
}

@Injectable()
export class ContractsServiceImpl
  implements IContractsService, OnModuleInit, OnModuleDestroy
{
  private readonly documentRenderer: ContractDocumentRendererService;
  private readonly logger = new Logger(ContractsServiceImpl.name);
  private escrowExpiryTimer?: NodeJS.Timeout;

  onModuleInit() {
    this.escrowExpiryTimer = setInterval(
      () => void this.expireOverdueEscrowApprovals().catch(() => undefined),
      5 * 60 * 1000,
    );
  }

  onModuleDestroy() {
    if (this.escrowExpiryTimer) {
      clearInterval(this.escrowExpiryTimer);
    }
  }

  constructor(
    @Inject(CONTRACTS_REPOSITORY_TOKEN)
    private readonly repository: IContractsRepository,
    @Optional()
    @Inject(ContractDocumentRendererService)
    documentRenderer?: ContractDocumentRendererService,
    @Optional()
    @Inject(ContractPaymentNoticeService)
    private readonly paymentNotice?: ContractPaymentNoticeService,
    @Optional()
    @Inject(DocumensoClientService)
    private readonly documensoClient?: DocumensoClientService,
    @Optional()
    @Inject(DocumensoSyncService)
    private readonly documensoSync?: DocumensoSyncService,
    @Optional()
    @Inject(ContractPdfRendererService)
    private readonly pdfRenderer?: ContractPdfRendererService,
    @Inject(SlotLedgerService)
    private readonly slotLedger?: SlotLedgerService,
    @Optional()
    private readonly pricingPolicy?: PricingPolicyService,
  ) {
    this.documentRenderer =
      documentRenderer || new ContractDocumentRendererService();
  }

  /**
   * Lập kế hoạch rải đều các lượt khám theo lịch thật của bác sĩ trước khi
   * tạo hợp đồng. Không đủ ngày/ca trống → DOCTOR_SCHEDULE_FULL (400-class
   * conflict) và không tạo hợp đồng. Bỏ qua khi không có sổ cái (unit test cũ).
   */
  private async planSlotsForPurchase(
    session: ContractsSession,
    prepared: {
      effectiveDoctorId: string | null;
      targetFamilyId?: string | null;
      today: Date;
      pkg: {
        periodicVisitsQuota: number;
        telehealthQuota: number;
        durationMonths: number;
      };
    },
  ) {
    const tx = session.getTx?.();
    const doctorId = prepared.effectiveDoctorId;
    if (!this.slotLedger || !tx || !doctorId) return null;
    // Chỉ giữ ca cho buổi khám tại nhà; buổi video do gia đình tự đặt với bác sĩ.
    const home = prepared.pkg.periodicVisitsQuota ?? 0;
    if (home === 0) return null;

    const startIso = prepared.today.toISOString().slice(0, 10);
    const endIso = addContractMonths(
      prepared.today,
      prepared.pkg.durationMonths,
    )
      .toISOString()
      .slice(0, 10);
    const tomorrow = new Date(prepared.today.getTime() + 86_400_000)
      .toISOString()
      .slice(0, 10);

    const occupied = await this.slotLedger.listOccupied(
      tx,
      doctorId,
      startIso,
      endIso,
    );
    // Kiểm tra trùng ngày theo từng hợp đồng độc lập: hợp đồng mới chưa có lịch riêng,
    // nên 2 gói chăm sóc khác nhau của cùng tài khoản được phép xếp khám trong cùng một ngày.
    const familyBusyDates: string[] = [];
    const plan = planContractVisits({
      startDate: startIso,
      endDate: endIso,
      homeVisits: home,
      videoVisits: 0,
      occupied: occupied.map((o) => ({
        date: o.date,
        slotWindow: o.slotWindow,
      })),
      familyBusyDates,
      earliestDate: tomorrow,
    });
    if (!plan.ok) {
      throw new BusinessConflictException(
        DoctorErrorCode.DOCTOR_SCHEDULE_FULL,
        'Lịch của bác sĩ không còn đủ ca trống cho các buổi khám tại nhà của gói này. Vui lòng chọn bác sĩ hoặc gói khác.',
        undefined,
        {
          conditions: [
            {
              code: 'HOME_SLOT_CAPACITY',
              condition:
                'Số ca trống của bác sĩ phải ≥ số buổi khám tại nhà của gói',
              message: `Gói cần ${plan.needed} buổi khám tại nhà nhưng bác sĩ chỉ còn ${plan.available} ca trống trong thời hạn hợp đồng.`,
            },
          ],
        },
      );
    }
    return { tx, doctorId, visits: plan.visits };
  }

  private async lockAndVerifyDoctorQuota(
    session: ContractsSession,
    doctorId: string,
    exceptContractId?: string,
  ): Promise<{ doctor: any; activeAndHeldCount: number; maxCap: number }> {
    const locked = session.lockDoctorAndCountActiveAndHeld
      ? await session.lockDoctorAndCountActiveAndHeld(
          doctorId,
          exceptContractId,
        )
      : null;
    let doctor = locked?.doctor ?? null;
    let activeAndHeldCount = locked?.activeAndHeldCount ?? 0;

    if (!locked && !session.lockDoctorAndCountActiveAndHeld) {
      doctor = await session.findDoctorById(doctorId);
      activeAndHeldCount =
        typeof doctor?.activePanelCount === 'number'
          ? doctor.activePanelCount
          : 0;
    }

    if (!doctor || doctor.onboardingStatus !== 'ACTIVE') {
      throw new BadRequestException(
        'Bác sĩ không hợp lệ hoặc chưa được kích hoạt hoạt động',
      );
    }

    if (doctor.acceptingNewContracts === false) {
      throw new ConflictException(
        'Bác sĩ hiện đang tạm ngừng tiếp nhận hợp đồng mới do sự cố bất khả kháng. Vui lòng chọn bác sĩ khác',
      );
    }

    const maxCap =
      typeof doctor.maxPanelCapacity === 'number' && doctor.maxPanelCapacity > 0
        ? doctor.maxPanelCapacity
        : DEFAULT_MAX_PANEL_CAPACITY;

    if (activeAndHeldCount >= maxCap) {
      throw new ConflictException(
        `Bác sĩ đã đạt giới hạn tối đa số hộ gia đình phụ trách (${maxCap}/${maxCap}). Vui lòng chọn bác sĩ khác`,
      );
    }

    return { doctor, activeAndHeldCount, maxCap };
  }

  async previewFourPartyDraftPdf(
    actor: AuthenticatedUser,
    dto: CreateMedicalContractDto,
  ): Promise<Buffer> {
    if (!this.pdfRenderer) {
      throw new BadRequestException('Trình kết xuất PDF chưa sẵn sàng');
    }
    return this.repository.transaction(async (session) => {
      let targetFamilyId = actor.familyUnitId || dto.familyId;
      if (!targetFamilyId && actor.role === 'FAMILY_REP') {
        const repFamily = await session.findFamilyByRepresentativeUserId?.(
          actor.id,
        );
        targetFamilyId = repFamily?.id;
      }
      if (!targetFamilyId) {
        throw new BadRequestException(
          'Tài khoản đại diện gia đình chưa liên kết với hộ gia đình',
        );
      }

      const [family, pkg, admin] = await Promise.all([
        session.findFamilyById(targetFamilyId),
        session.findPackage(dto.packageId),
        session.findFirstActiveAdminUser?.() ?? null,
      ]);

      if (!family) {
        throw new NotFoundException('Không tìm thấy thông tin hộ gia đình');
      }
      if (!pkg) {
        throw new NotFoundException('Không tìm thấy gói dịch vụ chăm sóc');
      }

      // Phiên ghép/hàng chờ đã chốt bác sĩ: phải dùng chính bác sĩ đó khi tính giá,
      // nếu không PDF nháp sẽ rơi về hạng CSYT + mức BS và lệch giá hợp đồng thật (BE-P03).
      const matched = dto.matchingSessionId
        ? await session.findMatchingSessionById?.(dto.matchingSessionId)
        : dto.queueRequestId
          ? await session.findMatchingQueueRequestById?.(dto.queueRequestId)
          : null;
      const doctorId =
        dto.doctorId ??
        matched?.matchedDoctorId ??
        matched?.assignedDoctorId ??
        null;
      const doctor = doctorId ? await session.findDoctorById(doctorId) : null;

      const targetFacilityId = doctor?.facilityId ?? dto.facilityId;
      if (!targetFacilityId) {
        throw new BadRequestException(
          'Không xác định được cơ sở y tế phụ trách',
        );
      }
      const facility = await session.findFacilityById(targetFacilityId);
      if (!facility) {
        throw new NotFoundException('Không tìm thấy cơ sở y tế phụ trách');
      }

      const memberCount = Math.max(
        dto.memberCount ?? pkg.includedMembers,
        pkg.includedMembers,
      );

      // Phụ thu theo hạng: cùng quy tắc và cùng hàm tính với lúc tạo hợp đồng thật.
      const tier = await this.resolveContractTierSurcharge(
        doctorId,
        targetFacilityId,
        matched
          ? {
              facilityTier: matched.requestedFacilityTier ?? null,
              doctorGroup: matched.requestedDoctorGroup ?? null,
            }
          : undefined,
      );
      const quotePackage: CarePackage = {
        id: pkg.id,
        code: pkg.lineageCode ?? pkg.packageCode ?? 'FAMIDOC',
        version: pkg.version ?? 1,
        name: pkg.packageName,
        description: pkg.description ?? '',
        durationMonths: pkg.durationMonths,
        priceVnd: moneyToNumber(pkg.basePrice ?? 0),
        includedMembers: pkg.includedMembers,
        maxMembers: pkg.maxMembers ?? 100,
        additionalMemberMonthlyPriceVnd: moneyToNumber(
          pkg.additionalMemberMonthlyPrice ?? 0,
        ),
        quotaPeriod: (pkg.quotaPeriod as QuotaPeriod) ?? QuotaPeriod.PER_TERM,
        videoQuotaPolicy:
          pkg.videoQuotaPolicy === 'CONTRACT' ? 'CONTRACT' : undefined,
        quotas: {
          homeVisits: pkg.periodicVisitsQuota,
          videoConsultations: pkg.telehealthQuota,
        },
        currency: 'VND',
        status: CarePackageStatus.ACTIVE,
        createdAt: pkg.createdAt
          ? new Date(pkg.createdAt).toISOString()
          : new Date().toISOString(),
        updatedAt: pkg.updatedAt
          ? new Date(pkg.updatedAt).toISOString()
          : new Date().toISOString(),
        publishedAt: pkg.publishedAt
          ? new Date(pkg.publishedAt).toISOString()
          : null,
        retiredAt: null,
      };
      const quote = calculateCarePackageQuote(
        quotePackage,
        memberCount,
        tier ? { tierSurcharge: tier } : undefined,
      );
      const basePriceVnd = quote.pricing.basePriceVnd;
      const additionalMemberUnitPriceVnd =
        quote.pricing.additionalMemberTermPriceVnd;
      const additionalMemberTotalVnd =
        quote.pricing.additionalMembersTotalVnd;
      const totalPriceVnd = quote.pricing.totalPriceVnd;

      const previewPatientIds = Array.isArray(dto.patientIds)
        ? dto.patientIds.filter(Boolean)
        : [];
      const previewPatients =
        previewPatientIds.length > 0
          ? await session.findPatientsByIdsAndFamilyId(
              previewPatientIds,
              family.id,
            )
          : [];
      const previewIsProxy = this.inferProxyRegistration(
        previewPatientIds,
        previewPatients,
        null,
      );

      const html = buildDocumensoContractHtml({
        contractNumber: 'BAN-NHAP',
        createdAt: new Date(),
        durationMonths: pkg.durationMonths,
        pkg: {
          packageName: pkg.packageName,
          lineageCode: pkg.packageCode ?? 'FAMIDOC',
          includedMembers: pkg.includedMembers,
          maxMembers: pkg.maxMembers ?? null,
          periodicVisitsQuota: pkg.periodicVisitsQuota,
          telehealthQuota: pkg.telehealthQuota,
          videoQuotaPolicy: pkg.videoQuotaPolicy ?? null,
          homeVisitUnitPrice: pkg.homeVisitUnitPrice ?? null,
          description: pkg.description,
        },
        pricing: {
          basePriceVnd,
          additionalMemberTotalVnd,
          additionalMemberUnitPriceVnd,
          totalPriceVnd,
          tierSurcharge: buildTierSurchargeContractLine(quote),
        },
        memberCount,
        family,
        facility,
        doctor,
        admin,
        additionalTerms: dto.additionalTerms,
        homeVisitAddress: dto.homeVisitAddress,
        careGroupName: dto.careGroupName?.trim() || null,
        isProxyRegistration: previewIsProxy,
        onSiteContactName: dto.onSiteContactName?.trim() || null,
        onSiteContactPhone: dto.onSiteContactPhone?.trim() || null,
        onSiteContactRelation: dto.onSiteContactRelation?.trim() || null,
        beneficiaryMembers: previewPatients
          .filter((p) => Boolean(p.fullName))
          .map((p) => ({
            fullName: p.fullName!,
            relationshipToHead: p.relationshipToHead ?? null,
          })),
        isDraftPreview: true,
      });

      return this.pdfRenderer!.renderPdf(html);
    });
  }

  async acceptClinicalReview(
    actor: AuthenticatedUser,
    contractId: string,
    reviewNote?: string,
  ): Promise<ContractSummary> {
    if (actor.role !== 'DOCTOR') {
      throw new ForbiddenException(
        'Chỉ bác sĩ được phân công phụ trách hợp đồng mới có quyền chấp nhận thẩm định sức khỏe',
      );
    }

    const prep = await this.repository.transaction(async (session) => {
      const contract = await session.findContractForUpdate(contractId);
      if (!contract) {
        throw new NotFoundException('Không tìm thấy hợp đồng y tế');
      }
      if (
        !contract.doctor ||
        (contract.doctor.userId !== actor.id && contract.doctorId !== actor.id)
      ) {
        throw new ForbiddenException(
          'Bạn không phải bác sĩ được phân công phụ trách hợp đồng này',
        );
      }
      if (
        (contract.doctor as { onboardingStatus?: string }).onboardingStatus &&
        (contract.doctor as { onboardingStatus?: string }).onboardingStatus !==
          'ACTIVE'
      ) {
        throw new ConflictException(
          'Tài khoản bác sĩ không còn ở trạng thái hoạt động (ACTIVE)',
        );
      }
      const doctorUserStatus = (
        contract.doctor as { user?: { status?: string } | null }
      ).user?.status;
      if (doctorUserStatus && doctorUserStatus !== 'ACTIVE') {
        throw new ConflictException(
          'Tài khoản người dùng của bác sĩ hiện đang bị khóa hoặc tạm ngưng hoạt động',
        );
      }
      if (
        (contract.doctor as { acceptingNewContracts?: boolean })
          .acceptingNewContracts === false
      ) {
        throw new ConflictException(
          'Bác sĩ hiện đang tạm ngừng tiếp nhận hợp đồng mới',
        );
      }
      if (contract.contractStatus !== 'PENDING_DOCTOR_REVIEW') {
        throw new ConflictException(
          'Chỉ có thể chấp nhận tiếp nhận cho hợp đồng đang ở trạng thái chờ bác sĩ thẩm định',
        );
      }
      const approvalDeadlineAt = (
        contract as { approvalDeadlineAt?: Date | null }
      ).approvalDeadlineAt;
      if (approvalDeadlineAt && approvalDeadlineAt.getTime() <= Date.now()) {
        throw new ConflictException(
          'Yêu cầu thẩm định này đã quá hạn 24 giờ và không thể chấp nhận',
        );
      }

      if (!this.isDocumensoConfigured()) {
        return {
          contractNumber: contract.contractNumber,
          contractInput: null,
          recipients: null,
        };
      }

      const parties = await this.loadContractParties(session, contract);
      const snapshotPricing = (contract.billingSnapshot as {
        pricing?: {
          facilityTier?: string | null;
          facilityTierLabel?: string | null;
          doctorGroupLabel?: string | null;
        };
      } | null)?.pricing;
      const labelMaps = snapshotPricing?.facilityTier
        ? await this.resolveSnapshotTierLabelMaps(snapshotPricing)
        : undefined;
      const contractInput = this.buildContractInputFromContract(
        contract,
        parties,
        labelMaps,
      );
      this.assertRealPartyDataIfStrict(contractInput);
      const recipients = this.buildDocumensoRecipients({
        ...parties,
        familyId: contract.familyId,
        facilityId: contract.facilityId,
      });

      return {
        contractNumber: contract.contractNumber,
        contractInput,
        recipients,
      };
    });

    const documensoEnvelope =
      prep.contractInput && prep.recipients && this.documensoClient
        ? await this.provisionDocumensoEnvelope(
            prep.contractNumber,
            prep.contractInput,
            prep.recipients,
          )
        : null;

    const trimmedNote = reviewNote?.trim() || null;

    try {
      const updated = await this.repository.transaction(async (session) => {
        const locked = await session.findContractForUpdate(contractId);
        if (!locked) {
          throw new NotFoundException('Không tìm thấy hợp đồng y tế');
        }
        if (
          !locked.doctor ||
          (locked.doctor.userId !== actor.id && locked.doctorId !== actor.id)
        ) {
          throw new ForbiddenException(
            'Bạn không phải bác sĩ được phân công phụ trách hợp đồng này',
          );
        }
        if (
          (locked.doctor as { onboardingStatus?: string }).onboardingStatus &&
          (locked.doctor as { onboardingStatus?: string }).onboardingStatus !==
            'ACTIVE'
        ) {
          throw new ConflictException(
            'Tài khoản bác sĩ không còn ở trạng thái hoạt động (ACTIVE)',
          );
        }
        const lockedDoctorUserStatus = (
          locked.doctor as { user?: { status?: string } | null }
        ).user?.status;
        if (lockedDoctorUserStatus && lockedDoctorUserStatus !== 'ACTIVE') {
          throw new ConflictException(
            'Tài khoản người dùng của bác sĩ hiện đang bị khóa hoặc tạm ngưng hoạt động',
          );
        }
        if (
          (locked.doctor as { acceptingNewContracts?: boolean })
            .acceptingNewContracts === false
        ) {
          throw new ConflictException(
            'Bác sĩ hiện đang tạm ngừng tiếp nhận hợp đồng mới',
          );
        }
        if (locked.contractStatus !== 'PENDING_DOCTOR_REVIEW') {
          throw new ConflictException(
            'Hợp đồng không còn ở trạng thái chờ bác sĩ thẩm định',
          );
        }
        const lockedDeadline = (
          locked as { approvalDeadlineAt?: Date | null }
        ).approvalDeadlineAt;
        if (lockedDeadline && lockedDeadline.getTime() <= Date.now()) {
          throw new ConflictException(
            'Yêu cầu thẩm định này đã quá hạn 24 giờ và không thể chấp nhận',
          );
        }

        const now = new Date();
        const signingDeadlineAt = new Date(now.getTime() + 24 * 3_600_000);
        let saved: ChangeContract;
        if (session.acceptClinicalReviewUpdate) {
          saved = await session.acceptClinicalReviewUpdate(contractId, {
            doctorReviewedAt: now,
            doctorReviewNote: trimmedNote,
            signingDeadlineAt,
            holdExpiresAt: signingDeadlineAt,
            documensoEnvelopeId: documensoEnvelope?.envelopeId ?? null,
            documensoItemId: documensoEnvelope?.envelopeItemId ?? null,
          });
        } else {
          await session.updateContractStatus(contractId, 'PENDING_APPROVAL');
          saved = {
            ...locked,
            contractStatus: 'PENDING_APPROVAL',
            doctorReviewedAt: now,
            doctorReviewNote: trimmedNote,
            signingDeadlineAt,
            holdExpiresAt: signingDeadlineAt,
            documensoEnvelopeId: documensoEnvelope?.envelopeId ?? null,
            documensoItemId: documensoEnvelope?.envelopeItemId ?? null,
          } as ChangeContract;
        }

        if (documensoEnvelope) {
          await this.saveDocumensoSignersForContract(
            session,
            contractId,
            documensoEnvelope.signers,
          );
        }

        const tx = session.getTx?.();
        if (tx && this.slotLedger?.extendContractHolds) {
          await this.slotLedger.extendContractHolds(
            tx,
            contractId,
            signingDeadlineAt,
          );
        }

        if (tx?.notification?.create) {
          const repUserId = locked.familyUnit?.representativeUserId;
          if (repUserId) {
            await tx.notification.create({
              data: {
                userId: repUserId,
                title: 'Bác sĩ đã chấp nhận tiếp nhận hồ sơ sức khỏe',
                content: `Bác sĩ ${locked.doctor?.doctorName || 'phụ trách'} đã thẩm định và đồng ý tiếp nhận hợp đồng ${locked.contractNumber}. Mời bạn vào ký hợp đồng điện tử 4 bên trong vòng 24 giờ.`,
                type: 'CONTRACT_CLINICAL_REVIEW_ACCEPTED',
                referenceId: contractId,
              },
            });
          }
        }

        await session.recordChange(
          actor.id,
          saved,
          'ACCEPT_CLINICAL_REVIEW',
          contractId,
          { skipNotification: true },
        );
        return saved;
      });

      // Bảo mật: không trả signingToken / signingUrl của FAMILY_REP cho bác sĩ;
      // mỗi bên tự lấy phiên ký riêng qua GET /api/v1/contracts/medical/:id/signing-session.
      return {
        ...this.toContractSummary(updated),
        documensoEnvelopeId: documensoEnvelope?.envelopeId ?? null,
        documensoItemId: documensoEnvelope?.envelopeItemId ?? null,
        signingToken: null,
        signingUrl: null,
      };
    } catch (error) {
      await this.deleteEnvelopeSafely(documensoEnvelope?.envelopeId);
      throw error;
    }
  }

  async rejectEscrowContract(
    actor: AuthenticatedUser,
    contractId: string,
    reason: string,
  ) {
    const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
    if (!trimmedReason) {
      throw new BadRequestException('Vui lòng nhập lý do từ chối hợp đồng');
    }
    if (trimmedReason.length > 1000) {
      throw new BadRequestException(
        'Lý do từ chối hợp đồng không được vượt quá 1000 ký tự',
      );
    }

    const assertRejectPermission = (contract: any) => {
      if (actor.role === 'ADMIN') return;
      if (actor.role === 'DOCTOR') {
        const docUserId = contract.doctor?.userId;
        if (docUserId !== actor.id && contract.doctorId !== actor.id) {
          throw new ForbiddenException(
            'Bạn không phải bác sĩ được phân công phụ trách hợp đồng này',
          );
        }
        return;
      }
      if (actor.role === 'HEALTHCARE_FACILITY') {
        const facUserId = contract.facility?.userId;
        if (facUserId !== actor.id && contract.facilityId !== actor.id) {
          throw new ForbiddenException(
            'Bạn không có quyền từ chối hợp đồng của cơ sở y tế khác',
          );
        }
        return;
      }
      throw new ForbiddenException('Bạn không có quyền từ chối hợp đồng này');
    };

    const allowedRejectStatuses = [
      'PENDING_DOCTOR_REVIEW',
      'PAID_PENDING_APPROVAL',
    ];

    if (typeof this.repository?.transaction === 'function') {
      let envelopeToDelete: string | null = null;
      const updated = await this.repository.transaction(async (session) => {
        const contract = await session.findContractForUpdate(contractId);
        if (!contract) {
          throw new NotFoundException('Không tìm thấy hợp đồng');
        }
        assertRejectPermission(contract);
        if (!allowedRejectStatuses.includes(contract.contractStatus)) {
          throw new ConflictException(
            'Chỉ có thể từ chối hợp đồng đang ở trạng thái chờ thẩm định hoặc chờ phê duyệt',
          );
        }
        const approvalDeadlineAt = (
          contract as { approvalDeadlineAt?: Date | null }
        ).approvalDeadlineAt;
        if (
          contract.contractStatus === 'PENDING_DOCTOR_REVIEW' &&
          approvalDeadlineAt &&
          approvalDeadlineAt.getTime() <= Date.now()
        ) {
          throw new ConflictException(
            'Yêu cầu thẩm định này đã quá hạn 24 giờ và không thể từ chối',
          );
        }
        envelopeToDelete =
          (contract as { documensoEnvelopeId?: string | null })
            .documensoEnvelopeId ?? null;

        let saved: ChangeContract;
        if (session.rejectClinicalReviewUpdate) {
          saved = await session.rejectClinicalReviewUpdate(
            contractId,
            trimmedReason,
          );
        } else {
          await session.updateContractStatus(
            contractId,
            'APPROVAL_REJECTED',
            trimmedReason,
          );
          saved = {
            ...contract,
            contractStatus: 'APPROVAL_REJECTED',
            rejectionReason: trimmedReason,
          } as ChangeContract;
        }

        const tx = session.getTx?.();
        if (tx && this.slotLedger?.releaseContractHolds) {
          await this.slotLedger.releaseContractHolds(tx, contractId);
        }

        if (tx?.notification?.create) {
          const targets = new Set<string>();
          if (contract.familyUnit?.representativeUserId) {
            targets.add(contract.familyUnit.representativeUserId);
          }
          if (
            contract.facility?.userId &&
            contract.facility.userId !== actor.id
          ) {
            targets.add(contract.facility.userId);
          }
          if (
            contract.doctor?.userId &&
            contract.doctor.userId !== actor.id
          ) {
            targets.add(contract.doctor.userId);
          }
          for (const targetUserId of targets) {
            await tx.notification.create({
              data: {
                userId: targetUserId,
                title: 'Yêu cầu tiếp nhận hợp đồng đã bị từ chối',
                content: `Hợp đồng ${contract.contractNumber} không thể tiếp nhận với lý do: ${trimmedReason}`,
                type: 'CONTRACT_APPROVAL_REJECTED',
                referenceId: contractId,
              },
            });
          }
        }

        await session.recordChange(
          actor.id,
          saved,
          'REJECT_MEDICAL_CONTRACT',
          contractId,
          { skipNotification: true },
        );
        return saved;
      });

      await this.deleteEnvelopeSafely(envelopeToDelete);
      return updated;
    }

    const prismaClient = (this.repository as any).prisma;
    const contract = await prismaClient.medicalContract.findUnique({
      where: { id: contractId },
      include: {
        doctor: { select: { userId: true } },
        facility: { select: { userId: true } },
      },
    });
    if (!contract) {
      throw new NotFoundException('Không tìm thấy hợp đồng');
    }
    if (contract.doctor || contract.facility || actor.role !== 'ADMIN') {
      assertRejectPermission(contract);
    }
    if (!allowedRejectStatuses.includes(contract.contractStatus)) {
      throw new ConflictException(
        'Chỉ có thể từ chối hợp đồng đang ở trạng thái chờ thẩm định hoặc chờ phê duyệt',
      );
    }
    const fallbackDeadline = (
      contract as { approvalDeadlineAt?: Date | null }
    ).approvalDeadlineAt;
    if (
      contract.contractStatus === 'PENDING_DOCTOR_REVIEW' &&
      fallbackDeadline &&
      fallbackDeadline.getTime() <= Date.now()
    ) {
      throw new ConflictException(
        'Yêu cầu thẩm định này đã quá hạn 24 giờ và không thể từ chối',
      );
    }
    const updated = await prismaClient.medicalContract.update({
      where: { id: contractId },
      data: {
        contractStatus: 'APPROVAL_REJECTED',
        rejectionReason: trimmedReason,
        holdExpiresAt: null,
      },
    });
    if (contract.documensoEnvelopeId && this.documensoClient) {
      await this.documensoClient
        .deleteEnvelope(contract.documensoEnvelopeId)
        .catch(() => undefined);
    }
    return updated;
  }

  async replaceDoctorWithCredit(
    actor: AuthenticatedUser,
    sourceContractId: string,
    doctorId: string,
  ): Promise<ContractSummary> {
    const trimmedDoctorId = typeof doctorId === 'string' ? doctorId.trim() : '';
    if (!trimmedDoctorId) {
      throw new BadRequestException('Vui lòng chọn bác sĩ thay thế');
    }
    const prismaClient = (this.repository as any).prisma;
    const source = await prismaClient.medicalContract.findUnique({
      where: { id: sourceContractId },
      include: {
        creditTransferTarget: true,
        refundRequest: true,
        familyUnit: { select: { representativeUserId: true } },
        invoices: {
          where: { paymentStatus: 'PAID' },
          select: { id: true },
          take: 1,
        },
        members: { select: { patientId: true } },
      },
    });
    if (!source) {
      throw new NotFoundException('Không tìm thấy hợp đồng nguồn');
    }
    if (actor.role !== 'ADMIN') {
      const ownsContract =
        source.familyUnit?.representativeUserId === actor.id ||
        (Boolean(actor.familyUnitId) && source.familyId === actor.familyUnitId);
      if (!ownsContract) {
        throw new ForbiddenException(
          'Bạn không có quyền thao tác đổi bác sĩ bảo lưu trên hợp đồng của hộ gia đình khác',
        );
      }
    }
    if (
      source.contractStatus !== 'APPROVAL_REJECTED' &&
      source.contractStatus !== 'APPROVAL_EXPIRED'
    ) {
      throw new ConflictException(
        'Chỉ được đổi bác sĩ bảo lưu tiền cho hợp đồng bị từ chối hoặc quá hạn 24h',
      );
    }
    const hasPaidInvoice =
      Array.isArray(source.invoices) && source.invoices.length > 0;
    if (!hasPaidInvoice) {
      throw new ConflictException(
        'Hợp đồng nguồn chưa được thanh toán nên không có khoản tiền tạm giữ để bảo lưu. Vui lòng tạo hợp đồng mới trực tiếp với bác sĩ khác.',
      );
    }
    if (source.creditTransferTarget || source.refundRequest) {
      throw new ConflictException(
        'Khoản tiền tạm giữ của hợp đồng này đã được sử dụng hoặc đang hoàn trả',
      );
    }
    if (source.doctorId && trimmedDoctorId === source.doctorId) {
      throw new BadRequestException(
        'Vui lòng chọn bác sĩ thay thế khác với bác sĩ của hợp đồng nguồn',
      );
    }

    const sourceSnapshot = source.initialHealthSnapshot as any;
    const sourcePatientIds = Array.isArray(source.members)
      ? source.members.map((m: any) => m.patientId).filter(Boolean)
      : [];

    const created = await this.createInitialMedicalContract(
      actor,
      {
        familyId: source.familyId,
        packageId: source.packageId,
        doctorId: trimmedDoctorId,
        memberCount: source.memberCount,
        patientIds: sourcePatientIds,
        memberHealthDeclarations: Array.isArray(sourceSnapshot?.members)
          ? sourceSnapshot.members.map((m: any) => ({
              patientId: m.patientId,
              noKnownChronicConditions: Boolean(m.noKnownChronicConditions),
              noKnownAllergies: Boolean(m.noKnownAllergies),
            }))
          : undefined,
        householdHealthScreening: sourceSnapshot?.householdScreening
          ? {
              specialConditions:
                sourceSnapshot.householdScreening.specialConditions ?? [],
              careGoals: sourceSnapshot.householdScreening.careGoals ?? undefined,
              additionalNotes:
                sourceSnapshot.householdScreening.additionalNotes ?? undefined,
              ageGroups: sourceSnapshot.householdScreening.ageGroups ?? [],
              careCategories:
                sourceSnapshot.householdScreening.careCategories ?? [],
            }
          : undefined,
        homeVisitAddress:
          source.homeVisitAddress ?? 'Theo địa chỉ hộ gia đình đã đăng ký',
        careGroupName: (source as any).careGroupName ?? undefined,
        onSiteContactName: (source as any).onSiteContactName ?? undefined,
        onSiteContactPhone: (source as any).onSiteContactPhone ?? undefined,
        onSiteContactRelation: (source as any).onSiteContactRelation ?? undefined,
        additionalTerms: source.additionalTerms ?? undefined,
      },
      { usesExistingCredit: true },
    );

    try {
      const linkCredit = async (tx: any) => {
        if (typeof tx.$queryRaw === 'function') {
          await tx.$queryRaw`SELECT id FROM medical_contracts WHERE id=${source.id}::uuid FOR UPDATE`;
        }
        const refreshed = await tx.medicalContract.findUnique({
          where: { id: source.id },
          include: { creditTransferTarget: true, refundRequest: true },
        });
        if (refreshed?.creditTransferTarget || refreshed?.refundRequest) {
          throw new ConflictException(
            'Khoản tiền tạm giữ của hợp đồng này đã được sử dụng hoặc đang hoàn trả',
          );
        }
        await tx.medicalContract.update({
          where: { id: created.id },
          data: { creditSourceContractId: source.id },
        });
      };

      if (typeof prismaClient.$transaction === 'function') {
        await prismaClient.$transaction(linkCredit);
      } else {
        await linkCredit(prismaClient);
      }
    } catch (error) {
      // Dọn hợp đồng mới tạo nếu tranh chấp credit source (double-spend race)
      await prismaClient.medicalContract
        ?.update?.({
          where: { id: created.id },
          data: {
            contractStatus: 'CANCELLED',
            holdExpiresAt: null,
            terminationReason: 'Hủy tự động do xung đột bảo lưu tiền tạm giữ',
          },
        })
        ?.catch?.(() => undefined);
      if (error instanceof ConflictException) {
        throw error;
      }
      if ((error as { code?: string })?.code === 'P2002') {
        throw new ConflictException(
          'Khoản tiền tạm giữ của hợp đồng này đã được sử dụng hoặc đang hoàn trả',
        );
      }
      throw error;
    }

    return {
      ...created,
      creditSourceContractId: source.id,
    } as ContractSummary;
  }

  async createRefundRequest(
    actor: AuthenticatedUser,
    contractId: string,
    payload: { bankName: string; accountNumber: string; accountHolder: string },
  ) {
    const bankName =
      typeof payload?.bankName === 'string' ? payload.bankName.trim() : '';
    const accountNumber =
      typeof payload?.accountNumber === 'string'
        ? payload.accountNumber.trim()
        : '';
    const accountHolder =
      typeof payload?.accountHolder === 'string'
        ? payload.accountHolder.trim()
        : '';
    if (!bankName || !accountNumber || !accountHolder) {
      throw new BadRequestException(
        'Vui lòng nhập đầy đủ ngân hàng, số tài khoản và tên chủ tài khoản',
      );
    }

    const prismaClient = (this.repository as any).prisma;
    return prismaClient.$transaction(async (tx: any) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM medical_contracts WHERE id=${contractId}::uuid FOR UPDATE`;
      }
      const source = await tx.medicalContract.findUnique({
        where: { id: contractId },
        include: {
          creditTransferTarget: true,
          refundRequest: true,
          familyUnit: { select: { representativeUserId: true } },
          invoices: {
            where: { paymentStatus: 'PAID' },
            select: { id: true },
            take: 1,
          },
        },
      });
      if (!source) {
        throw new NotFoundException('Không tìm thấy hợp đồng');
      }
      if (actor.role !== 'ADMIN') {
        const ownsContract =
          source.familyUnit?.representativeUserId === actor.id ||
          (Boolean(actor.familyUnitId) &&
            source.familyId === actor.familyUnitId);
        if (!ownsContract) {
          throw new ForbiddenException(
            'Bạn không có quyền gửi yêu cầu hoàn tiền cho hợp đồng của hộ gia đình khác',
          );
        }
      }
      const canRefundCancelledRenewal =
        source.contractStatus === 'CANCELLED' && source.upgradedFromId !== null;
      if (
        source.contractStatus !== 'APPROVAL_REJECTED' &&
        source.contractStatus !== 'APPROVAL_EXPIRED' &&
        !canRefundCancelledRenewal
      ) {
        throw new ConflictException(
          'Chỉ có thể yêu cầu hoàn tiền cho hợp đồng bị từ chối, quá hạn 24h hoặc kỳ gia hạn bị hủy theo hợp đồng gốc',
        );
      }
      const hasPaidInvoice =
        Array.isArray(source.invoices) && source.invoices.length > 0;
      if (!hasPaidInvoice) {
        throw new ConflictException(
          'Hợp đồng chưa có giao dịch thanh toán thành công nên không thuộc diện hoàn tiền',
        );
      }
      if (source.creditTransferTarget || source.refundRequest) {
        throw new ConflictException(
          'Khoản tiền tạm giữ của hợp đồng này đã được sử dụng hoặc đã gửi yêu cầu hoàn tiền',
        );
      }
      const refundCode = `RF-${Date.now().toString().slice(-8)}`;
      return tx.contractRefundRequest.create({
        data: {
          refundCode,
          contractId: source.id,
          amountVnd: source.totalAmount,
          bankName,
          accountNumber,
          accountHolder: accountHolder.toUpperCase(),
          status: 'PENDING',
        },
      });
    });
  }

  async getRefundRequest(actor: AuthenticatedUser, contractId: string) {
    const prismaClient = (this.repository as any).prisma;
    const refund = await prismaClient.contractRefundRequest.findUnique({
      where: { contractId },
      include: {
        contract: {
          select: {
            familyId: true,
            familyUnit: { select: { representativeUserId: true } },
          },
        },
      },
    });
    if (!refund) {
      throw new NotFoundException('Chưa có yêu cầu hoàn tiền cho hợp đồng này');
    }
    if (actor.role !== 'ADMIN') {
      const ownsContract =
        refund.contract?.familyUnit?.representativeUserId === actor.id ||
        (Boolean(actor.familyUnitId) &&
          refund.contract?.familyId === actor.familyUnitId);
      if (!ownsContract) {
        throw new ForbiddenException(
          'Bạn không có quyền xem yêu cầu hoàn tiền của hộ gia đình khác',
        );
      }
    }
    const { contract: _ignoredContract, ...rest } = refund;
    return rest;
  }

  async expireOverdueEscrowApprovals(): Promise<number> {
    const prismaClient = (this.repository as any).prisma;
    if (!prismaClient?.medicalContract?.findMany) return 0;

    const now = new Date();
    const overdueContracts = await prismaClient.medicalContract.findMany({
      where: {
        contractStatus: 'PAID_PENDING_APPROVAL',
        platformSignRetryPending: false,
        approvalDeadlineAt: { lte: now },
      },
      select: { id: true, documensoEnvelopeId: true },
    });

    let expiredCount = 0;
    for (const item of overdueContracts) {
      const updated = await prismaClient.medicalContract.updateMany({
        where: {
          id: item.id,
          contractStatus: 'PAID_PENDING_APPROVAL',
          platformSignRetryPending: false,
        },
        data: {
          contractStatus: 'APPROVAL_EXPIRED',
          rejectionReason:
            'Hồ sơ đã quá thời hạn phản hồi 24 giờ từ Cơ sở y tế / Bác sĩ.',
        },
      });
      if (updated.count > 0) {
        expiredCount += 1;
        if (item.documensoEnvelopeId && this.documensoClient) {
          await this.documensoClient
            .deleteEnvelope(item.documensoEnvelopeId)
            .catch(() => undefined);
        }
      }
    }
    if (expiredCount > 0) {
      this.logger.log(
        `Đã tự động hết hạn ${expiredCount} hợp đồng quá SLA 24 giờ.`,
      );
    }
    return expiredCount;
  }

  private async resolveInitialContractTargetFamilyId(
    session: ContractsSession,
    actor: AuthenticatedUser,
    dto: CreateMedicalContractDto,
  ): Promise<string> {
    let targetFamilyId = dto.familyId;
    if (actor.role === 'FAMILY_REP') {
      targetFamilyId = actor.familyUnitId || dto.familyId;
      if (!targetFamilyId) {
        const repFamily = await session.findFamilyByRepresentativeUserId?.(
          actor.id,
        );
        targetFamilyId = repFamily?.id;
      }
      if (!targetFamilyId) {
        throw new BadRequestException(
          'Tài khoản đại diện gia đình chưa liên kết với hộ gia đình',
        );
      }
      return targetFamilyId;
    }
    if (actor.role === 'ADMIN') {
      if (!targetFamilyId) {
        throw new BadRequestException(
          'Vui lòng chỉ định hộ gia đình (familyId)',
        );
      }
      return targetFamilyId;
    }
    throw new ForbiddenException(
      'Chỉ Đại diện gia đình hoặc Quản trị viên mới có quyền tạo hợp đồng',
    );
  }

  /**
   * Phụ thu theo hạng cho hợp đồng mới (luôn tính lại ở backend):
   * - Qua ghép bác sĩ: theo hạng gia đình đã chọn; bác sĩ được ghép phải đạt hạng đó.
   * - Gia đình chọn thẳng bác sĩ: theo hạng thực tế của bác sĩ và CSYT.
   * - Chỉ chỉ định CSYT: theo hạng CSYT, trình độ mức cơ bản.
   */
  private async resolveContractTierSurcharge(
    doctorId: string | null,
    facilityId: string,
    requested?: {
      facilityTier: FacilityTier | null;
      doctorGroup: DoctorPriceGroup | null;
    },
  ): Promise<TierSurchargeSelection | undefined> {
    if (!this.pricingPolicy) return undefined;
    const policy = await this.pricingPolicy.getActive();
    if (doctorId) {
      const profile = await this.pricingPolicy.doctorPricingProfile(doctorId);
      if (!profile) {
        throw new NotFoundException('Không tìm thấy bác sĩ để tính giá');
      }
      // Phiên ghép cũ không chọn hạng → tính theo hạng thực tế của bác sĩ như chọn trực tiếp.
      if (requested && (requested.facilityTier || requested.doctorGroup)) {
        this.pricingPolicy.assertMeetsRequest(profile, requested);
        return this.pricingPolicy.resolve(
          policy,
          requested.facilityTier ?? FacilityTier.STANDARD_CLINIC,
          requested.doctorGroup ?? DoctorPriceGroup.BASIC,
        );
      }
      return this.pricingPolicy.resolve(
        policy,
        profile.facilityTier,
        profile.doctorGroup,
      );
    }
    const facilityTier =
      await this.pricingPolicy.facilityEffectiveTier(facilityId);
    return this.pricingPolicy.resolve(
      policy,
      facilityTier,
      DoctorPriceGroup.BASIC,
    );
  }

  /**
   * BE-P02: đổi bác sĩ phụ trách không được âm thầm đổi giá.
   * Tính lại giá theo hạng có hiệu lực của bác sĩ mới trên đúng gói và số người đã chốt;
   * bác sĩ không đạt hạng đã chọn hoặc giá khác giá hợp đồng → chặn, yêu cầu báo giá lại.
   */
  private async assertDoctorAssignmentKeepsContractPrice(
    contract: ChangeContract,
    doctorId: string,
  ): Promise<void> {
    if (!this.pricingPolicy) return;
    const snapshot = (contract.billingSnapshot ?? {}) as {
      members?: { requestedCount?: number };
      pricing?: {
        facilityTier?: FacilityTier | null;
        doctorGroup?: DoctorPriceGroup | null;
      };
    };
    const requestedTiers = {
      facilityTier: snapshot.pricing?.facilityTier ?? null,
      doctorGroup: snapshot.pricing?.doctorGroup ?? null,
    };
    // Hợp đồng cũ không lưu hạng đã chốt → không có cơ sở so giá, giữ hành vi cũ.
    if (!requestedTiers.facilityTier && !requestedTiers.doctorGroup) return;

    const profile = await this.pricingPolicy.doctorPricingProfile(doctorId);
    if (!profile) {
      throw new NotFoundException('Không tìm thấy bác sĩ để tính giá');
    }

    try {
      this.pricingPolicy.assertMeetsRequest(profile, requestedTiers);
    } catch (error) {
      throw new BaseApiException({
        errorCode: ContractErrorCode.CONTRACT_PRICE_CHANGE_REQUIRES_REQUOTE,
        status: HttpStatus.CONFLICT,
        message:
          'Bác sĩ mới không đạt hạng CSYT/trình độ đã chốt trong hợp đồng. Vui lòng báo giá lại trước khi đổi bác sĩ phụ trách.',
        conditions: (error as BaseApiException).conditions,
      });
    }

    const pkg = contract.servicePackage;
    if (!pkg) return;
    const memberCount =
      snapshot.members?.requestedCount ?? Number(contract.memberCount ?? 0);
    if (!Number.isSafeInteger(memberCount) || memberCount < 1) return;

    const policy = await this.pricingPolicy.getActive();
    const tierSurcharge = this.pricingPolicy.resolve(
      policy,
      profile.facilityTier,
      profile.doctorGroup,
    );
    const quote = calculateCarePackageQuote(
      {
        id: pkg.id,
        code: pkg.lineageCode,
        version: pkg.version,
        name: pkg.packageName,
        description: pkg.description,
        durationMonths: pkg.durationMonths,
        priceVnd: moneyToNumber(pkg.basePrice),
        includedMembers: pkg.includedMembers,
        maxMembers: pkg.maxMembers,
        additionalMemberMonthlyPriceVnd: moneyToNumber(
          pkg.additionalMemberMonthlyPrice,
        ),
        quotaPeriod: pkg.quotaPeriod as QuotaPeriod,
        videoQuotaPolicy:
          pkg.videoQuotaPolicy === 'CONTRACT' ? 'CONTRACT' : undefined,
        quotas: {
          homeVisits: pkg.periodicVisitsQuota,
          videoConsultations: pkg.telehealthQuota,
        },
        currency: 'VND',
        status: CarePackageStatus.ACTIVE,
        createdAt: pkg.createdAt.toISOString(),
        updatedAt: pkg.updatedAt.toISOString(),
        publishedAt: pkg.publishedAt?.toISOString() ?? null,
        retiredAt: null,
      },
      memberCount,
      { tierSurcharge },
    );

    if (quote.pricing.totalPriceVnd !== Number(contract.totalAmount)) {
      throw new BaseApiException({
        errorCode: ContractErrorCode.CONTRACT_PRICE_CHANGE_REQUIRES_REQUOTE,
        status: HttpStatus.CONFLICT,
        message:
          'Đổi bác sĩ phụ trách sẽ làm thay đổi giá đã chốt của hợp đồng. Vui lòng báo giá lại trước khi phân công bác sĩ mới.',
        conditions: [
          {
            code: 'CONTRACT_PRICE_CHANGED',
            condition: 'Tổng giá sau khi đổi bác sĩ phải bằng giá đã chốt',
            message: `Giá tính lại là ${quote.pricing.totalPriceVnd} VNĐ, khác giá hợp đồng ${Number(contract.totalAmount)} VNĐ.`,
          },
        ],
      });
    }
  }

  private async resolveInitialContractMatchingSelection(
    session: ContractsSession,
    actor: AuthenticatedUser,
    dto: CreateMedicalContractDto,
    targetFamilyId: string,
  ): Promise<{
    effectivePackageId: string;
    effectiveDoctorId?: string;
    /** Hạng gia đình đã chọn khi ghép bác sĩ (đã tính vào giá). */
    requestedTiers?: {
      facilityTier: FacilityTier | null;
      doctorGroup: DoctorPriceGroup | null;
    };
  }> {
    let effectivePackageId = dto.packageId;
    let effectiveDoctorId = dto.doctorId;
    let requestedTiers:
      | { facilityTier: FacilityTier | null; doctorGroup: DoctorPriceGroup | null }
      | undefined;

    if (dto.matchingSessionId) {
      const matchingSession = await session.findMatchingSessionById?.(
        dto.matchingSessionId,
      );
      if (!matchingSession) {
        throw new NotFoundException('Không tìm thấy phiên gợi ý bác sĩ');
      }
      if (
        matchingSession.userId &&
        actor.role !== 'ADMIN' &&
        matchingSession.userId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền sử dụng phiên gợi ý bác sĩ này',
        );
      }
      if (matchingSession.status !== 'MATCHED') {
        throw new ConflictException(
          'Phiên gợi ý bác sĩ đã được xác nhận hoặc không còn hiệu lực',
        );
      }
      if (
        matchingSession.expiresAt &&
        new Date(matchingSession.expiresAt) <= new Date()
      ) {
        throw new ConflictException('Phiên gợi ý bác sĩ đã hết hạn');
      }
      const candidateDoctorIds =
        PricingPolicyService.extractMatchingCandidateDoctorIds(matchingSession);
      if (!matchingSession.matchedDoctorId && candidateDoctorIds.length === 0) {
        throw new ConflictException(
          'Phiên gợi ý chưa có bác sĩ phù hợp để xác nhận',
        );
      }
      if (dto.packageId && dto.packageId !== matchingSession.packageId) {
        throw new BadRequestException(
          'Gói dịch vụ không khớp với phiên gợi ý bác sĩ',
        );
      }
      if (dto.doctorId && !candidateDoctorIds.includes(dto.doctorId)) {
        throw new BadRequestException(
          'Bác sĩ không khớp với kết quả phiên gợi ý bác sĩ',
        );
      }
      effectivePackageId = matchingSession.packageId;
      effectiveDoctorId =
        dto.doctorId ??
        matchingSession.matchedDoctorId ??
        candidateDoctorIds[0];
      requestedTiers = {
        facilityTier: matchingSession.requestedFacilityTier ?? null,
        doctorGroup: matchingSession.requestedDoctorGroup ?? null,
      };
    }

    if (dto.queueRequestId) {
      const queueRequest = await session.findMatchingQueueRequestById?.(
        dto.queueRequestId,
      );
      if (!queueRequest) {
        throw new NotFoundException('Không tìm thấy yêu cầu hàng chờ');
      }
      if (
        actor.role !== 'ADMIN' &&
        ((queueRequest.userId && queueRequest.userId !== actor.id) ||
          (queueRequest.familyId && queueRequest.familyId !== targetFamilyId))
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền xác nhận yêu cầu hàng chờ này',
        );
      }
      if (
        queueRequest.status !== 'ASSIGNED' ||
        !queueRequest.assignedDoctorId
      ) {
        throw new ConflictException(
          'Yêu cầu hàng chờ chưa được Quản trị viên gán bác sĩ hoặc đã xử lý',
        );
      }
      if (dto.packageId && dto.packageId !== queueRequest.packageId) {
        throw new BadRequestException(
          'Gói dịch vụ không khớp với yêu cầu hàng chờ',
        );
      }
      if (dto.doctorId && dto.doctorId !== queueRequest.assignedDoctorId) {
        throw new BadRequestException(
          'Bác sĩ không khớp với bác sĩ đã được phân công trong hàng chờ',
        );
      }
      effectivePackageId = queueRequest.packageId;
      effectiveDoctorId = queueRequest.assignedDoctorId;
      requestedTiers = {
        facilityTier: queueRequest.requestedFacilityTier ?? null,
        doctorGroup: queueRequest.requestedDoctorGroup ?? null,
      };
    }

    return { effectivePackageId, effectiveDoctorId, requestedTiers };
  }

  private buildClinicalAlerts(params: {
    members: Array<{
      fullName: string;
      ageGroup: string;
      chronicConditions: Array<{ conditionName: string }>;
      allergies: Array<{ allergenName: string; severity: string }>;
    }>;
    specialConditions: string[];
  }): string[] {
    const alerts: string[] = [];
    for (const member of params.members) {
      for (const allergy of member.allergies) {
        if (allergy.severity === 'LIFE_THREATENING_ANAPHYLAXIS') {
          alerts.push(
            `Dị ứng nặng / Nguy cơ sốc phản vệ: ${member.fullName} (${allergy.allergenName})`,
          );
        }
      }
      if (
        member.ageGroup === 'ELDERLY' &&
        member.chronicConditions.length >= 2
      ) {
        alerts.push(
          `Người cao tuổi có nhiều bệnh nền (${member.chronicConditions.length} bệnh): ${member.fullName}`,
        );
      }
    }

    const specialLabels: Record<string, string> = {
      BEDRIDDEN: 'Có thành viên nằm tại chỗ / cần chăm sóc phụ thuộc',
      PALLIATIVE_CARE: 'Có nhu cầu chăm sóc giảm nhẹ / bệnh nặng giai đoạn tiến triển',
      ACTIVE_CANCER_DIALYSIS: 'Đang điều trị ung thư / chạy thận nhân tạo',
      HIGH_RISK_PREGNANCY: 'Phụ nữ mang thai nguy cơ cao',
      MEDICAL_DEVICE_SUPPORT: 'Cần hỗ trợ thiết bị y tế tại nhà (oxy, sonde, truyền dịch...)',
      RECENT_SURGERY_RECOVERY: 'Đang hồi phục sau phẫu thuật / nhập viện gần đây',
    };
    for (const code of params.specialConditions) {
      if (code === 'ROUTINE_PREVENTIVE') continue;
      alerts.push(specialLabels[code] ?? `Tình trạng đặc biệt: ${code}`);
    }

    return alerts;
  }

  private async validateAndBuildInitialHealthIntake(
    session: ContractsSession,
    targetFamilyId: string,
    patientIds: string[],
    memberCount: number,
    dto: CreateMedicalContractDto,
  ): Promise<Record<string, unknown> | null> {
    if (patientIds.length === 0) {
      throw new BadRequestException(
        `Vui lòng khai báo và chọn đủ hồ sơ sức khỏe ban đầu cho ${memberCount} thành viên tham gia gói trước khi gửi bác sĩ thẩm định`,
      );
    }

    if (patientIds.length !== memberCount) {
      throw new BadRequestException(
        `Số lượng thành viên khai báo (${patientIds.length}) phải khớp đúng số suất thành viên đăng ký (${memberCount})`,
      );
    }

    const screeningInput = dto.householdHealthScreening;
    const rawSpecialConditions = (screeningInput?.specialConditions ?? [])
      .map((s) => s.trim())
      .filter(Boolean);
    const uniqueSpecialConditions = Array.from(new Set(rawSpecialConditions));
    if (
      uniqueSpecialConditions.includes('ROUTINE_PREVENTIVE') &&
      uniqueSpecialConditions.length > 1
    ) {
      throw new BadRequestException(
        'Không thể chọn đồng thời chăm sóc dự phòng thông thường (ROUTINE_PREVENTIVE) và các tình trạng đặc biệt nguy cơ cao',
      );
    }
    const householdScreening = {
      specialConditions: uniqueSpecialConditions,
      careGoals: screeningInput?.careGoals?.trim() || null,
      additionalNotes: screeningInput?.additionalNotes?.trim() || null,
      ageGroups: Array.from(
        new Set(
          (screeningInput?.ageGroups ?? [])
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ),
      careCategories: Array.from(
        new Set(
          (screeningInput?.careCategories ?? [])
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ),
    };

    const rawDeclarations = dto.memberHealthDeclarations ?? [];
    const seenDeclIds = new Set<string>();
    for (const d of rawDeclarations) {
      if (seenDeclIds.has(d.patientId)) {
        throw new BadRequestException(
          'Danh sách xác nhận tình trạng sức khỏe có thành viên bị trùng lặp',
        );
      }
      seenDeclIds.add(d.patientId);
    }

    if (!session.findPatientsWithClinicalProfile) {
      return {
        capturedAt: new Date().toISOString(),
        memberCount,
        householdScreening,
        clinicalAlerts: this.buildClinicalAlerts({
          members: [],
          specialConditions: householdScreening.specialConditions,
        }),
        members: patientIds.map((pid) => ({ patientId: pid })),
      };
    }

    const profiles = await session.findPatientsWithClinicalProfile(patientIds);
    const profileMap = new Map<string, any>(
      profiles.map((p: any) => [p.id, p]),
    );
    const declarationMap = new Map(
      (dto.memberHealthDeclarations ?? []).map((d) => [d.patientId, d]),
    );

    const incompleteReasons: string[] = [];
    const snapshotMembers: any[] = [];

    for (const pid of patientIds) {
      const p = profileMap.get(pid);
      if (!p || p.familyId !== targetFamilyId || p.status === 'INACTIVE') {
        incompleteReasons.push(
          `Thành viên ${pid} không hợp lệ hoặc không thuộc hộ gia đình`,
        );
        continue;
      }

      const decl = declarationMap.get(pid);
      const missingFields: string[] = [];
      if (!p.fullName?.trim()) missingFields.push('họ và tên');
      if (!p.dateOfBirth) missingFields.push('ngày sinh');
      if (!p.gender) missingFields.push('giới tính');

      const hasChronic =
        (Array.isArray(p.chronicConditions) && p.chronicConditions.length > 0) ||
        Boolean(p.chronicDiseases?.trim());
      const hasAllergies = Array.isArray(p.allergies) && p.allergies.length > 0;

      if (!hasChronic && !decl?.noKnownChronicConditions) {
        missingFields.push('xác nhận tiền sử bệnh nền');
      }
      if (!hasAllergies && !decl?.noKnownAllergies) {
        missingFields.push('xác nhận tiền sử dị ứng');
      }

      if (missingFields.length > 0) {
        incompleteReasons.push(
          `${p.fullName || 'Thành viên'}: thiếu ${missingFields.join(', ')}`,
        );
        continue;
      }

      const dob = p.dateOfBirth ? new Date(p.dateOfBirth) : null;
      const { age, ageGroup } = this.computeAgeGroup(dob);
      const allergies = (p.allergies ?? []).map((a: any) => ({
        id: a.id,
        allergenType: a.allergenType,
        allergenName: a.allergenName,
        severity: a.severity,
        clinicalManifestation: a.clinicalManifestation ?? null,
      }));
      const chronicConditions = (p.chronicConditions ?? []).map((c: any) => ({
        id: c.id,
        conditionName: c.conditionName,
        icd10Code: c.icd10Code ?? null,
        clinicalStatus: c.clinicalStatus,
        notes: c.notes ?? null,
      }));
      const documents = (p.documents ?? []).map((d: any) => ({
        id: d.id,
        documentName: d.documentName,
        documentType: d.documentType,
        fileUrl: d.fileUrl,
        mimeType: d.mimeType ?? null,
        notes: d.notes ?? null,
        downloadPath: /^https?:\/\//i.test(d.fileUrl)
          ? d.fileUrl
          : `/api/v1/patients/${p.id}/documents/${d.id}/file`,
        fileSizeKb: d.fileSizeKb,
        recordedDate: d.recordedDate,
      }));

      snapshotMembers.push({
        patientId: p.id,
        fullName: p.fullName,
        dateOfBirth: dob ? dob.toISOString() : null,
        age,
        ageGroup,
        gender: p.gender ?? null,
        relationshipToHead: p.relationshipToHead || 'MEMBER',
        bloodType: p.bloodType ?? null,
        heightCm: p.heightCm != null ? Number(p.heightCm) : null,
        weightKg: p.weightKg != null ? Number(p.weightKg) : null,
        chronicDiseases: p.chronicDiseases ?? null,
        currentMedications: p.currentMedications ?? null,
        surgicalAndHospitalHistory: p.surgicalAndHospitalHistory ?? null,
        noKnownChronicConditions: !hasChronic && Boolean(decl?.noKnownChronicConditions),
        noKnownAllergies: !hasAllergies && Boolean(decl?.noKnownAllergies),
        allergies,
        chronicConditions,
        documents,
      });
    }

    if (incompleteReasons.length > 0) {
      throw new BadRequestException(
        `Hồ sơ sức khỏe ban đầu chưa đầy đủ để bác sĩ thẩm định: ${incompleteReasons.join('; ')}`,
      );
    }

    const clinicalAlerts = this.buildClinicalAlerts({
      members: snapshotMembers,
      specialConditions: householdScreening.specialConditions,
    });

    return {
      capturedAt: new Date().toISOString(),
      memberCount,
      householdScreening,
      clinicalAlerts,
      members: snapshotMembers,
    };
  }

  private async resolveInitialContractMemberSelection(
    session: ContractsSession,
    targetFamilyId: string,
    patientIds: string[],
    dtoMemberCount?: number,
  ): Promise<{
    memberCount: number;
    selectedPatients: Array<{
      id: string;
      fullName?: string;
      relationshipToHead?: string;
    }>;
  }> {
    if (patientIds.length > 0) {
      if (dtoMemberCount !== undefined && dtoMemberCount !== patientIds.length) {
        throw new BadRequestException(
          'memberCount phải khớp với số thành viên trong patientIds',
        );
      }
      const patients = await session.findPatientsByIdsAndFamilyId(
        patientIds,
        targetFamilyId,
      );
      if (patients.length !== patientIds.length) {
        throw new BadRequestException(
          'Tất cả thành viên được chọn phải thuộc hộ gia đình của hợp đồng',
        );
      }
      return { memberCount: patientIds.length, selectedPatients: patients };
    }
    const memberCount = dtoMemberCount ?? 1;
    if (!Number.isInteger(memberCount) || memberCount < 1) {
      throw new BadRequestException('memberCount phải là số nguyên >= 1');
    }
    return { memberCount, selectedPatients: [] };
  }

  private async prepareInitialContractCreation(
    session: ContractsSession,
    actor: AuthenticatedUser,
    dto: CreateMedicalContractDto,
    patientIds: string[],
  ) {
    const targetFamilyId = await this.resolveInitialContractTargetFamilyId(
      session,
      actor,
      dto,
    );
    const { effectivePackageId, effectiveDoctorId, requestedTiers } =
      await this.resolveInitialContractMatchingSelection(
        session,
        actor,
        dto,
        targetFamilyId,
      );

    const pkg = await session.findPackage(effectivePackageId);
    if (!pkg || pkg.status !== 'ACTIVE' || pkg.deletedAt) {
      throw new BadRequestException(
        'Gói chăm sóc sức khỏe không hợp lệ hoặc không khả dụng',
      );
    }

    if (!effectiveDoctorId) {
      throw new BadRequestException(
        'Vui lòng chọn bác sĩ gia đình phụ trách trước khi gửi hồ sơ thẩm định sức khỏe',
      );
    }

    let doctor: any = null;
    let resolvedFacilityId = dto.facilityId;
    if (effectiveDoctorId) {
      // Giữ khóa + kiểm tra quota như cũ để không đổi thứ tự validate nghiệp vụ.
      // (Tối ưu tách read-only khỏi transaction cần kế hoạch riêng.)
      const checked = await this.lockAndVerifyDoctorQuota(
        session,
        effectiveDoctorId,
        dto.replaceContractId,
      );
      doctor = checked.doctor;
      if (!doctor) {
        throw new BadRequestException('Không tìm thấy bác sĩ để tính giá');
      }
      if (dto.facilityId && dto.facilityId !== doctor.facilityId) {
        throw new BadRequestException(
          'Cơ sở y tế (facilityId) không khớp với cơ sở y tế của bác sĩ đã chọn',
        );
      }
      resolvedFacilityId = doctor.facilityId;
    }

    if (!resolvedFacilityId) {
      throw new BadRequestException(
        'Vui lòng chỉ định bác sĩ hoặc cơ sở y tế phụ trách',
      );
    }

    const facility = await session.findFacilityById(resolvedFacilityId);
    if (!facility || facility.verificationStatus !== 'ACTIVE') {
      throw new BadRequestException(
        'Cơ sở y tế không hợp lệ hoặc chưa được kích hoạt',
      );
    }

    // Chặn sớm: thiếu hợp đồng cung ứng nhân lực B2B hiệu lực thì chắc chắn
    // không thể thanh toán/đối soát về sau, nên không được gửi phong bì ký.
    const activeStaffing = await session.findActiveStaffingContract(
      resolvedFacilityId,
      todayInVietnam(),
    );
    if (!activeStaffing) {
      throw new BadRequestException(
        'Cơ sở y tế chưa có hợp đồng cung ứng nhân lực B2B còn hiệu lực. Vui lòng chọn cơ sở y tế khác hoặc liên hệ Admin FamiDoc để hoàn tất hợp đồng hợp tác.',
      );
    }

    const family = await session.findFamilyById(targetFamilyId);
    if (!family || family.status !== 'ACTIVE') {
      throw new BadRequestException(
        'Hộ gia đình không tồn tại hoặc không ở trạng thái ACTIVE',
      );
    }

    if (
      dto.homeVisitAddress !== undefined &&
      (!isValidHomeVisitAddress(dto.homeVisitAddress) ||
        !isMeaningfulAddress(dto.homeVisitAddress))
    ) {
      throw new BadRequestException(
        'Vui lòng nhập đầy đủ địa chỉ Khám tại nhà hợp lệ',
      );
    }
    const resolvedHomeVisitAddress = isValidHomeVisitAddress(
      dto.homeVisitAddress,
    )
      ? dto.homeVisitAddress.trim()
      : isValidHomeVisitAddress(family.homeAddress)
        ? family.homeAddress.trim()
        : '';
    if (!isValidHomeVisitAddress(resolvedHomeVisitAddress)) {
      throw new BadRequestException(
        'Vui lòng nhập đầy đủ địa chỉ Khám tại nhà hợp lệ',
      );
    }

    const normalizedCareGroupName = dto.careGroupName?.trim() || null;
    const {
      onSiteContactName,
      onSiteContactPhone,
      onSiteContactRelation,
    } = this.validateAndNormalizeOnSiteContact(dto);

    // Hợp đồng cũ chỉ được coi là thay thế hợp lệ khi còn bản nháp chưa thanh toán.
    if (dto.replaceContractId) {
      await this.requireReplaceableDraft(
        session,
        dto.replaceContractId,
        targetFamilyId,
      );
    }

    const { memberCount, selectedPatients } =
      await this.resolveInitialContractMemberSelection(
        session,
        targetFamilyId,
        patientIds,
        dto.memberCount,
      );

    await this.assertFamilyContractCapacityAndNoPatientOverlap(
      session,
      targetFamilyId,
      patientIds,
      { exceptContractId: dto.replaceContractId },
    );

    const initialHealthSnapshot =
      await this.validateAndBuildInitialHealthIntake(
        session,
        targetFamilyId,
        patientIds,
        memberCount,
        dto,
      );

    const isProxyRegistration = this.inferProxyRegistration(
      patientIds,
      selectedPatients,
      initialHealthSnapshot,
    );
    if (
      dto.isProxyRegistration !== undefined &&
      patientIds.length > 0 &&
      dto.isProxyRegistration !== isProxyRegistration
    ) {
      throw new BadRequestException(
        dto.isProxyRegistration
          ? 'Hình thức "Đăng ký hộ cho người thân" không được bao gồm hồ sơ Chủ hộ trong danh sách thành viên'
          : 'Hình thức "Trực tiếp tham gia" bắt buộc chọn hồ sơ Chủ hộ trong danh sách thành viên',
      );
    }

    const tierSurcharge = await this.resolveContractTierSurcharge(
      effectiveDoctorId ?? null,
      resolvedFacilityId,
      requestedTiers,
    );
    const quote = calculateCarePackageQuote(
      {
        id: pkg.id,
        code: pkg.lineageCode,
        version: pkg.version,
        name: pkg.packageName,
        description: pkg.description,
        durationMonths: pkg.durationMonths,
        priceVnd: moneyToNumber(pkg.basePrice),
        includedMembers: pkg.includedMembers,
        maxMembers: pkg.maxMembers,
        additionalMemberMonthlyPriceVnd: moneyToNumber(
          pkg.additionalMemberMonthlyPrice,
        ),
        quotaPeriod: pkg.quotaPeriod as QuotaPeriod,
        videoQuotaPolicy:
          pkg.videoQuotaPolicy === 'CONTRACT' ? 'CONTRACT' : undefined,
        quotas: {
          homeVisits: pkg.periodicVisitsQuota,
          videoConsultations: pkg.telehealthQuota,
        },
        currency: 'VND',
        status: CarePackageStatus.ACTIVE,
        createdAt: pkg.createdAt.toISOString(),
        updatedAt: pkg.updatedAt.toISOString(),
        publishedAt: pkg.publishedAt?.toISOString() ?? null,
        retiredAt: null,
      },
      memberCount,
      tierSurcharge ? { tierSurcharge } : undefined,
    );

    const snapshot = {
      package: quote.package,
      members: quote.members,
      pricing: quote.pricing,
      benefits: quote.benefits,
    };

    const today = todayInVietnam();
    const contractNumber =
      'MC' + randomUUID().replaceAll('-', '').toUpperCase();
    const admin = (await session.findFirstActiveAdminUser?.()) ?? null;

    const contractInput: BuildDocumensoContractHtmlInput = {
      contractNumber,
      durationMonths: pkg.durationMonths,
      pkg,
      pricing: {
        basePriceVnd: quote.pricing.basePriceVnd,
        additionalMemberTotalVnd: quote.pricing.additionalMembersTotalVnd,
        additionalMemberUnitPriceVnd: moneyToNumber(
          pkg.additionalMemberMonthlyPrice,
        ),
        totalPriceVnd: quote.pricing.totalPriceVnd,
        tierSurcharge: buildTierSurchargeContractLine(quote),
      },
      memberCount,
      family,
      facility,
      doctor,
      admin,
      additionalTerms: dto.additionalTerms,
      homeVisitAddress: resolvedHomeVisitAddress,
      careGroupName: normalizedCareGroupName,
      isProxyRegistration,
      onSiteContactName,
      onSiteContactPhone,
      onSiteContactRelation,
      beneficiaryMembers: Array.isArray((initialHealthSnapshot as any)?.members)
        ? ((initialHealthSnapshot as any).members as Array<any>)
            .filter((m) => typeof m?.fullName === 'string' && m.fullName.trim())
            .map((m) => ({
              fullName: m.fullName,
              relationshipToHead: m.relationshipToHead ?? null,
              dateOfBirth: m.dateOfBirth ?? null,
            }))
        : selectedPatients
            .filter((p) => Boolean(p.fullName))
            .map((p) => ({
              fullName: p.fullName!,
              relationshipToHead: p.relationshipToHead ?? null,
            })),
    };

    this.assertRealPartyDataIfStrict(contractInput);

    return {
      targetFamilyId,
      resolvedFacilityId,
      effectiveDoctorId: effectiveDoctorId ?? null,
      pkg,
      facility,
      doctor,
      family,
      admin,
      memberCount,
      quote,
      snapshot,
      today,
      contractNumber,
      resolvedHomeVisitAddress,
      careGroupName: normalizedCareGroupName,
      isProxyRegistration,
      onSiteContactName,
      onSiteContactPhone,
      onSiteContactRelation,
      contractInput,
      initialHealthSnapshot,
    };
  }

  private resolveInitialContractMemberPatientIds(
    patientIds: string[],
  ): string[] {
    // Tuyệt đối không fallback sang toàn bộ hồ sơ gia đình hay tự chèn SELF.
    return Array.from(new Set(patientIds.filter(Boolean)));
  }

  private async persistInitialContract(
    session: ContractsSession,
    actor: AuthenticatedUser,
    dto: CreateMedicalContractDto,
    patientIds: string[],
    prepared: Awaited<ReturnType<ContractsServiceImpl['prepareInitialContractCreation']>>,
    _documensoEnvelope: DocumensoEnvelopeCreatedResult | null,
    _options?: { usesExistingCredit: boolean },
  ): Promise<{ summary: ContractSummary; replacedEnvelopeId: string | null }> {
    let replacedEnvelopeId: string | null = null;
    // Hủy nguyên tử hợp đồng cũ ngay trước khi tạo mới để không sinh bản nháp trùng.
    if (dto.replaceContractId) {
      const replaced = await this.requireReplaceableDraft(
        session,
        dto.replaceContractId,
        prepared.targetFamilyId,
      );
      replacedEnvelopeId = replaced.documensoEnvelopeId ?? null;
      await this.terminateUnpaidDraft(
        session,
        replaced,
        'Thay thế bằng hợp đồng mới do thay đổi gói hoặc số thành viên',
        actor.id,
        'REPLACE_UNPAID_CONTRACT_DRAFT',
      );
    }
    // Kiểm tra lại dưới khóa dòng gia đình (chống vượt trần tối đa 3 gói hoặc trùng thành viên giữa 2 giao dịch).
    await this.assertFamilyContractCapacityAndNoPatientOverlap(
      session,
      prepared.targetFamilyId,
      patientIds,
      { exceptContractId: dto.replaceContractId },
    );

    // Khóa lại dòng bác sĩ và kiểm tra slot một lần nữa trước khi ghi DB để chống race condition
    // (đặc biệt khi Documenso I/O chạy giữa 2 transaction).
    if (prepared.effectiveDoctorId) {
      await this.lockAndVerifyDoctorQuota(
        session,
        prepared.effectiveDoctorId,
      );
    }

    const createdAt = new Date();
    const approvalDeadlineAt = new Date(createdAt.getTime() + 24 * 3_600_000);
    const slotPlan = await this.planSlotsForPurchase(session, prepared);
    const createFn = session.createMedicalContract || session.createUpgrade;
    const item = await createFn.call(session, {
      contractNumber: prepared.contractNumber,
      familyId: prepared.targetFamilyId,
      facilityId: prepared.resolvedFacilityId,
      doctorId: prepared.effectiveDoctorId,
      packageId: prepared.pkg.id,
      totalAmount: prepared.quote.pricing.totalPriceVnd,
      remainingHomeVisits: prepared.pkg.periodicVisitsQuota,
      remainingTelehealth: prepared.pkg.telehealthQuota,
      startDate: prepared.today,
      endDate: addContractMonths(prepared.today, prepared.pkg.durationMonths),
      contractStatus: 'PENDING_DOCTOR_REVIEW',
      createdAt,
      signingDeadlineAt: null,
      approvalDeadlineAt,
      holdExpiresAt: approvalDeadlineAt,
      billingSnapshot: prepared.snapshot as unknown as Prisma.InputJsonValue,
      initialHealthSnapshot:
        prepared.initialHealthSnapshot as unknown as Prisma.InputJsonValue,
      memberCount: prepared.memberCount,
      isDemo: false,
      additionalTerms: dto.additionalTerms?.trim() || null,
      homeVisitAddress: prepared.resolvedHomeVisitAddress,
      careGroupName: prepared.careGroupName,
      isProxyRegistration: prepared.isProxyRegistration,
      onSiteContactName: prepared.onSiteContactName,
      onSiteContactPhone: prepared.onSiteContactPhone,
      onSiteContactRelation: prepared.onSiteContactRelation,
      documensoEnvelopeId: null,
      documensoItemId: null,
    });

    if (slotPlan) {
      await this.slotLedger!.hold(slotPlan.tx, {
        doctorId: slotPlan.doctorId,
        contractId: item.id,
        slots: slotPlan.visits.map((v) => ({
          date: v.date,
          slotWindow: v.slotWindow,
          visitType: v.visitType,
        })),
        expiresAt: approvalDeadlineAt,
      });
    }

    if (
      !prepared.isProxyRegistration &&
      !isValidHomeVisitAddress(prepared.family.homeAddress)
    ) {
      await session.updateFamilyHomeAddress?.(
        prepared.targetFamilyId,
        prepared.resolvedHomeVisitAddress,
      );
    }

    const resolvedPatientIds =
      this.resolveInitialContractMemberPatientIds(patientIds);

    if (resolvedPatientIds.length > 0) {
      await session.createContractMembers(item.id, resolvedPatientIds);
    }

    if (dto.matchingSessionId) {
      await session.markMatchingSessionConfirmed?.(
        dto.matchingSessionId,
        item.id,
      );
    }

    if (dto.queueRequestId) {
      await session.markMatchingQueueConfirmed?.(dto.queueRequestId, item.id);
    }

    const tx = session.getTx?.();
    if (tx?.notification?.create) {
      const doctorUserId = prepared.doctor?.userId;
      if (doctorUserId) {
        await tx.notification.create({
          data: {
            userId: doctorUserId,
            title: 'Hồ sơ sức khỏe mới chờ thẩm định tiếp nhận',
            content: `Gia đình ${prepared.family?.representativeUser?.fullName || ''} vừa gửi yêu cầu chăm sóc (${prepared.memberCount} thành viên, mã ${item.contractNumber}). Vui lòng xem hồ sơ sức khỏe ban đầu và phản hồi trong vòng 24 giờ.`,
            type: 'CONTRACT_PENDING_DOCTOR_REVIEW',
            referenceId: item.id,
          },
        });
      }
      const facilityUserId = prepared.facility?.userId;
      if (facilityUserId && facilityUserId !== doctorUserId) {
        await tx.notification.create({
          data: {
            userId: facilityUserId,
            title: 'Hồ sơ hộ gia đình mới chờ bác sĩ thẩm định',
            content: `Hợp đồng ${item.contractNumber} (${prepared.memberCount} thành viên) đang chờ BS ${prepared.doctor?.doctorName || ''} thẩm định sức khỏe ban đầu.`,
            type: 'CONTRACT_PENDING_DOCTOR_REVIEW',
            referenceId: item.id,
          },
        });
      }
    }

    await session.recordChange(
      actor.id,
      item,
      'CREATE_INITIAL_MEDICAL_CONTRACT',
      item.id,
      { skipNotification: true },
    );

    return {
      replacedEnvelopeId,
      summary: {
        ...this.toContractSummary(item),
        documensoEnvelopeId: null,
        documensoItemId: null,
        signingToken: null,
        signingUrl: null,
        additionalTerms: dto.additionalTerms?.trim() || null,
      },
    };
  }

  async createInitialMedicalContract(
    actor: AuthenticatedUser,
    dto: CreateMedicalContractDto,
    options?: { usesExistingCredit: boolean },
  ): Promise<ContractSummary> {
    const patientIds = dto.patientIds ?? [];
    if (dto.matchingSessionId && dto.queueRequestId) {
      throw new BadRequestException(
        'Không thể truyền đồng thời matchingSessionId và queueRequestId',
      );
    }

    // Luồng mới: khởi tạo yêu cầu thẩm định sức khỏe ở trạng thái PENDING_DOCTOR_REVIEW
    // và CHƯA tạo phong bì Documenso cho tới khi bác sĩ chấp nhận tiếp nhận.
    let replacedEnvelopeId: string | null = null;
    const created = await this.repository.transaction(async (session) => {
      const prepared = await this.prepareInitialContractCreation(
        session,
        actor,
        dto,
        patientIds,
      );
      const result = await this.persistInitialContract(
        session,
        actor,
        dto,
        patientIds,
        prepared,
        null,
        options,
      );
      replacedEnvelopeId = result.replacedEnvelopeId;
      return result.summary;
    });
    await this.deleteEnvelopeSafely(replacedEnvelopeId);
    return created;
  }

  async signInitialMedicalContract(
    actor: AuthenticatedUser,
    id: string,
    dto: SignContractChangeDto,
    ip: string,
  ): Promise<ContractSignature> {
    const result = await this.repository.transaction(async (session) => {
      const contract = await this.requirePartyContract(session, id, actor);
      if ((contract as any).documensoEnvelopeId) {
        throw new ConflictException(
          'Hợp đồng đã được phát hành qua Documenso, vui lòng thực hiện ký số trực tiếp trên Documenso',
        );
      }
      if (contract.contractStatus === 'PENDING_DOCTOR_REVIEW') {
        throw new ConflictException(
          'Hợp đồng đang chờ bác sĩ thẩm định hồ sơ sức khỏe ban đầu trước khi mở ký',
        );
      }
      if (
        !['PENDING_APPROVAL', 'PENDING_PAYMENT'].includes(
          contract.contractStatus,
        )
      ) {
        throw new ConflictException('Hợp đồng không ở trạng thái chờ ký');
      }

      const hash = calculateContractTermsHash(contract);
      this.validateAcceptance(dto, hash);

      const role = getContractSignerRole(contract, actor);
      if (
        ['HEALTHCARE_FACILITY', 'ASSIGNED_DOCTOR'].includes(role) &&
        contract.doctorId === null
      ) {
        throw new BadRequestException(
          'Cơ sở y tế phải phân công bác sĩ trước khi ký tiếp nhận',
        );
      }
      const signatures = await session.findContractSignatures(id);

      const previous = signatures.find((s) => s.signerRole === role);
      if (previous) {
        if (previous.signerUserId !== actor.id) {
          throw new ConflictException('Vai trò này đã ký');
        }
        // Ký lại không phải chữ ký thứ tư: không phát sinh thêm email thông báo.
        return { item: previous, isFourthSignature: false };
      }

      this.assertSigningOrder(
        role,
        signatures.map((s) => s.signerRole),
      );

      const signedAt = new Date();
      assertSigningDeadline(contract.signingDeadlineAt, signedAt);
      const signatureData: Prisma.ContractSignatureUncheckedCreateInput = {
        contractId: id,
        termsHash: hash,
        signerRole: role,
        signerUserId: actor.id,
        ...(contract.signingDeadlineAt ? { signedAt } : {}),
        signatureHash: createTermsHash({
          termsHash: hash,
          userId: actor.id,
          at: new Date().toISOString(),
        }),
        ipAddress: ip.slice(0, 45),
      };
      const item = session.saveSignature
        ? await session.saveSignature(signatureData, contract.signingDeadlineAt)
        : await session.saveUpgradeSignature(signatureData);

      const tx = session.getTx?.();
      const isFourthSignature = signatures.length === 3;
      if (isFourthSignature) {
        if (contract.signingDeadlineAt) {
          const nextHoldExpiresAt = computeContractHoldExpiresAt();
          await session.updateContractStatus(
            id,
            'PENDING_PAYMENT',
            undefined,
            nextHoldExpiresAt,
          );
          if (tx && this.slotLedger?.extendContractHolds) {
            await this.slotLedger.extendContractHolds(
              tx,
              id,
              nextHoldExpiresAt,
            );
          }
        } else {
          await session.updateContractStatus(id, 'PENDING_PAYMENT');
        }
        if (tx) {
          await notifyAdmins(
            tx,
            'Hợp đồng 4 bên đã đủ chữ ký',
            'Hợp đồng 4 bên đã hoàn tất cả 4 chữ ký và chuyển sang trạng thái chờ thanh toán.',
            'CONTRACT_FOUR_PARTY_SIGNED',
            {
              referenceId: id,
              contractNumber: contract.contractNumber,
              careGroupName: contract.careGroupName,
            },
          );
        }
      } else if (
        tx &&
        role === 'FAMILY_REP' &&
        !signatures.some((s) => s.signerRole === 'ADMIN')
      ) {
        await notifyAdmins(
          tx,
          'Hợp đồng 4 bên chờ Admin ký duyệt',
          'Đại diện hộ gia đình đã ký hợp đồng dịch vụ y tế. Hợp đồng đang chờ quản trị viên ký duyệt.',
          'CONTRACT_PENDING_ADMIN_SIGN',
          {
            referenceId: id,
            contractNumber: contract.contractNumber,
            careGroupName: contract.careGroupName,
          },
        );
      }

      await session.recordChange(
        actor.id,
        contract,
        'SIGN_INITIAL_MEDICAL_CONTRACT',
        id,
      );

      return { item, isFourthSignature };
    });

    if (result.isFourthSignature) {
      // Gọi ngoài transaction: transaction có thể thử lại và không được chứa I/O.
      // Notifier tự bắt lỗi; bọc thêm ở đây để chữ ký đã commit không bao giờ bị báo thất bại.
      try {
        await this.paymentNotice?.sendPaymentNotice(id);
      } catch (error) {
        this.logger.error(
          `Không gửi được email thông báo thanh toán cho hợp đồng ${id}: ${(error as Error)?.message ?? error}`,
        );
      }
    }

    return result.item;
  }

  initiateFourPartyContract(
    actor: AuthenticatedUser,
    dto: CreateMedicalContractDto,
  ): Promise<ContractSummary> {
    return this.createInitialMedicalContract(actor, dto);
  }

  async cancelDraftMedicalContract(
    actor: AuthenticatedUser,
    id: string,
    reason?: string,
  ): Promise<{ id: string; contractStatus: 'TERMINATED' | 'CANCELLED' }> {
    if (!['FAMILY_REP', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ Đại diện gia đình hoặc Quản trị viên mới có quyền hủy bản nháp hợp đồng',
      );
    }
    const contract = await this.repository.transaction(async (session) => {
      const target = await session.findContractForUpdate(id);
      if (!target) throw new NotFoundException('Không tìm thấy hợp đồng y tế');
      let allowedFamilyId: string | null = target.familyId;
      if (actor.role !== 'ADMIN') {
        allowedFamilyId =
          actor.familyUnitId ??
          (await session.findFamilyByRepresentativeUserId?.(actor.id))?.id ??
          null;
        if (!allowedFamilyId) {
          throw new ForbiddenException(
            'Tài khoản đại diện gia đình chưa liên kết với hộ gia đình',
          );
        }
      }
      const replaceable = await this.requireReplaceableDraft(
        session,
        id,
        allowedFamilyId,
      );
      await this.terminateUnpaidDraft(
        session,
        replaceable,
        reason?.trim() ||
          (actor.role === 'ADMIN'
            ? 'Quản trị viên hủy bản nháp hợp đồng chưa thanh toán'
            : 'Đại diện hộ gia đình hủy bản nháp hợp đồng chưa thanh toán'),
        actor.id,
        'CANCEL_UNPAID_CONTRACT_DRAFT',
      );
      return replaceable;
    });
    // Documenso nằm ngoài transaction: lỗi phía đối tác chỉ ghi cảnh báo, bản nháp nội bộ đã đóng.
    await this.deleteEnvelopeSafely(contract.documensoEnvelopeId);
    return {
      id: contract.id,
      contractStatus: contract.upgradedFromId ? 'CANCELLED' : 'TERMINATED',
    };
  }

  private async deleteEnvelopeSafely(envelopeId?: string | null) {
    if (!envelopeId || !this.documensoClient?.deleteEnvelope) return;
    try {
      await this.documensoClient.deleteEnvelope(envelopeId);
    } catch (error) {
      this.logger.warn(
        `Không hủy được phong bì Documenso ${envelopeId}: ${
          (error as Error)?.message ?? error
        }`,
      );
    }
  }

  signFourPartyContract(
    actor: AuthenticatedUser,
    id: string,
    dto: SignContractChangeDto,
    ip: string,
  ): Promise<ContractSignature> {
    return this.signInitialMedicalContract(actor, id, dto, ip);
  }

  assignDoctorToPackage(
    actor: AuthenticatedUser,
    contractId: string,
    dto: AssignDoctorToPackageDto,
    _ip: string,
  ): Promise<ContractSummary> {
    return this.repository.transaction(async (session) => {
      const contract = await session.findContractForUpdate(contractId);
      if (!contract) {
        throw new NotFoundException('Không tìm thấy hợp đồng y tế');
      }

      if (actor.role === 'HEALTHCARE_FACILITY') {
        if (contract.facility.userId !== actor.id) {
          throw new ForbiddenException(
            'Bạn không có quyền phân công bác sĩ cho hợp đồng của cơ sở y tế khác',
          );
        }
      } else if (actor.role !== 'ADMIN') {
        throw new ForbiddenException(
          'Chỉ Cơ sở y tế hoặc Quản trị viên mới có quyền phân công bác sĩ',
        );
      }

      if (
        [
          'TERMINATED',
          'EXPIRED',
          'APPROVAL_REJECTED',
          'APPROVAL_EXPIRED',
          'CANCELLED',
        ].includes(contract.contractStatus)
      ) {
        throw new ConflictException(
          'Hợp đồng đã kết thúc hoặc bị hủy, không thể phân công lại bác sĩ',
        );
      }

      const prevDoctorId = contract.doctorId;
      if (prevDoctorId === dto.doctorId) {
        return this.toContractSummary(contract);
      }

      if (contract.contractStatus === 'ACTIVE' && prevDoctorId) {
        throw new ConflictException({
          code: 'ACTIVE_CONTRACT_REQUIRES_REPLACEMENT_CONSENT',
          message:
            'Hợp đồng đang hiệu lực (ACTIVE) không thể đổi trực tiếp bác sĩ phụ trách. Vui lòng sử dụng quy trình báo sự cố bất khả kháng và đề xuất thay thế bác sĩ có đồng thuận của Gia đình (Điều 5.2.a).',
        });
      }

      const { doctor: newDoctor } = await this.lockAndVerifyDoctorQuota(
        session,
        dto.doctorId,
        contractId,
      );

      if (newDoctor.facilityId !== contract.facilityId) {
        throw new BadRequestException(
          'Bác sĩ không thuộc cơ sở y tế phụ trách hợp đồng này',
        );
      }

      await this.assertDoctorAssignmentKeepsContractPrice(
        contract,
        dto.doctorId,
      );

      const updated = await session.updateContractDoctor(
        contractId,
        dto.doctorId,
      );

      // Nếu hợp đồng đang ACTIVE thì cập nhật counter activePanelCount (BR-03)
      if (contract.contractStatus === 'ACTIVE') {
        if (prevDoctorId) await session.refreshDoctorPanel(prevDoctorId);
        await session.refreshDoctorPanel(dto.doctorId);
      }

      await session.recordChange(
        actor.id,
        updated,
        'ASSIGN_DOCTOR_TO_CONTRACT',
        contractId,
      );

      return this.toContractSummary(updated);
    });
  }

  private assertStaffingRatesAndDates(
    platformCommissionRate: number,
    facilityRevenueRate: number,
    startDateInput: string | Date,
    endDateInput: string | Date,
  ): { startDate: Date; endDate: Date } {
    if (
      Math.round((platformCommissionRate + facilityRevenueRate) * 100) / 100 !==
      100.0
    ) {
      throw new BadRequestException(
        'Tổng tỷ lệ hoa hồng nền tảng và doanh thu cơ sở y tế phải đúng bằng 100%',
      );
    }

    const startDate = new Date(startDateInput);
    const endDate = new Date(endDateInput);
    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      throw new BadRequestException('Ngày bắt đầu hoặc kết thúc không hợp lệ');
    }
    if (endDate <= startDate) {
      throw new BadRequestException(
        'Ngày kết thúc hợp đồng phải sau ngày bắt đầu',
      );
    }
    return { startDate, endDate };
  }

  private async requireStaffingParty(
    session: ContractsSession,
    id: string,
    actor: AuthenticatedUser,
    options?: { lock?: boolean },
  ) {
    const contract =
      options?.lock && session.lockStaffingContractForUpdate
        ? await session.lockStaffingContractForUpdate(id)
        : await session.findStaffingContract(id);
    if (!contract) {
      throw new NotFoundException('Không tìm thấy hợp đồng cung ứng nhân lực');
    }

    if (actor.role === 'HEALTHCARE_FACILITY') {
      if (contract.facility.userId !== actor.id) {
        throw new ForbiddenException(
          'Bạn không có quyền thao tác với hợp đồng của cơ sở y tế khác',
        );
      }
    } else if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên hoặc Đại diện CSYT mới có quyền truy cập hợp đồng nhân lực',
      );
    }

    return contract;
  }

  private async safeDeleteDocumensoEnvelope(envelopeId?: string | null) {
    if (!envelopeId || !this.documensoClient?.deleteEnvelope) return;
    try {
      await this.documensoClient.deleteEnvelope(envelopeId);
    } catch (error) {
      this.logger.warn(
        `Không thể xóa envelope Documenso ${envelopeId} (tiếp tục xử lý): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async provisionB2bDocumensoEnvelope(params: {
    contractId: string;
    contractCode: string;
    createdAt?: Date | string;
    facility: any;
    adminUser: { email: string; fullName: string };
    platformCommissionRate: number;
    facilityRevenueRate: number;
    startDate: Date;
    endDate: Date;
    contractTerms?: string | null;
  }): Promise<{
    documensoEnvelopeId: string | null;
    documensoItemId: string | null;
    facilityDocumensoRecipientId: number | null;
    facilitySigningUrl: string | null;
    facilitySigningToken: string | null;
    adminDocumensoRecipientId: number | null;
    adminSigningUrl: string | null;
    adminSigningToken: string | null;
  }> {
    if (
      !this.isDocumensoConfigured() ||
      !this.documensoClient?.createTwoPartyEnvelope
    ) {
      return {
        documensoEnvelopeId: null,
        documensoItemId: null,
        facilityDocumensoRecipientId: null,
        facilitySigningUrl: null,
        facilitySigningToken: null,
        adminDocumensoRecipientId: null,
        adminSigningUrl: null,
        adminSigningToken: null,
      };
    }

    const facilityEmail =
      params.facility.user?.email ||
      `facility-${params.facility.id.slice(0, 8)}@famidoc.local`;
    const adminEmail = params.adminUser.email || 'admin@famidoc.vn';
    const html = buildB2bStaffingContractHtml({
      contractNumber: params.contractCode,
      createdAt: params.createdAt,
      facilityName: params.facility.facilityName,
      facilityLicenseNumber: params.facility.licenseNumber,
      facilityLicenseIssuer: params.facility.licenseIssuer,
      facilityLicenseDate: params.facility.licenseDate,
      facilityTaxCode: params.facility.taxCode,
      facilityAddress: params.facility.address,
      facilityRepresentativeName:
        params.facility.user?.fullName || params.facility.facilityName,
      facilityEmail,
      facilityPhone: params.facility.user?.phone || params.facility.hotline,
      facilityHotline: params.facility.hotline,
      facilityBankName: params.facility.bankName,
      facilityBankAccountNumber: params.facility.bankAccountNumber,
      facilityBankAccountHolder: params.facility.bankAccountHolder,
      platformCommissionRate: params.platformCommissionRate,
      facilityRevenueRate: params.facilityRevenueRate,
      startDate: params.startDate,
      endDate: params.endDate,
      contractTerms: params.contractTerms,
      admin: params.adminUser,
    });

    const pdfRenderer = this.pdfRenderer || new ContractPdfRendererService();
    const pdfBuffer = await pdfRenderer.renderPdf(html);
    const envelope = await this.documensoClient.createTwoPartyEnvelope({
      contractId: params.contractId,
      contractNumber: params.contractCode,
      pdfBuffer,
      recipients: [
        {
          role: 'HEALTHCARE_FACILITY',
          email: facilityEmail,
          name: params.facility.user?.fullName || params.facility.facilityName,
        },
        {
          role: 'ADMIN',
          email: adminEmail,
          name: params.adminUser.fullName || 'Đại diện Nền tảng FamiDoc',
        },
      ],
    });

    const facilitySigner = envelope.signers.find(
      (s) => s.role === 'HEALTHCARE_FACILITY',
    );
    const adminSigner = envelope.signers.find((s) => s.role === 'ADMIN');

    return {
      documensoEnvelopeId: envelope.envelopeId,
      documensoItemId: envelope.envelopeItemId,
      facilityDocumensoRecipientId: facilitySigner?.recipientId ?? null,
      facilitySigningUrl: facilitySigner?.signingUrl ?? null,
      facilitySigningToken: facilitySigner?.token ?? null,
      adminDocumensoRecipientId: adminSigner?.recipientId ?? null,
      adminSigningUrl: adminSigner?.signingUrl ?? null,
      adminSigningToken: adminSigner?.token ?? null,
    };
  }

  private buildStaffingImpactDto(
    contract: { id: string; facilityId: string; status: any },
    counts: {
      activeMedicalContracts: number;
      pendingMedicalContracts: number;
      openEncounters: number;
      unsettledSettlements: number;
      unsettledPaidInvoices: number;
      activeOrOnboardingDoctors: number;
      openComplaints: number;
    },
  ): StaffingTerminationImpactDto {
    const warnings: string[] = [];
    if (counts.activeMedicalContracts > 0) {
      warnings.push(
        `Cơ sở đang phụ trách ${counts.activeMedicalContracts} hợp đồng chăm sóc gia đình ACTIVE.`,
      );
    }
    if (counts.pendingMedicalContracts > 0) {
      warnings.push(
        `Có ${counts.pendingMedicalContracts} hợp đồng 4 bên đang chờ ký hoặc chờ thanh toán.`,
      );
    }
    if (counts.openEncounters > 0) {
      warnings.push(
        `Có ${counts.openEncounters} lượt khám / lịch hẹn đang mở hoặc đang thực hiện.`,
      );
    }
    if (counts.unsettledSettlements > 0 || counts.unsettledPaidInvoices > 0) {
      warnings.push(
        `Còn ${counts.unsettledSettlements} kỳ quyết toán chưa chi trả xong và ${counts.unsettledPaidInvoices} hóa đơn đã thu chưa quyết toán.`,
      );
    }
    if (counts.activeOrOnboardingDoctors > 0) {
      warnings.push(
        `Có ${counts.activeOrOnboardingDoctors} bác sĩ đang hoạt động hoặc đang thẩm định thuộc cơ sở này.`,
      );
    }
    if (counts.openComplaints > 0) {
      warnings.push(
        `Có ${counts.openComplaints} khiếu nại đang chờ xử lý / điều tra.`,
      );
    }

    const hasBlockingDependencies =
      counts.activeMedicalContracts > 0 ||
      counts.pendingMedicalContracts > 0 ||
      counts.openEncounters > 0;

    return {
      contractId: contract.id,
      facilityId: contract.facilityId,
      status: contract.status,
      ...counts,
      hasBlockingDependencies,
      warnings,
    };
  }

  async createStaffingContract(
    actor: AuthenticatedUser,
    dto: CreateStaffingContractDto,
    ip: string,
    options?: { allowPendingLegalApproval?: boolean },
  ): Promise<StaffingContractResponseDto> {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên nền tảng mới có quyền khởi tạo hợp đồng B2B cho cơ sở y tế',
      );
    }

    const platformCommissionRate = dto.platformCommissionRate ?? 15.0;
    const facilityRevenueRate = dto.facilityRevenueRate ?? 85.0;
    const { startDate, endDate } = this.assertStaffingRatesAndDates(
      platformCommissionRate,
      facilityRevenueRate,
      dto.startDate,
      dto.endDate,
    );

    const prep = await this.repository.transaction(async (session) => {
      if (!dto.facilityId) {
        throw new BadRequestException(
          'Vui lòng chỉ định cơ sở y tế đối tác (facilityId)',
        );
      }
      const facility = await session.findFacilityById(dto.facilityId);
      // Luồng duyệt pháp lý tạo HĐ B2B ngay trước khi kích hoạt ACTIVE
      // để CSYT không bao giờ ở trạng thái ACTIVE mà thiếu hợp đồng.
      const isAllowedStatus =
        facility?.verificationStatus === 'ACTIVE' ||
        (options?.allowPendingLegalApproval === true &&
          facility?.verificationStatus === 'PENDING');
      if (!facility || !isAllowedStatus) {
        throw new BadRequestException(
          'Cơ sở y tế không tồn tại hoặc chưa được kích hoạt hoạt động',
        );
      }

      const conflict = await session.findConflictingStaffingContract(
        facility.id,
        startDate,
        endDate,
      );
      if (conflict) {
        throw new ConflictException(
          'Cơ sở y tế đã có hợp đồng cung ứng nhân lực hiệu lực hoặc đang trong quy trình ký/chỉnh sửa trong khoảng thời gian này',
        );
      }

      const adminUser = (await session.findFirstActiveAdminUser?.()) ?? {
        id: actor.id,
        email: 'admin@famidoc.vn',
        fullName: 'Đại diện Nền tảng FamiDoc',
      };

      return { facility, adminUser };
    });

    const contractId = randomUUID();
    const year = new Date().getFullYear();
    const randomSuffix = contractId.substring(0, 8).toUpperCase();
    const contractCode = `STF-${year}-${randomSuffix}`;
    const contractTerms = normalizeB2bSupplementaryTerms(dto.contractTerms);

    const envelopeFields = await this.provisionB2bDocumensoEnvelope({
      contractId,
      contractCode,
      createdAt: new Date(),
      facility: prep.facility,
      adminUser: prep.adminUser,
      platformCommissionRate,
      facilityRevenueRate,
      startDate,
      endDate,
      contractTerms,
    });

    try {
      return await this.repository.transaction(async (session) => {
        const created = await session.createStaffingContract({
          id: contractId,
          contractCode,
          facilityId: prep.facility.id,
          platformCommissionRate: new Prisma.Decimal(platformCommissionRate),
          facilityRevenueRate: new Prisma.Decimal(facilityRevenueRate),
          startDate,
          endDate,
          contractTerms,
          signedPdfUrl: dto.signedPdfUrl || null,
          ...envelopeFields,
          status: 'PENDING_FACILITY_SIGNATURE',
        });

        await session.recordStaffingAudit(
          actor.id,
          'STAFFING_CONTRACT_CREATED',
          created.id,
          ip,
        );

        if (prep.facility.userId) {
          await session.createNotification({
            userId: prep.facility.userId,
            title: 'Hợp đồng B2B mới chờ xem xét & ký số',
            content: `Quản trị viên đã khởi tạo hợp đồng cung ứng nhân lực B2B ${contractCode}. Vui lòng xem xét điều khoản và ký số hoặc gửi yêu cầu chỉnh sửa.`,
            type: 'STAFFING_CONTRACT_CREATED',
            referenceId: created.id,
          });
        }

        return this.formatStaffingContract(created);
      });
    } catch (error) {
      await this.safeDeleteDocumensoEnvelope(
        envelopeFields.documensoEnvelopeId,
      );
      throw error;
    }
  }

  private async prepareStaffingContractUpdate(
    session: ContractsSession,
    actor: AuthenticatedUser,
    id: string,
    dto: UpdateStaffingContractDto,
  ) {
    const contract = await this.requireStaffingParty(session, id, actor);
    if (
      !['REVISION_REQUESTED', 'PENDING_FACILITY_SIGNATURE'].includes(
        contract.status,
      )
    ) {
      throw new ConflictException(
        'Chỉ có thể chỉnh sửa hợp đồng khi đang chờ CSYT phản hồi/ký hoặc đang ở trạng thái yêu cầu chỉnh sửa',
      );
    }

    const nextPlatformRate =
      dto.platformCommissionRate ?? Number(contract.platformCommissionRate);
    const nextFacilityRate =
      dto.facilityRevenueRate ?? Number(contract.facilityRevenueRate);
    const { startDate, endDate } = this.assertStaffingRatesAndDates(
      nextPlatformRate,
      nextFacilityRate,
      dto.startDate ?? contract.startDate,
      dto.endDate ?? contract.endDate,
    );

    const conflict = await session.findConflictingStaffingContract(
      contract.facilityId,
      startDate,
      endDate,
      contract.id,
    );
    if (conflict) {
      throw new ConflictException(
        'Thời hạn hiệu lực mới bị trùng với một hợp đồng B2B khác của cơ sở y tế',
      );
    }

    const adminUser = (await session.findFirstActiveAdminUser?.()) ?? {
      id: actor.id,
      email: 'admin@famidoc.vn',
      fullName: 'Đại diện Nền tảng FamiDoc',
    };

    return {
      contract,
      adminUser,
      platformCommissionRate: nextPlatformRate,
      facilityRevenueRate: nextFacilityRate,
      startDate,
      endDate,
      contractTerms:
        dto.contractTerms !== undefined
          ? normalizeB2bSupplementaryTerms(dto.contractTerms)
          : normalizeB2bSupplementaryTerms(contract.contractTerms),
    };
  }

  async updateStaffingContract(
    actor: AuthenticatedUser,
    id: string,
    dto: UpdateStaffingContractDto,
    ip: string,
  ): Promise<StaffingContractResponseDto> {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên nền tảng mới có quyền chỉnh sửa hợp đồng B2B',
      );
    }

    const prep = await this.repository.transaction((session) =>
      this.prepareStaffingContractUpdate(session, actor, id, dto),
    );

    await this.safeDeleteDocumensoEnvelope(prep.contract.documensoEnvelopeId);

    const envelopeFields = await this.provisionB2bDocumensoEnvelope({
      contractId: prep.contract.id,
      contractCode: prep.contract.contractCode,
      createdAt: prep.contract.createdAt,
      facility: prep.contract.facility,
      adminUser: prep.adminUser,
      platformCommissionRate: prep.platformCommissionRate,
      facilityRevenueRate: prep.facilityRevenueRate,
      startDate: prep.startDate,
      endDate: prep.endDate,
      contractTerms: prep.contractTerms,
    });

    try {
      return await this.repository.transaction(async (session) => {
        const updated = session.updateStaffingContract
          ? await session.updateStaffingContract(id, {
              platformCommissionRate: new Prisma.Decimal(
                prep.platformCommissionRate,
              ),
              facilityRevenueRate: new Prisma.Decimal(prep.facilityRevenueRate),
              startDate: prep.startDate,
              endDate: prep.endDate,
              contractTerms: prep.contractTerms,
              revisionReason: null,
              facilitySignedAt: null,
              adminSignedAt: null,
              signedPdfUrl: null,
              ...envelopeFields,
              status: 'PENDING_FACILITY_SIGNATURE',
            })
          : await session.updateStaffingContractStatus(
              id,
              'PENDING_FACILITY_SIGNATURE',
            );

        await session.recordStaffingAudit(
          actor.id,
          'STAFFING_CONTRACT_REVISED',
          id,
          ip,
        );

        if (prep.contract.facility.userId) {
          await session.createNotification({
            userId: prep.contract.facility.userId,
            title: 'Hợp đồng B2B đã được điều chỉnh — Mời xem xét & ký lại',
            content: `Quản trị viên đã cập nhật điều khoản hợp đồng B2B ${prep.contract.contractCode} theo góp ý. Vui lòng kiểm tra và ký số để tiếp tục.`,
            type: 'STAFFING_CONTRACT_REVISED',
            referenceId: id,
          });
        }

        return this.formatStaffingContract(updated);
      });
    } catch (error) {
      await this.safeDeleteDocumensoEnvelope(
        envelopeFields.documensoEnvelopeId,
      );
      throw error;
    }
  }

  async signStaffingContract(
    actor: AuthenticatedUser,
    id: string,
    dto: SignStaffingContractDto,
    ip: string,
  ): Promise<StaffingContractResponseDto> {
    return this.repository.transaction(async (session) => {
      const contract = await this.requireStaffingParty(session, id, actor, {
        lock: true,
      });

      if (todayInVietnam(new Date(contract.endDate)) < todayInVietnam()) {
        throw new BadRequestException(
          'Không thể ký hợp đồng đã quá hạn kết thúc',
        );
      }

      if (actor.role === 'HEALTHCARE_FACILITY') {
        if (contract.status !== 'PENDING_FACILITY_SIGNATURE') {
          throw new ConflictException(
            'Hợp đồng không ở trạng thái chờ Cơ sở y tế ký',
          );
        }

        if (this.documensoClient?.isConfigured()) {
          throw new ConflictException(
            'Hợp đồng nhân lực B2B đang được ký trên Documenso. Vui lòng ký trực tiếp trên Documenso thay vì ký thủ công.',
          );
        }

        const updated = session.updateStaffingContract
          ? await session.updateStaffingContract(id, {
              facilitySignedAt: new Date(),
              status: 'PENDING_ADMIN_SIGNATURE',
              ...(dto.signedPdfUrl ? { signedPdfUrl: dto.signedPdfUrl } : {}),
            })
          : await session.updateStaffingContractStatus(
              id,
              'PENDING_ADMIN_SIGNATURE',
              dto.signedPdfUrl,
            );

        await session.recordStaffingAudit(
          actor.id,
          'STAFFING_CONTRACT_FACILITY_SIGNED',
          id,
          ip,
        );

        const admins = await session.findAdminUsers();
        for (const admin of admins) {
          await session.createNotification({
            userId: admin.id,
            title: 'CSYT đã ký hợp đồng B2B — Chờ Admin ký kích hoạt',
            content: `${contract.facility.facilityName} đã ký hợp đồng B2B. Vui lòng ký bước 2 để kích hoạt hợp đồng.`,
            type: 'STAFFING_CONTRACT_FACILITY_SIGNED',
            referenceId: id,
          });
        }

        return this.formatStaffingContract(updated);
      }

      if (contract.status === 'PENDING_FACILITY_SIGNATURE') {
        throw new ConflictException(
          'Cơ sở y tế phải ký trước trước khi Quản trị viên ký kích hoạt.',
        );
      }
      if (contract.status !== 'PENDING_ADMIN_SIGNATURE') {
        throw new ConflictException(
          'Hợp đồng không ở trạng thái chờ Quản trị viên ký kích hoạt',
        );
      }

      const signedPdfUrl = dto.signedPdfUrl || contract.signedPdfUrl || null;
      if (contract.documensoEnvelopeId && !signedPdfUrl) {
        throw new BadRequestException(
          'Cần hoàn tất ký Documenso hoặc đính kèm link HTTPS của bản hợp đồng B2B đã ký.',
        );
      }

      if (this.documensoClient?.isConfigured()) {
        throw new ConflictException(
          'Hợp đồng nhân lực B2B đang được ký trên Documenso. Vui lòng hoàn tất ký trên Documenso; hệ thống không hỗ trợ ký thủ công.',
        );
      }

      const updated = session.updateStaffingContract
        ? await session.updateStaffingContract(id, {
            adminSignedAt: new Date(),
            status: 'ACTIVE',
            ...(signedPdfUrl ? { signedPdfUrl } : {}),
          })
        : await session.updateStaffingContractStatus(
            id,
            'ACTIVE',
            signedPdfUrl ?? undefined,
          );

      await session.recordStaffingAudit(
        actor.id,
        'STAFFING_CONTRACT_SIGNED',
        id,
        ip,
      );

      if (contract.facility.userId) {
        await session.createNotification({
          userId: contract.facility.userId,
          title: 'Hợp đồng B2B đã chính thức có hiệu lực',
          content: `Hợp đồng B2B ${contract.contractCode} đã được cả hai bên ký hoàn tất. Bạn có thể bắt đầu tạo tài khoản bác sĩ.`,
          type: 'STAFFING_CONTRACT_ACTIVE',
          referenceId: id,
        });
      }

      return this.formatStaffingContract(updated);
    });
  }

  async requestStaffingRevision(
    actor: AuthenticatedUser,
    id: string,
    dto: RejectStaffingContractDto,
    ip: string,
  ): Promise<StaffingContractResponseDto> {
    if (actor.role !== 'HEALTHCARE_FACILITY') {
      throw new ForbiddenException(
        'Chỉ đại diện Cơ sở y tế mới có quyền gửi yêu cầu chỉnh sửa hợp đồng B2B',
      );
    }

    const reason = (dto.rejectionReason ?? dto.reason ?? '').trim();
    if (reason.length < 5) {
      throw new BadRequestException(
        'Vui lòng nhập lý do yêu cầu chỉnh sửa tối thiểu 5 ký tự',
      );
    }

    const { contract } = await this.repository.transaction(async (session) => {
      const existing = await this.requireStaffingParty(session, id, actor);
      if (existing.status !== 'PENDING_FACILITY_SIGNATURE') {
        throw new ConflictException(
          'Chỉ có thể yêu cầu chỉnh sửa khi hợp đồng đang ở trạng thái chờ CSYT ký (PENDING_FACILITY_SIGNATURE)',
        );
      }
      return { contract: existing };
    });

    await this.safeDeleteDocumensoEnvelope(contract.documensoEnvelopeId);

    return this.repository.transaction(async (session) => {
      const updated = session.updateStaffingContract
        ? await session.updateStaffingContract(id, {
            status: 'REVISION_REQUESTED',
            revisionReason: reason,
            documensoEnvelopeId: null,
            documensoItemId: null,
            facilityDocumensoRecipientId: null,
            facilitySigningUrl: null,
            facilitySigningToken: null,
            adminDocumensoRecipientId: null,
            adminSigningUrl: null,
            adminSigningToken: null,
            facilitySignedAt: null,
            adminSignedAt: null,
          })
        : await session.updateStaffingContractStatus(id, 'REVISION_REQUESTED');

      await session.recordStaffingAudit(
        actor.id,
        'STAFFING_CONTRACT_REVISION_REQUESTED',
        id,
        ip,
      );

      const admins = await session.findAdminUsers();
      for (const admin of admins) {
        await session.createNotification({
          userId: admin.id,
          title: 'CSYT yêu cầu chỉnh sửa dự thảo hợp đồng B2B',
          content: `Cơ sở y tế ${contract.facility.facilityName} yêu cầu chỉnh sửa hợp đồng ${contract.contractCode}. Lý do: ${reason}`,
          type: 'STAFFING_CONTRACT_REVISION_REQUESTED',
          referenceId: id,
        });
      }

      return this.formatStaffingContract(updated);
    });
  }

  async rejectStaffingContract(
    actor: AuthenticatedUser,
    id: string,
    dto: RejectStaffingContractDto,
    ip: string,
  ): Promise<StaffingContractResponseDto> {
    return this.requestStaffingRevision(actor, id, dto, ip);
  }

  private resolveStaffingSigningEligibility(
    contract: any,
    signerRole: 'HEALTHCARE_FACILITY' | 'ADMIN',
  ) {
    const facilitySigned =
      Boolean(contract.facilitySignedAt) ||
      contract.status === 'PENDING_ADMIN_SIGNATURE' ||
      contract.status === 'ACTIVE';
    const adminSigned =
      Boolean(contract.adminSignedAt) || contract.status === 'ACTIVE';
    const alreadySigned =
      signerRole === 'HEALTHCARE_FACILITY' ? facilitySigned : adminSigned;

    let canSign = false;
    let waitingReason: string | undefined;

    if (contract.status === 'REVISION_REQUESTED') {
      waitingReason =
        'Hợp đồng đang chờ Quản trị viên chỉnh sửa điều khoản theo phản hồi của Cơ sở y tế.';
    } else if (
      contract.status === 'TERMINATED' ||
      contract.status === 'EXPIRED'
    ) {
      waitingReason = 'Hợp đồng đã chấm dứt hoặc hết hiệu lực.';
    } else if (signerRole === 'HEALTHCARE_FACILITY') {
      canSign =
        contract.status === 'PENDING_FACILITY_SIGNATURE' && !facilitySigned;
      if (!canSign && !facilitySigned) {
        waitingReason = 'Hợp đồng hiện không ở bước chờ Cơ sở y tế ký.';
      }
    } else {
      canSign = contract.status === 'PENDING_ADMIN_SIGNATURE' && !adminSigned;
      if (!canSign && !adminSigned) {
        waitingReason =
          contract.status === 'PENDING_FACILITY_SIGNATURE'
            ? 'Cần Cơ sở y tế ký bước 1 trước khi Quản trị viên ký kích hoạt.'
            : 'Hợp đồng hiện không ở bước chờ Quản trị viên ký.';
      }
    }

    const signingToken = canSign
      ? signerRole === 'HEALTHCARE_FACILITY'
        ? (contract.facilitySigningToken ?? null)
        : (contract.adminSigningToken ?? null)
      : null;
    const signingUrl = canSign
      ? signerRole === 'HEALTHCARE_FACILITY'
        ? (contract.facilitySigningUrl ?? null)
        : (contract.adminSigningUrl ?? null)
      : null;

    return {
      facilitySigned,
      adminSigned,
      alreadySigned,
      canSign,
      waitingReason,
      signingToken,
      signingUrl,
    };
  }

  async getStaffingSigningSession(actor: AuthenticatedUser, id: string) {
    const initial = await this.repository.transaction(async (session) => {
      const contract = await this.requireStaffingParty(session, id, actor);
      const role: 'HEALTHCARE_FACILITY' | 'ADMIN' =
        actor.role === 'ADMIN' ? 'ADMIN' : 'HEALTHCARE_FACILITY';

      const needsLazyProvision =
        contract.status === 'PENDING_FACILITY_SIGNATURE' &&
        !contract.documensoEnvelopeId &&
        this.isDocumensoConfigured();

      if (needsLazyProvision) {
        const adminUser = (await session.findFirstActiveAdminUser?.()) ?? {
          id: actor.id,
          email: 'admin@famidoc.vn',
          fullName: 'Đại diện Nền tảng FamiDoc',
        };
        return {
          mode: 'LAZY_PROVISION' as const,
          contract,
          role,
          adminUser,
        };
      }

      return {
        mode: 'DIRECT' as const,
        contract,
        role,
      };
    });

    let contract = initial.contract;
    if (initial.mode === 'LAZY_PROVISION') {
      const envelopeFields = await this.provisionB2bDocumensoEnvelope({
        contractId: contract.id,
        contractCode: contract.contractCode,
        createdAt: contract.createdAt,
        facility: contract.facility,
        adminUser: initial.adminUser,
        platformCommissionRate: Number(contract.platformCommissionRate),
        facilityRevenueRate: Number(contract.facilityRevenueRate),
        startDate: contract.startDate,
        endDate: contract.endDate,
        contractTerms: normalizeB2bSupplementaryTerms(contract.contractTerms),
      });

      if (envelopeFields.documensoEnvelopeId) {
        contract = await this.repository.transaction(async (session) => {
          const locked = await this.requireStaffingParty(session, id, actor, {
            lock: true,
          });
          if (locked.documensoEnvelopeId || !session.updateStaffingContract) {
            return locked;
          }
          return session.updateStaffingContract(id, envelopeFields);
        });
      }
    }

    const signerRole = initial.role;
    const {
      facilitySigned,
      adminSigned,
      alreadySigned,
      canSign,
      waitingReason,
      signingToken,
      signingUrl,
    } = this.resolveStaffingSigningEligibility(contract, signerRole);

    return {
      contractId: contract.id,
      contractCode: contract.contractCode,
      status: contract.status,
      signerRole,
      alreadySigned,
      canSign,
      ...(waitingReason ? { waitingReason } : {}),
      signingToken,
      signingUrl,
      facilitySigned,
      adminSigned,
      signedPdfUrl: contract.signedPdfUrl,
      documensoItemId: contract.documensoItemId ?? null,
      hasDocumensoPdf: Boolean(contract.documensoItemId),
    };
  }

  async syncStaffingDocumensoEnvelope(
    actor: AuthenticatedUser,
    id: string,
    ip: string,
  ) {
    await this.repository.transaction((session) =>
      this.requireStaffingParty(session, id, actor),
    );
    if (!this.documensoSync?.syncStaffingContractFromDocumenso) {
      throw new ConflictException('Dịch vụ đồng bộ Documenso chưa sẵn sàng');
    }
    return this.documensoSync.syncStaffingContractFromDocumenso(id, ip);
  }

  async downloadStaffingSignedPdf(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const contract = await this.repository.transaction((session) =>
      this.requireStaffingParty(session, id, actor),
    );
    if (!contract.documensoItemId) {
      throw new NotFoundException(
        'Hợp đồng B2B này chưa có tệp PDF trên hệ thống ký số Documenso',
      );
    }
    if (
      contract.status !== 'ACTIVE' ||
      !contract.facilitySignedAt ||
      !contract.adminSignedAt
    ) {
      throw new ConflictException(
        'Hợp đồng B2B chưa hoàn tất đủ 2 chữ ký tuần tự nên chưa thể tải PDF đã đóng dấu.',
      );
    }
    if (!this.documensoClient) {
      throw new ConflictException('Documenso client chưa được cấu hình');
    }
    const buffer = await this.documensoClient.downloadSignedItemPdf(
      contract.documensoItemId,
    );
    return {
      buffer,
      filename: `${contract.contractCode || contract.id}-signed.pdf`,
    };
  }

  async getStaffingTerminationImpact(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<StaffingTerminationImpactDto> {
    return this.repository.transaction(async (session) => {
      const contract = await this.requireStaffingParty(session, id, actor);
      const counts = (await session.getStaffingTerminationImpact?.(
        contract.facilityId,
      )) ?? {
        activeMedicalContracts: 0,
        pendingMedicalContracts: 0,
        openEncounters: 0,
        unsettledSettlements: 0,
        unsettledPaidInvoices: 0,
        activeOrOnboardingDoctors: 0,
        openComplaints: 0,
      };
      return this.buildStaffingImpactDto(contract, counts);
    });
  }

  async requestStaffingTermination(
    actor: AuthenticatedUser,
    id: string,
    dto: RequestStaffingTerminationDto,
    ip: string,
  ): Promise<StaffingContractResponseDto> {
    if (actor.role !== 'HEALTHCARE_FACILITY') {
      throw new ForbiddenException(
        'Chỉ Cơ sở y tế mới có quyền gửi đề nghị chấm dứt hợp đồng B2B đang hiệu lực',
      );
    }

    const reason = dto.reason.trim();
    if (reason.length < 5) {
      throw new BadRequestException(
        'Lý do đề nghị chấm dứt hợp đồng phải có ít nhất 5 ký tự',
      );
    }

    return this.repository.transaction(async (session) => {
      const contract = await this.requireStaffingParty(session, id, actor, {
        lock: true,
      });
      if (contract.status !== 'ACTIVE') {
        throw new ConflictException(
          'Chỉ có thể gửi yêu cầu chấm dứt khi hợp đồng đang ở trạng thái ACTIVE',
        );
      }

      const updated = session.updateStaffingContract
        ? await session.updateStaffingContract(id, {
            terminationRequestStatus: 'PENDING',
            terminationRequestReason: reason,
            terminationRequestedAt: new Date(),
          })
        : contract;

      await session.recordStaffingAudit(
        actor.id,
        'STAFFING_CONTRACT_TERMINATION_REQUESTED',
        id,
        ip,
      );

      const admins = await session.findAdminUsers();
      for (const admin of admins) {
        await session.createNotification({
          userId: admin.id,
          title: 'CSYT đề nghị chấm dứt hợp đồng B2B',
          content: `${contract.facility.facilityName} đã gửi yêu cầu chấm dứt hợp đồng ${contract.contractCode}. Lý do: ${reason}`,
          type: 'STAFFING_CONTRACT_TERMINATION_REQUESTED',
          referenceId: id,
        });
      }

      return this.formatStaffingContract(updated);
    });
  }

  private async cancelPreActivationStaffingDraft(
    session: ContractsSession,
    actorId: string,
    id: string,
    contract: any,
    reason: string,
    ip: string,
  ) {
    const updated = session.updateStaffingContract
      ? await session.updateStaffingContract(id, {
          status: 'TERMINATED',
          terminatedByUserId: actorId,
          terminatedReason: reason,
          terminatedAt: new Date(),
        })
      : await session.updateStaffingContractStatus(id, 'TERMINATED');

    await session.recordStaffingAudit(
      actorId,
      'STAFFING_CONTRACT_DRAFT_CANCELLED',
      id,
      ip,
    );

    if (contract.facility.userId) {
      await session.createNotification({
        userId: contract.facility.userId,
        title: 'Dự thảo hợp đồng B2B đã bị hủy',
        content: `Quản trị viên đã hủy dự thảo hợp đồng ${contract.contractCode}. Lý do: ${reason}`,
        type: 'STAFFING_CONTRACT_CANCELLED',
        referenceId: id,
      });
    }

    return {
      contract: updated,
      envelopeToCancel: contract.documensoEnvelopeId,
    };
  }

  async terminateStaffingContract(
    actor: AuthenticatedUser,
    id: string,
    dto: TerminateStaffingContractDto,
    ip: string,
  ): Promise<StaffingContractResponseDto> {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên nền tảng mới có quyền hủy dự thảo hoặc chấm dứt hợp đồng B2B',
      );
    }

    const reason = dto.reason.trim();
    if (reason.length < 5) {
      throw new BadRequestException(
        'Vui lòng nhập lý do hủy / chấm dứt tối thiểu 5 ký tự',
      );
    }

    const result = await this.repository.transaction(async (session) => {
      const contract = await this.requireStaffingParty(session, id, actor, {
        lock: true,
      });

      if (contract.status === 'TERMINATED' || contract.status === 'EXPIRED') {
        throw new ConflictException(
          'Hợp đồng đã chấm dứt hoặc hết hiệu lực trước đó',
        );
      }

      const isPreActivation = [
        'PENDING_FACILITY_SIGNATURE',
        'REVISION_REQUESTED',
        'PENDING_ADMIN_SIGNATURE',
      ].includes(contract.status);

      if (isPreActivation) {
        return this.cancelPreActivationStaffingDraft(
          session,
          actor.id,
          id,
          contract,
          reason,
          ip,
        );
      }

      const counts = (await session.getStaffingTerminationImpact?.(
        contract.facilityId,
      )) ?? {
        activeMedicalContracts: 0,
        pendingMedicalContracts: 0,
        openEncounters: 0,
        unsettledSettlements: 0,
        unsettledPaidInvoices: 0,
        activeOrOnboardingDoctors: 0,
        openComplaints: 0,
      };
      const impact = this.buildStaffingImpactDto(contract, counts);

      if (!dto.forReplacement && impact.hasBlockingDependencies && !dto.force) {
        throw new ConflictException({
          message:
            'Cơ sở y tế vẫn còn hợp đồng chăm sóc gia đình đang hoạt động hoặc lịch khám đang mở. Hãy bàn giao/hoàn tất trước hoặc bật xác nhận cưỡng chế kèm ghi chú bàn giao.',
          code: 'STAFFING_TERMINATION_BLOCKED',
          impact,
        });
      }

      if (
        !dto.forReplacement &&
        impact.hasBlockingDependencies &&
        dto.force &&
        !dto.handoverNotes?.trim()
      ) {
        throw new BadRequestException(
          'Khi cưỡng chế chấm dứt hợp đồng đang có hợp đồng 4 bên hoặc lịch khám hoạt động, bắt buộc nhập ghi chú phương án bàn giao (handoverNotes).',
        );
      }

      const fullReason = dto.handoverNotes?.trim()
        ? `${reason} | Phương án bàn giao: ${dto.handoverNotes.trim()}`
        : dto.forReplacement
          ? `[Thay thế hợp đồng] ${reason}`
          : reason;

      const updated = session.updateStaffingContract
        ? await session.updateStaffingContract(id, {
            status: 'TERMINATED',
            terminatedByUserId: actor.id,
            terminatedReason: fullReason,
            terminatedAt: new Date(),
            ...(contract.terminationRequestStatus === 'PENDING'
              ? { terminationRequestStatus: 'APPROVED' }
              : {}),
          })
        : await session.updateStaffingContractStatus(id, 'TERMINATED');

      await session.recordStaffingAudit(
        actor.id,
        'STAFFING_CONTRACT_TERMINATED',
        id,
        ip,
      );

      if (contract.facility.userId) {
        await session.createNotification({
          userId: contract.facility.userId,
          title: 'Hợp đồng B2B đã chấm dứt hiệu lực',
          content: `Hợp đồng B2B ${contract.contractCode} đã được chấm dứt bởi Quản trị viên. Lý do: ${fullReason}`,
          type: 'STAFFING_CONTRACT_TERMINATED',
          referenceId: id,
        });
      }

      return {
        contract: updated,
        envelopeToCancel: null as string | null,
      };
    });

    await this.safeDeleteDocumensoEnvelope(result.envelopeToCancel);
    return this.formatStaffingContract(result.contract);
  }

  async listStaffingContracts(
    actor: AuthenticatedUser,
    query: ListStaffingContractsDto,
  ): Promise<{ items: StaffingContractResponseDto[]; total: number }> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(50, Math.max(1, query.limit || 10));
    const skip = (page - 1) * limit;

    return this.repository.transaction(async (session) => {
      const where: Prisma.B2bStaffingContractWhereInput = {};

      if (actor.role === 'HEALTHCARE_FACILITY') {
        const facility = await session.findFacilityByUserId(actor.id);
        if (!facility) {
          return { items: [], total: 0 };
        }
        where.facilityId = facility.id;
      } else if (actor.role === 'ADMIN') {
        if (query.facilityId) {
          where.facilityId = query.facilityId;
        }
      } else {
        throw new ForbiddenException(
          'Bạn không có quyền xem hợp đồng nhân lực',
        );
      }

      if (query.status) {
        where.status = query.status;
      }

      const { items, total } = await session.listStaffingContracts(
        where,
        skip,
        limit,
      );

      return {
        items: items.map((item) => this.formatStaffingContract(item)),
        total,
      };
    });
  }

  async getStaffingContract(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<StaffingContractResponseDto> {
    return this.repository.transaction(async (session) => {
      const contract = await session.findStaffingContract(id);
      if (!contract) {
        throw new NotFoundException(
          'Không tìm thấy hợp đồng cung ứng nhân lực',
        );
      }

      if (
        actor.role === 'HEALTHCARE_FACILITY' &&
        contract.facility.userId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền xem hợp đồng của cơ sở y tế khác',
        );
      } else if (
        actor.role !== 'ADMIN' &&
        actor.role !== 'HEALTHCARE_FACILITY'
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền xem hợp đồng nhân lực',
        );
      }

      return this.formatStaffingContract(contract);
    });
  }

  async listMedicalContracts(
    actor: AuthenticatedUser,
    query: ListMedicalContractsQueryDto,
  ): Promise<{
    items: DetailedMedicalContract[];
    total: number;
    page: number;
    limit: number;
  }> {
    const page = Math.max(1, query?.page || 1);
    const limit = Math.min(100, Math.max(1, query?.limit || 10));
    const skip = (page - 1) * limit;

    return this.repository.transaction(async (session) => {
      const where: Prisma.MedicalContractWhereInput = {};

      if (query?.status) {
        where.contractStatus = query.status;
      }

      if (actor.role === 'FAMILY_REP') {
        let familyId = actor.familyUnitId;
        if (!familyId) {
          const family = await session.findFamilyByRepresentativeUserId(
            actor.id,
          );
          familyId = family?.id ?? null;
        }
        if (!familyId) {
          return { items: [], total: 0, page, limit };
        }
        where.familyId = familyId;
      } else if (actor.role === 'HEALTHCARE_FACILITY') {
        const facility = await session.findFacilityByUserId(actor.id);
        if (!facility) {
          return { items: [], total: 0, page, limit };
        }
        where.facilityId = facility.id;
      } else if (actor.role === 'DOCTOR') {
        const doctor = await session.findDoctorByUserId(actor.id);
        if (!doctor) {
          return { items: [], total: 0, page, limit };
        }
        where.doctorId = doctor.id;
      } else if (actor.role === 'ADMIN') {
        if (query?.facilityId) {
          where.facilityId = query.facilityId;
        }
      } else {
        throw new ForbiddenException(
          'Không có quyền xem danh sách hợp đồng y tế',
        );
      }

      const { items, total } = await session.listMedicalContracts(
        where,
        skip,
        limit,
      );

      return {
        items,
        total,
        page,
        limit,
      };
    });
  }

  async findMedicalContractById(
    actor: AuthenticatedUser,
    id: string,
    options?: FindMedicalContractOptions,
    ip?: string,
  ): Promise<DetailedMedicalContract> {
    const contract = await this.repository.transaction(async (session) => {
      const found = await session.findMedicalContractById(id);
      if (!found) {
        throw new NotFoundException('Không tìm thấy hợp đồng y tế');
      }

      // BE-P07: bổ sung breakdown phụ thu (additive) cho màn chi tiết hợp đồng.
      const activeChildRenewal =
        found.activeChildRenewal ??
        found.upgrades?.find(
          (u) =>
            u.contractStatus === 'PENDING_PAYMENT' ||
            u.contractStatus === 'PENDING_ACTIVATION',
        ) ??
        null;
      const snapshotPricing = (found.billingSnapshot as {
        pricing?: {
          facilityTier?: string | null;
          facilityTierLabel?: string | null;
          doctorGroupLabel?: string | null;
        };
      } | null)?.pricing;
      const labelMaps = snapshotPricing?.facilityTier
        ? await this.resolveSnapshotTierLabelMaps(snapshotPricing)
        : undefined;
      const withBreakdown = {
        ...found,
        activeChildRenewal,
        pricingBreakdown:
          buildPricingBreakdown(
            found.billingSnapshot as Parameters<
              typeof buildPricingBreakdown
            >[0],
            labelMaps,
          ) ?? null,
      } as DetailedMedicalContract;

      if (actor.role === 'ADMIN') {
        return withBreakdown;
      }

      let isAllowed = false;
      if (
        actor.role === 'FAMILY_REP' &&
        (found.familyUnit?.representativeUserId === actor.id ||
          found.familyId === actor.familyUnitId)
      ) {
        isAllowed = true;
      } else if (
        actor.role === 'HEALTHCARE_FACILITY' &&
        (found.facility?.userId === actor.id || found.facilityId === actor.id)
      ) {
        isAllowed = true;
      } else if (
        actor.role === 'DOCTOR' &&
        found.doctor &&
        (found.doctor.userId === actor.id || found.doctorId === actor.id)
      ) {
        isAllowed = true;
      }

      if (!isAllowed) {
        throw new ForbiddenException(
          'Bạn không có quyền truy cập thông tin hợp đồng này',
        );
      }

      return withBreakdown;
    });

    // Đồng bộ Documenso **ngoài** transaction đọc để không giữ transaction
    // serializable trong lúc chờ HTTP tới máy chủ ký điện tử.
    const needsSync =
      contract.contractStatus === 'PENDING_APPROVAL' &&
      Boolean(contract.documensoEnvelopeId) &&
      Boolean(this.documensoSync);

    if (!needsSync) {
      return contract;
    }

    const syncResult = await this.documensoSync!.syncContractIfNeeded(id, {
      force: Boolean(options?.forceSync),
      ipAddress: ip,
    });

    if (!syncResult) {
      return contract;
    }

    const refreshed = await this.repository.transaction((session) =>
      session.findMedicalContractById(id),
    );

    return refreshed ?? contract;
  }

  private computeAgeGroup(dob: Date | null): {
    age: number | null;
    ageGroup: PatientCareSummaryDto['ageGroup'];
  } {
    if (!dob || Number.isNaN(dob.getTime())) {
      return { age: null, ageGroup: 'UNKNOWN' };
    }
    const today = new Date();
    let age = today.getFullYear() - dob.getFullYear();
    const monthDiff = today.getMonth() - dob.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < dob.getDate())) {
      age--;
    }
    if (age < 0) age = 0;

    if (age < 13) return { age, ageGroup: 'CHILD' };
    if (age < 18) return { age, ageGroup: 'ADOLESCENT' };
    if (age < 60) return { age, ageGroup: 'ADULT' };
    return { age, ageGroup: 'ELDERLY' };
  }

  private assertCareNeedsSummaryAccess(
    actor: AuthenticatedUser,
    contract: any,
  ): void {
    if (actor.role === 'ADMIN') return;
    const closedStatuses = [
      'APPROVAL_REJECTED',
      'APPROVAL_EXPIRED',
      'TERMINATED',
      'CANCELLED',
    ];
    if (actor.role === 'DOCTOR') {
      if (
        !contract.doctor ||
        (contract.doctor.userId !== actor.id &&
          contract.doctorId !== actor.id)
      ) {
        throw new ForbiddenException(
          'Bác sĩ không được phân công cho hợp đồng này',
        );
      }
      if (closedStatuses.includes(String(contract.contractStatus))) {
        throw new ForbiddenException(
          'Hợp đồng đã đóng hoặc hết hiệu lực, không thể truy cập thông tin sức khỏe',
        );
      }
      return;
    }
    if (actor.role === 'HEALTHCARE_FACILITY') {
      if (
        contract.facility?.userId !== actor.id &&
        contract.facilityId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền truy cập thông tin chăm sóc của hợp đồng này',
        );
      }
      if (closedStatuses.includes(String(contract.contractStatus))) {
        throw new ForbiddenException(
          'Hợp đồng đã đóng hoặc hết hiệu lực, không thể truy cập thông tin sức khỏe',
        );
      }
      return;
    }
    if (actor.role === 'FAMILY_REP') {
      if (
        contract.familyUnit?.representativeUserId !== actor.id &&
        contract.familyId !== actor.familyUnitId
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền truy cập thông tin chăm sóc của hợp đồng này',
        );
      }
      return;
    }
    throw new ForbiddenException(
      'Bạn không có quyền truy cập thông tin chăm sóc của hợp đồng này',
    );
  }

  private formatMemberCareSummary(
    m: any,
    patientProfileMap: Map<string, any>,
    snapshotMemberMap?: Map<string, any>,
  ): PatientCareSummaryDto {
    const pid = m.patientId || m.patient?.id;
    const rawPatient = patientProfileMap.get(pid) || m.patient || {};
    const snapshotMember = snapshotMemberMap?.get(pid);
    const hasSnapshot = Boolean(
      snapshotMember &&
        (snapshotMember.fullName ||
          snapshotMember.dateOfBirth ||
          Array.isArray(snapshotMember.allergies) ||
          Array.isArray(snapshotMember.chronicConditions)),
    );
    // Khi đã có initialHealthSnapshot, chỉ đọc từ bản chụp bất biến để chỉnh sửa
    // sau này trên hồ sơ bệnh nhân không rò rỉ vào các trường từng để trống (null).
    const source = hasSnapshot ? snapshotMember : rawPatient;

    const rawDob = source?.dateOfBirth ?? null;
    const dob = rawDob ? new Date(rawDob) : null;
    const { age, ageGroup } = this.computeAgeGroup(dob);

    const allergies = (source?.allergies ?? []).map((a: any) => ({
      id: a.id,
      allergenType: a.allergenType,
      allergenName: a.allergenName,
      severity: a.severity,
      clinicalManifestation: a.clinicalManifestation ?? null,
    }));

    const chronicConditions = (source?.chronicConditions ?? []).map(
      (c: any) => ({
        id: c.id,
        conditionName: c.conditionName,
        icd10Code: c.icd10Code ?? null,
        clinicalStatus: c.clinicalStatus,
        notes: c.notes ?? null,
      }),
    );

    const documents = (source?.documents ?? []).map((d: any) => ({
      id: d.id,
      documentName: d.documentName,
      documentType: d.documentType,
      fileUrl: d.fileUrl,
      mimeType: d.mimeType ?? null,
      notes: d.notes ?? null,
      downloadPath:
        d.downloadPath ||
        (/^https?:\/\//i.test(d.fileUrl || '')
          ? d.fileUrl
          : `/api/v1/patients/${rawPatient.id || pid}/documents/${d.id}/file`),
      fileSizeKb: d.fileSizeKb,
      recordedDate: d.recordedDate,
    }));

    return {
      patientId: rawPatient.id || pid,
      fullName: source?.fullName || 'Thành viên',
      dateOfBirth: dob,
      age,
      ageGroup,
      gender: source?.gender ?? null,
      relationshipToHead: source?.relationshipToHead || 'MEMBER',
      bloodType: source?.bloodType ?? null,
      heightCm: source?.heightCm != null ? Number(source.heightCm) : null,
      weightKg: source?.weightKg != null ? Number(source.weightKg) : null,
      chronicDiseases: source?.chronicDiseases ?? null,
      currentMedications: source?.currentMedications ?? null,
      surgicalAndHospitalHistory: source?.surgicalAndHospitalHistory ?? null,
      noKnownChronicConditions: Boolean(
        snapshotMember?.noKnownChronicConditions,
      ),
      noKnownAllergies: Boolean(snapshotMember?.noKnownAllergies),
      verificationStatus:
        source?.verificationStatus ??
        rawPatient.verificationStatus ??
        'UNVERIFIED',
      verificationNote:
        source?.verificationNote ?? rawPatient.verificationNote ?? null,
      allergies,
      chronicConditions,
      documents,
    };
  }

  async getCareNeedsSummary(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<CareNeedsSummaryDto> {
    return this.repository.transaction(async (session) => {
      const contract = await session.findMedicalContractById(id);
      if (!contract) {
        throw new NotFoundException('Không tìm thấy hợp đồng y tế');
      }

      const isProposedReplacementDoctor =
        actor.role === 'DOCTOR' &&
        contract.doctor?.userId !== actor.id &&
        contract.doctorId !== actor.id &&
        typeof session.getTx === 'function' &&
        Boolean(
          await session.getTx()?.doctorContinuityIncident?.findFirst({
            where: {
              contractId: contract.id,
              status: { in: ['PENDING_DOCTOR_ACCEPT', 'PENDING_FAMILY_CONSENT'] },
              proposedDoctor: { userId: actor.id },
            },
            select: { id: true },
          }),
        );

      if (!isProposedReplacementDoctor) {
        this.assertCareNeedsSummaryAccess(actor, contract);
      }

      const snapshot = (contract as any).initialHealthSnapshot as
        | {
            householdScreening?: {
              specialConditions?: string[];
              careGoals?: string | null;
              additionalNotes?: string | null;
              ageGroups?: string[];
              careCategories?: string[];
            };
            clinicalAlerts?: string[];
            members?: any[];
          }
        | null
        | undefined;

      const snapshotMemberMap = new Map<string, any>(
        (snapshot?.members ?? []).map((m: any) => [m.patientId, m]),
      );

      const activeContractMembers = (contract.members || []).filter(
        (m: any) => !m.patient || m.patient.status !== 'INACTIVE',
      );

      const patientIds = activeContractMembers
        .map((m: any) => m.patientId || m.patient?.id)
        .filter(Boolean);

      let patients: any[] = [];
      if (session.findPatientsWithClinicalProfile && patientIds.length > 0) {
        patients = await session.findPatientsWithClinicalProfile(patientIds);
      }

      const patientProfileMap = new Map<string, any>(
        patients.map((p) => [p.id, p]),
      );

      const members: PatientCareSummaryDto[] = activeContractMembers
        .filter((m: any) => {
          const profile = patientProfileMap.get(m.patientId || m.patient?.id);
          return !profile || profile.status !== 'INACTIVE';
        })
        .map((m: any) =>
          this.formatMemberCareSummary(m, patientProfileMap, snapshotMemberMap),
        );

      const householdScreening = snapshot?.householdScreening
        ? {
            specialConditions: snapshot.householdScreening.specialConditions ?? [],
            careGoals: snapshot.householdScreening.careGoals ?? null,
            additionalNotes: snapshot.householdScreening.additionalNotes ?? null,
            ageGroups: snapshot.householdScreening.ageGroups ?? [],
            careCategories: snapshot.householdScreening.careCategories ?? [],
          }
        : null;

      const clinicalAlerts =
        snapshot?.clinicalAlerts ??
        this.buildClinicalAlerts({
          members,
          specialConditions: householdScreening?.specialConditions ?? [],
        });

      const familyAddress =
        (contract as { homeVisitAddress?: string | null }).homeVisitAddress?.trim() ||
        (contract.familyUnit as { homeAddress?: string | null } | undefined)?.homeAddress?.trim() ||
        null;

      return {
        contractId: contract.id,
        contractNumber: contract.contractNumber,
        familyId: contract.familyId,
        packageName:
          contract.servicePackage?.packageName ||
          (contract.billingSnapshot as any)?.packageName ||
          'Gói Chăm Sóc Sức Khỏe Gia Đình',
        familyAddress,
        careGroupName: (contract as any).careGroupName ?? null,
        isProxyRegistration: Boolean((contract as any).isProxyRegistration),
        homeVisitAddress: (contract as any).homeVisitAddress ?? null,
        onSiteContactName: (contract as any).onSiteContactName ?? null,
        onSiteContactPhone: (contract as any).onSiteContactPhone ?? null,
        onSiteContactRelation: (contract as any).onSiteContactRelation ?? null,
        contractStatus: contract.contractStatus,
        approvalDeadlineAt: (contract as any).approvalDeadlineAt ?? null,
        doctorReviewedAt: (contract as any).doctorReviewedAt ?? null,
        doctorReviewNote: (contract as any).doctorReviewNote ?? null,
        rejectionReason: (contract as any).rejectionReason ?? null,
        householdScreening,
        clinicalAlerts,
        initialHealthSnapshot: (snapshot as Record<string, unknown>) ?? null,
        totalMembers: members.length,
        members,
      };
    });
  }

  async getContractDocument(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<any> {
    return this.repository.transaction(async (session) => {
      const contract = await session.findMedicalContractById(id);
      if (!contract) {
        throw new NotFoundException('Không tìm thấy hợp đồng y tế');
      }

      if (actor.role === 'ADMIN') {
        // Admin allowed
      } else if (
        actor.role === 'FAMILY_REP' &&
        (contract.familyUnit?.representativeUserId === actor.id ||
          contract.familyId === actor.familyUnitId)
      ) {
        // Family allowed
      } else if (
        actor.role === 'HEALTHCARE_FACILITY' &&
        (contract.facility?.userId === actor.id ||
          contract.facilityId === actor.id)
      ) {
        // Facility allowed
      } else if (
        actor.role === 'DOCTOR' &&
        contract.doctor &&
        (contract.doctor.userId === actor.id || contract.doctorId === actor.id)
      ) {
        // Assigned doctor allowed
      } else {
        throw new ForbiddenException(
          'Bạn không có quyền truy cập văn bản hợp đồng này',
        );
      }

      let signatures = contract.signatures;
      if (!signatures || signatures.length === 0) {
        signatures = await session.findContractSignatures(contract.id);
      }

      const termsHash =
        signatures?.[0]?.termsHash || calculateContractTermsHash(contract);

      const renderedHtml = this.documentRenderer.renderHtml(
        { ...contract, termsHash },
        signatures,
      );
      const renderedSignatures =
        this.documentRenderer.renderSignatures(signatures);

      return {
        contractId: contract.id,
        contractNumber: contract.contractNumber,
        status: contract.contractStatus,
        termsHash,
        renderedHtml,
        signatures: renderedSignatures,
        parties: {
          family: {
            familyId: contract.familyId,
            familyName:
              (contract.familyUnit as any)?.familyName ||
              (contract.familyUnit as any)?.familyCode ||
              contract.familyUnit?.homeAddress,
            representativeUserId: contract.familyUnit?.representativeUserId,
          },
          facility: {
            facilityId: contract.facilityId,
            facilityName: contract.facility?.facilityName,
          },
          doctor: contract.doctor
            ? {
                doctorId: contract.doctor.id,
                doctorName: contract.doctor.doctorName,
                specialty: contract.doctor.specialty,
              }
            : null,
          platform: {
            name: 'Công ty Cổ phần Công nghệ Y tế FamiDoc',
            role: 'Platform Provider',
          },
        },
        members: (contract.members || []).map((m: any) => ({
          memberId: m.id,
          patientId: m.patientId,
          fullName: m.patient?.fullName,
          dateOfBirth: m.patient?.dateOfBirth,
          gender: m.patient?.gender,
          relationshipToHead: m.patient?.relationshipToHead,
        })),
      };
    });
  }

  private formatStaffingContract(contract: any): StaffingContractResponseDto {
    const facilitySigned =
      Boolean(contract.facilitySignedAt) ||
      contract.status === 'PENDING_ADMIN_SIGNATURE' ||
      contract.status === 'ACTIVE';
    const adminSigned =
      Boolean(contract.adminSignedAt) || contract.status === 'ACTIVE';

    return {
      id: contract.id,
      contractCode: contract.contractCode,
      facilityId: contract.facilityId,
      platformCommissionRate: Number(contract.platformCommissionRate),
      facilityRevenueRate: Number(contract.facilityRevenueRate),
      startDate: contract.startDate,
      endDate: contract.endDate,
      signedPdfUrl: contract.signedPdfUrl ?? null,
      contractTerms: contract.contractTerms ?? null,
      revisionReason: contract.revisionReason ?? null,
      documensoEnvelopeId: contract.documensoEnvelopeId ?? null,
      documensoItemId: contract.documensoItemId ?? null,
      facilitySignedAt: contract.facilitySignedAt ?? null,
      adminSignedAt: contract.adminSignedAt ?? null,
      facilitySigned,
      adminSigned,
      terminationRequestStatus: contract.terminationRequestStatus ?? null,
      terminationRequestReason: contract.terminationRequestReason ?? null,
      terminationRequestedAt: contract.terminationRequestedAt ?? null,
      terminatedReason: contract.terminatedReason ?? null,
      terminatedAt: contract.terminatedAt ?? null,
      status: contract.status,
      createdAt: contract.createdAt,
      updatedAt: contract.updatedAt,
      platformLegal: resolvePlatformLegalIdentity(),
      ...(contract.facility
        ? {
            facility: {
              id: contract.facility.id,
              facilityName: contract.facility.facilityName,
              licenseNumber: contract.facility.licenseNumber,
              licenseIssuer: contract.facility.licenseIssuer ?? null,
              licenseDate: contract.facility.licenseDate ?? null,
              taxCode: contract.facility.taxCode ?? null,
              address: contract.facility.address,
              hotline: contract.facility.hotline,
            },
          }
        : {}),
    };
  }

  // Lập điều khoản và tính phí trước; ở bước này chưa cộng người hoặc lượt khám.
  createContractAddendum(
    actor: AuthenticatedUser,
    id: string,
    dto: CreateContractAddendumDto,
  ) {
    return this.repository.transaction(async (session) => {
      const contract = await this.requirePartyContract(session, id, actor);
      if (!['FAMILY_REP', 'ADMIN'].includes(actor.role))
        throw new ForbiddenException(
          'Chỉ gia đình hoặc Quản trị viên mới được soạn phụ lục',
        );
      this.assertContractServing(contract);
      const requestKey = `${actor.id}:${dto.requestKey}`;
      const previous = await session.findAddendumByKey(requestKey);
      if (previous) {
        if (previous.contractId !== id || previous.addendumType !== dto.type)
          throw new ConflictException(
            'Khóa yêu cầu thuộc về một thay đổi khác',
          );
        const old = previous.termsSnapshot as Record<string, unknown>;
        if (
          (old.additionalMembers ?? 0) !== (dto.additionalMembers ?? 0) ||
          old.extraHomeVisits !== (dto.extraHomeVisits ?? 0)
        )
          throw new ConflictException(
            'Khóa yêu cầu đã được dùng lại với điều khoản khác',
          );
        return previous;
      }
      const terms = readFrozenContractTerms(
        contract.billingSnapshot,
        Number(contract.totalAmount),
      );
      let amount: number;
      const requestedAddendumPatientIds = Array.from(
        new Set((dto.patientIds ?? []).filter(Boolean)),
      );
      if (dto.type === 'QUOTA_EXPANSION') {
        if (
          dto.additionalMembers !== undefined ||
          requestedAddendumPatientIds.length > 0
        )
          throw new BadRequestException('Mở rộng lượt khám không thể thêm thành viên');
        // S4: lượt mua thêm cộng lượt còn lại phải xếp được trong phần kỳ hạn còn lại.
        assertRemainingVisitsFit(
          {
            remainingVisits:
              contract.remainingHomeVisits +
              contract.remainingTelehealth +
              dto.extraHomeVisits!,
            today: todayInVietnam(),
            endDate: contract.endDate,
          },
          'Mua thêm lượt khám',
        );
        amount = calculateHomeVisitAddendum(terms, dto.extraHomeVisits!);
      } else {
        if (dto.extraHomeVisits !== undefined)
          throw new BadRequestException('Thêm thành viên không làm tăng số lượt khám');
        if (await session.hasPendingMemberAddendum(id))
          throw new ConflictException(
            'Vui lòng hoàn tất hoặc hủy phụ lục thêm thành viên đang chờ trước',
          );
        const added = dto.additionalMembers!;
        const newCount = contract.memberCount + added;
        if (newCount > Math.min(6, terms.members.maxCount))
          throw new BadRequestException(
            'Gói chỉ hỗ trợ tối đa sáu thành viên gia đình',
          );

        const enrolledMembers = session.findContractMembers
          ? await session.findContractMembers(contract.id)
          : null;
        if (requestedAddendumPatientIds.length > added) {
          throw new BadRequestException(
            'Số thành viên bổ sung vượt quá số suất mua thêm trong phụ lục',
          );
        }
        if (requestedAddendumPatientIds.length > 0) {
          const validPatients = await session.findPatientsByIdsAndFamilyId(
            requestedAddendumPatientIds,
            contract.familyId,
          );
          if (validPatients.length !== requestedAddendumPatientIds.length) {
            throw new BadRequestException(
              'Tất cả thành viên bổ sung phải thuộc hộ gia đình của hợp đồng',
            );
          }
          const alreadyInContract = new Set(
            (enrolledMembers ?? []).map((m) => m.id),
          );
          if (requestedAddendumPatientIds.some((pid) => alreadyInContract.has(pid))) {
            throw new BadRequestException(
              'Thành viên bổ sung đã có mặt trong hợp đồng này',
            );
          }
          await this.assertFamilyContractCapacityAndNoPatientOverlap(
            session,
            contract.familyId,
            requestedAddendumPatientIds,
            { exceptContractId: contract.id, skipCapacityCheck: true },
          );
        }

        const effectiveMemberCount =
          enrolledMembers !== null &&
          (enrolledMembers.length > 0 || requestedAddendumPatientIds.length > 0)
            ? enrolledMembers.length + requestedAddendumPatientIds.length
            : await session.countFamilyMembers(contract.familyId);
        if (newCount < effectiveMemberCount)
          throw new BadRequestException(
            'Vui lòng mua đủ suất bổ sung cho các thành viên trong hợp đồng',
          );
        // Chỉ tính phí phần vượt số người đã nằm trong giá gói. Không tính lại tiền người cũ.
        const billableCount =
          Math.max(0, newCount - terms.members.includedCount) -
          Math.max(0, contract.memberCount - terms.members.includedCount);
        amount = calculateMemberAddendum(
          terms,
          billableCount,
          contract.startDate,
          contract.endDate,
          todayInVietnam(),
        );
      }
      const snapshot = {
        familyId: contract.familyId,
        facilityId: contract.facilityId,
        doctorId: contract.doctorId,
        type: dto.type,
        additionalMembers: dto.additionalMembers ?? 0,
        ...(requestedAddendumPatientIds.length > 0
          ? { memberIds: requestedAddendumPatientIds }
          : {}),
        previousMemberCount: contract.memberCount,
        newMemberCount: contract.memberCount + (dto.additionalMembers ?? 0),
        extraHomeVisits: dto.extraHomeVisits ?? 0,
        extraTelehealth: 0,
        additionalAmountVnd: amount,
        calculatedOn: todayInVietnam().toISOString(),
        contractEnd: contract.endDate.toISOString(),
      };
      const addendum = await session.createAddendum({
        contractId: id,
        addendumNumber: 'AD' + randomUUID().replaceAll('-', '').toUpperCase(),
        addendumType: dto.type,
        additionalAmount: amount,
        extraHomeVisits: dto.extraHomeVisits ?? 0,
        extraTelehealth: 0,
        termsSnapshot: snapshot,
        termsHash: createTermsHash({ contractId: id, ...snapshot }),
        requestKey,
      });
      await session.recordChange(
        actor.id,
        contract,
        'CREATE_CONTRACT_ADDENDUM',
        addendum.id,
      );
      return addendum;
    });
  }
  /** Gia hạn theo hạng CÓ HIỆU LỰC hiện tại của bác sĩ, kèm cờ báo thay đổi hạng. */
  private async resolveRenewalTierSurcharge(
    oldTerms: ReturnType<typeof readFrozenContractTerms>,
    doctorId: string | null,
  ): Promise<{
    tier?: TierSurchargeSelection;
    tierChanged: boolean;
    requestedTiers: {
      facilityTier: FacilityTier | null;
      doctorGroup: DoctorPriceGroup | null;
    } | null;
    actualTiers: {
      facilityTier: FacilityTier;
      doctorGroup: DoctorPriceGroup;
    } | null;
  }> {
    const { facilityTier, doctorGroup } = oldTerms.pricing as {
      facilityTier?: FacilityTier | null;
      doctorGroup?: DoctorPriceGroup | null;
    };
    const requestedTiers =
      facilityTier || doctorGroup
        ? { facilityTier: facilityTier ?? null, doctorGroup: doctorGroup ?? null }
        : null;
    if (!this.pricingPolicy || !doctorId) {
      return { tierChanged: false, requestedTiers, actualTiers: null };
    }
    const profile = await this.pricingPolicy.doctorPricingProfile(doctorId);
    if (!profile) {
      return { tierChanged: false, requestedTiers, actualTiers: null };
    }
    const policy = await this.pricingPolicy.getActive();
    const actualTiers = {
      facilityTier: profile.facilityTier,
      doctorGroup: profile.doctorGroup,
    };
    // Chỉ báo thay đổi khi hợp đồng cũ có chốt hạng để so sánh.
    const tierChanged = Boolean(
      requestedTiers &&
        ((requestedTiers.facilityTier !== null &&
          requestedTiers.facilityTier !== actualTiers.facilityTier) ||
          (requestedTiers.doctorGroup !== null &&
            requestedTiers.doctorGroup !== actualTiers.doctorGroup)),
    );
    return {
      tier: this.pricingPolicy.resolve(
        policy,
        profile.facilityTier,
        profile.doctorGroup,
      ),
      tierChanged,
      requestedTiers,
      actualTiers,
    };
  }

  private buildRenewalQuoteForPackage(
    pkg: any,
    memberCount: number,
    videoConsultationsOverride?: number,
    tierSurcharge?: TierSurchargeSelection,
  ) {
    return calculateCarePackageQuote(
      {
        id: pkg.id,
        code: pkg.lineageCode,
        version: pkg.version,
        name: pkg.packageName,
        description: pkg.description,
        durationMonths: pkg.durationMonths,
        priceVnd: moneyToNumber(pkg.basePrice),
        includedMembers: pkg.includedMembers,
        maxMembers: pkg.maxMembers,
        additionalMemberMonthlyPriceVnd: moneyToNumber(
          pkg.additionalMemberMonthlyPrice,
        ),
        quotaPeriod: pkg.quotaPeriod as QuotaPeriod,
        videoQuotaPolicy:
          pkg.videoQuotaPolicy === 'CONTRACT' ? 'CONTRACT' : undefined,
        quotas: {
          homeVisits: pkg.periodicVisitsQuota,
          videoConsultations: pkg.telehealthQuota,
        },
        currency: 'VND',
        status: CarePackageStatus.ACTIVE,
        createdAt: pkg.createdAt.toISOString(),
        updatedAt: pkg.updatedAt.toISOString(),
        publishedAt: pkg.publishedAt?.toISOString() ?? null,
        retiredAt: null,
      },
      memberCount,
      videoConsultationsOverride !== undefined || tierSurcharge
        ? {
            ...(videoConsultationsOverride !== undefined
              ? { videoConsultations: videoConsultationsOverride }
              : {}),
            ...(tierSurcharge ? { tierSurcharge } : {}),
          }
        : undefined,
    );
  }

  private async resolveRenewalPackageAndDoctor(
    session: ContractsSession,
    old: ChangeContract,
    caseType: RenewalCaseType | null,
    oldTerms: ReturnType<typeof readFrozenContractTerms>,
    blockingReasons: RenewalBlockingItem[],
  ): Promise<{ pkg: any; suggestBuyNew: boolean }> {
    let suggestBuyNew = false;
    const lineageCode =
      old.servicePackage?.lineageCode ?? oldTerms.package.code;
    const pkg =
      session.findActivePackageByLineage && lineageCode
        ? await session.findActivePackageByLineage(lineageCode)
        : old.packageId
          ? await session.findPackage(old.packageId)
          : null;

    if (!pkg || pkg.status !== 'ACTIVE' || pkg.deletedAt) {
      blockingReasons.push({
        code: 'PACKAGE_UNAVAILABLE',
        message:
          'Gói dịch vụ hiện tại đã ngừng cung cấp. Vui lòng chọn mua gói mới.',
      });
      suggestBuyNew = true;
    }

    if (!old.doctorId) {
      blockingReasons.push({
        code: 'DOCTOR_INACTIVE',
        message: 'Hợp đồng chưa có bác sĩ phụ trách hợp lệ.',
      });
      suggestBuyNew = true;
    } else if (session.lockDoctorAndCountActiveAndHeld) {
      const doctorPanel = await session.lockDoctorAndCountActiveAndHeld(
        old.doctorId,
      );
      const docStatus =
        doctorPanel?.doctor?.onboardingStatus ?? old.doctor?.onboardingStatus;
      const docUserStatus =
        (doctorPanel?.doctor as { user?: { status?: string } | null } | undefined)
          ?.user?.status ??
        (old.doctor as { user?: { status?: string } | null } | undefined)?.user
          ?.status;
      const docAccepting =
        (doctorPanel?.doctor as { acceptingNewContracts?: boolean } | undefined)
          ?.acceptingNewContracts ??
        (old.doctor as { acceptingNewContracts?: boolean } | undefined)
          ?.acceptingNewContracts;
      if (
        !doctorPanel ||
        docStatus !== 'ACTIVE' ||
        (docUserStatus && docUserStatus !== 'ACTIVE') ||
        docAccepting === false
      ) {
        blockingReasons.push({
          code: 'DOCTOR_INACTIVE',
          message:
            docAccepting === false
              ? 'Bác sĩ phụ trách hiện đang tạm ngừng tiếp nhận hợp đồng mới. Vui lòng mua gói mới để chọn bác sĩ khác.'
              : 'Bác sĩ phụ trách hiện không còn hoạt động. Vui lòng mua gói mới để chọn bác sĩ khác.',
        });
        suggestBuyNew = true;
      } else if (caseType === 'CASE_B') {
        const maxCap =
          typeof doctorPanel.doctor?.maxPanelCapacity === 'number' &&
          doctorPanel.doctor.maxPanelCapacity > 0
            ? doctorPanel.doctor.maxPanelCapacity
            : DEFAULT_MAX_PANEL_CAPACITY;
        if (doctorPanel.activeAndHeldCount >= maxCap) {
          blockingReasons.push({
            code: 'DOCTOR_PANEL_FULL',
            message:
              'Bác sĩ phụ trách đã đủ số gia đình tối đa. Vui lòng mua gói mới để chọn bác sĩ khác.',
          });
          suggestBuyNew = true;
        }
      }
    } else if (
      old.doctor &&
      (((old.doctor as { onboardingStatus?: string }).onboardingStatus &&
        (old.doctor as { onboardingStatus?: string }).onboardingStatus !==
          'ACTIVE') ||
        ((old.doctor as { user?: { status?: string } | null }).user?.status &&
          (old.doctor as { user?: { status?: string } | null }).user?.status !==
            'ACTIVE') ||
        (old.doctor as { acceptingNewContracts?: boolean })
          .acceptingNewContracts === false)
    ) {
      blockingReasons.push({
        code: 'DOCTOR_INACTIVE',
        message:
          (old.doctor as { acceptingNewContracts?: boolean })
            .acceptingNewContracts === false
            ? 'Bác sĩ phụ trách hiện đang tạm ngừng tiếp nhận hợp đồng mới. Vui lòng mua gói mới.'
            : 'Bác sĩ phụ trách hiện không còn hoạt động. Vui lòng mua gói mới.',
      });
      suggestBuyNew = true;
    }

    return { pkg, suggestBuyNew };
  }

  private async evaluateRenewalContext(
    session: ContractsSession,
    old: ChangeContract,
    now = new Date(),
  ) {
    const today = todayInVietnam(now);
    const graceDays = session.getRenewalGraceDays
      ? await session.getRenewalGraceDays()
      : clampRenewalGraceDays(process.env.CONTRACT_RENEWAL_GRACE_DAYS);
    const blockingReasons: RenewalBlockingItem[] = [];
    let suggestBuyNew = false;
    let caseType: RenewalCaseType | null = null;

    const graceEndDate = computeGraceEndDate(old.endDate, graceDays);
    const graceEndsAt = formatIsoDate(graceEndDate);

    if (old.contractStatus === 'TERMINATED') {
      blockingReasons.push({
        code: 'CONTRACT_TERMINATED',
        message:
          'Hợp đồng đã bị chấm dứt nên không thể gia hạn. Vui lòng mua gói mới.',
      });
      suggestBuyNew = true;
    } else if (old.contractStatus === 'ACTIVE') {
      caseType = 'CASE_A';
    } else if (old.contractStatus === 'EXPIRED') {
      if (today.getTime() > graceEndDate.getTime()) {
        blockingReasons.push({
          code: 'GRACE_PERIOD_EXPIRED',
          message: `Hợp đồng đã quá thời gian ân hạn ${graceDays} ngày. Vui lòng mua gói mới.`,
        });
        suggestBuyNew = true;
      } else {
        caseType = 'CASE_B';
      }
    } else {
      blockingReasons.push({
        code: 'CONTRACT_NOT_ACTIVE_YET',
        message: 'Hợp đồng chưa có hiệu lực nên chưa thể gia hạn.',
      });
    }

    const existing = await session.findOpenUpgrade(old.id);
    if (existing) {
      blockingReasons.push({
        code: 'RENEWAL_ALREADY_EXISTS',
        message: 'Hợp đồng này đã có yêu cầu hoặc kỳ gia hạn kế tiếp đang mở.',
      });
    }

    const oldTerms = readFrozenContractTerms(
      old.billingSnapshot,
      Number(old.totalAmount),
    );
    const renewalTierInfo = await this.resolveRenewalTierSurcharge(
      oldTerms,
      old.doctorId,
    );
    const renewalTier = renewalTierInfo.tier;
    const pkgAndDoc = await this.resolveRenewalPackageAndDoctor(
      session,
      old,
      caseType,
      oldTerms,
      blockingReasons,
    );
    const pkg = pkgAndDoc.pkg;
    if (pkgAndDoc.suggestBuyNew) suggestBuyNew = true;

    const pendingTermination = session.findPendingTermination
      ? await session.findPendingTermination(old.id)
      : null;
    if (pendingTermination) {
      blockingReasons.push({
        code: 'PENDING_TERMINATION_REQUEST',
        message:
          'Hợp đồng đang có yêu cầu chấm dứt chờ xử lý nên tạm thời không thể gia hạn.',
      });
    }

    const pendingMemberAddendum = session.hasPendingMemberAddendum
      ? await session.hasPendingMemberAddendum(old.id)
      : false;
    if (pendingMemberAddendum) {
      blockingReasons.push({
        code: 'PENDING_MEMBER_ADDENDUM',
        message:
          'Hợp đồng đang có phụ lục thêm thành viên chờ thanh toán. Vui lòng hoàn tất hoặc hủy phụ lục trước khi gia hạn.',
      });
    }

    const contractMembers = session.findContractMembers
      ? await session.findContractMembers(old.id)
      : [];
    const activePatients =
      contractMembers.length > 0
        ? contractMembers
        : session.findActivePatientsByFamilyId
          ? await session.findActivePatientsByFamilyId(old.familyId)
          : [];
    const memberCount =
      activePatients.length > 0
        ? activePatients.length
        : await session.countFamilyMembers(old.familyId);
    if (memberCount < 1) {
      blockingReasons.push({
        code: 'NO_ACTIVE_MEMBERS',
        message: 'Gia đình chưa có hồ sơ thành viên đang hoạt động.',
      });
    }

    let expectedStartDateObj: Date | null = null;
    let expectedEndDateObj: Date | null = null;
    let paymentDeadlineAt: Date | null = null;
    if (caseType && pkg) {
      expectedStartDateObj =
        caseType === 'CASE_A'
          ? new Date(toVnCalendarMidnight(old.endDate).getTime() + 86_400_000)
          : today;
      expectedEndDateObj = addContractMonths(
        expectedStartDateObj,
        pkg.durationMonths,
      );
      paymentDeadlineAt = computeRenewalPaymentDeadline(
        now,
        caseType,
        old.endDate,
        graceDays,
      );
    }

    const quote =
      pkg && memberCount >= 1
        ? this.buildRenewalQuoteForPackage(
            pkg,
            memberCount,
            pkg.videoQuotaPolicy === 'CONTRACT'
              ? Math.max(1, oldTerms.benefits.quotas.videoConsultations || 1)
              : undefined,
            renewalTier,
          )
        : null;

    const expectedStartDate = expectedStartDateObj
      ? formatIsoDate(expectedStartDateObj)
      : null;
    const expectedEndDate = expectedEndDateObj
      ? formatIsoDate(expectedEndDateObj)
      : null;

    const termsHash =
      pkg && quote && expectedStartDate && expectedEndDate
        ? computeRenewalTermsHash({
            sourceContractId: old.id,
            packageId: pkg.id,
            totalPriceVnd: quote.pricing.totalPriceVnd,
            expectedStartDate,
            expectedEndDate,
            memberIds: activePatients.map((p) => p.id),
          })
        : null;

    const eligible = blockingReasons.length === 0;
    const preview: ContractRenewalPreview = {
      sourceContractId: old.id,
      sourceContractNumber: old.contractNumber,
      sourceStatus: old.contractStatus,
      eligible,
      suggestBuyNew,
      caseType,
      graceDays,
      graceEndsAt,
      expectedStartDate,
      expectedEndDate,
      paymentDeadlineAt: paymentDeadlineAt?.toISOString() ?? null,
      blockingReasons,
      existingRenewal: existing
        ? {
            id: existing.id,
            contractNumber: existing.contractNumber,
            contractStatus: existing.contractStatus,
          }
        : null,
      package: pkg
        ? {
            id: pkg.id,
            code: pkg.lineageCode,
            name: pkg.packageName,
            durationMonths: pkg.durationMonths,
            quotas: {
              homeVisits: pkg.periodicVisitsQuota,
              videoConsultations:
                quote?.benefits.quotas.videoConsultations ??
                pkg.telehealthQuota,
            },
          }
        : null,
      doctor: old.doctor
        ? {
            id: old.doctor.id,
            fullName:
              (old.doctor as { user?: { fullName?: string } }).user?.fullName ??
              (old.doctor as { fullName?: string }).fullName ??
              'Bác sĩ phụ trách',
          }
        : null,
      facility: old.facility
        ? {
            id: old.facility.id,
            name: old.facility.facilityName,
          }
        : null,
      members: activePatients.map((p) => ({
        id: p.id,
        fullName: p.fullName,
        relationshipToRep: p.relationshipToRep,
      })),
      pricing: quote
        ? {
            basePriceVnd: quote.pricing.basePriceVnd,
            additionalMembersTotalVnd: quote.pricing.additionalMembersTotalVnd,
            totalPriceVnd: quote.pricing.totalPriceVnd,
            currency: 'VND',
            tierChanged: renewalTierInfo.tierChanged,
            requestedTiers: renewalTierInfo.requestedTiers,
            actualTiers: renewalTierInfo.actualTiers,
            pricingBreakdown:
              buildPricingBreakdown({
                pricing: quote.pricing,
                benefits: quote.benefits,
              }) ?? null,
          }
        : null,
      termsHash,
    };

    return {
      preview,
      old,
      pkg,
      renewalTier,
      quote,
      activePatients,
      memberCount,
      expectedStartDateObj,
      expectedEndDateObj,
      paymentDeadlineAt,
      existing,
    };
  }

  getRenewalPreview(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<ContractRenewalPreview> {
    return this.repository.transaction(async (session) => {
      const old = await this.requirePartyContract(session, id, actor);
      if (!['FAMILY_REP', 'ADMIN'].includes(actor.role)) {
        throw new ForbiddenException(
          'Chỉ đại diện gia đình hoặc quản trị viên mới được xem thông tin gia hạn',
        );
      }
      const ctx = await this.evaluateRenewalContext(session, old, new Date());
      return ctx.preview;
    });
  }

  confirmContractRenewal(
    actor: AuthenticatedUser,
    id: string,
    dto: ConfirmContractRenewalDto,
    ip: string,
  ): Promise<ContractSummary> {
    return this.repository.transaction(async (session) => {
      if (!dto.acceptedTerms) {
        throw new BadRequestException(
          'Vui lòng xác nhận đồng ý điều khoản gia hạn hợp đồng.',
        );
      }
      const old = await this.requirePartyContract(session, id, actor);
      if (!['FAMILY_REP', 'ADMIN'].includes(actor.role)) {
        throw new ForbiddenException(
          'Chỉ đại diện gia đình hoặc quản trị viên mới được xác nhận gia hạn',
        );
      }
      const now = new Date();
      const ctx = await this.evaluateRenewalContext(session, old, now);
      if (ctx.existing) {
        if (ctx.existing.contractStatus === 'PENDING_PAYMENT') {
          return this.toContractSummary(ctx.existing);
        }
        throw new ConflictException(
          'Hợp đồng này đã có kỳ gia hạn đang xử lý hoặc chờ hiệu lực.',
        );
      }
      if (
        !ctx.preview.eligible ||
        !ctx.pkg ||
        !ctx.quote ||
        !ctx.expectedStartDateObj ||
        !ctx.expectedEndDateObj ||
        !ctx.paymentDeadlineAt
      ) {
        throw new ConflictException(
          ctx.preview.blockingReasons[0]?.message ??
            'Hợp đồng không đủ điều kiện gia hạn.',
        );
      }
      if (dto.termsHash !== ctx.preview.termsHash) {
        throw new ConflictException(
          'Thông tin giá hoặc thành viên đã thay đổi. Vui lòng tải lại bản xem trước gia hạn.',
        );
      }

      const renewalQuote =
        ctx.pkg.videoQuotaPolicy === 'CONTRACT' &&
        dto.videoConsultations !== undefined
          ? this.buildRenewalQuoteForPackage(
              ctx.pkg,
              ctx.memberCount,
              dto.videoConsultations,
              ctx.renewalTier,
            )
          : ctx.quote;

      const snapshot = {
        package: renewalQuote.package,
        members: renewalQuote.members,
        pricing: renewalQuote.pricing,
        benefits: renewalQuote.benefits,
        renewalConfirmation: {
          confirmedByUserId: actor.id,
          confirmedAt: now.toISOString(),
          ipAddress: ip.slice(0, 45),
          termsHash: dto.termsHash,
          caseType: ctx.preview.caseType,
        },
      };

      await this.assertFamilyContractCapacityAndNoPatientOverlap(
        session,
        old.familyId,
        ctx.activePatients.map((p) => p.id),
        {
          excludeSourceContractId: old.id,
          skipCapacityCheck: old.contractStatus === 'ACTIVE',
        },
      );

      const contractNumber =
        'MC' + randomUUID().replaceAll('-', '').toUpperCase();
      const item = await session.createUpgrade({
        contractNumber,
        familyId: old.familyId,
        facilityId: old.facilityId,
        doctorId: old.doctorId,
        packageId: ctx.pkg.id,
        totalAmount: renewalQuote.pricing.totalPriceVnd,
        remainingHomeVisits: ctx.pkg.periodicVisitsQuota,
        remainingTelehealth: renewalQuote.benefits.quotas.videoConsultations,
        startDate: ctx.expectedStartDateObj,
        endDate: ctx.expectedEndDateObj,
        contractStatus: 'PENDING_PAYMENT',
        holdExpiresAt: ctx.paymentDeadlineAt,
        billingSnapshot: snapshot as unknown as Prisma.InputJsonValue,
        memberCount: ctx.memberCount,
        isDemo: old.isDemo,
        upgradedFromId: old.id,
        homeVisitAddress:
          (old as { homeVisitAddress?: string | null }).homeVisitAddress ??
          null,
        careGroupName:
          (old as { careGroupName?: string | null }).careGroupName ?? null,
        isProxyRegistration: Boolean(
          (old as { isProxyRegistration?: boolean }).isProxyRegistration,
        ),
        onSiteContactName:
          (old as { onSiteContactName?: string | null }).onSiteContactName ??
          null,
        onSiteContactPhone:
          (old as { onSiteContactPhone?: string | null }).onSiteContactPhone ??
          null,
        onSiteContactRelation:
          (old as { onSiteContactRelation?: string | null })
            .onSiteContactRelation ?? null,
        documensoEnvelopeId: null,
        documensoItemId: null,
      });

      if (ctx.activePatients.length > 0 && session.createContractMembers) {
        await session.createContractMembers(
          item.id,
          ctx.activePatients.map((p) => p.id),
        );
      }

      await session.saveUpgradeSignature({
        contractId: item.id,
        termsHash: dto.termsHash,
        signerRole: 'FAMILY_REP',
        signerUserId: actor.id,
        signatureHash: createTermsHash({
          termsHash: dto.termsHash,
          userId: actor.id,
          ip: ip.slice(0, 45),
          at: now.toISOString(),
        }),
        ipAddress: ip.slice(0, 45),
      });

      await session.recordChange(
        actor.id,
        item,
        'CONFIRM_CONTRACT_RENEWAL',
        item.id,
      );

      return {
        ...this.toContractSummary(item),
        documensoEnvelopeId: null,
        documensoItemId: null,
        holdExpiresAt: ctx.paymentDeadlineAt,
      };
    });
  }

  // Gia hạn hợp đồng (R1–R9): giữ nguyên gói, cơ sở y tế và bác sĩ; không ký lại 4 bên.
  async createPackageUpgradeContract(
    actor: AuthenticatedUser,
    id: string,
    dto: CreatePackageUpgradeDto,
  ): Promise<ContractSummary> {
    return this.repository.transaction(async (session) => {
      const old = await this.requirePartyContract(session, id, actor);
      if (!['FAMILY_REP', 'ADMIN'].includes(actor.role)) {
        throw new ForbiddenException(
          'Chỉ gia đình hoặc Quản trị viên mới được yêu cầu hợp đồng thay thế',
        );
      }
      if (dto.kind === 'UPGRADE') {
        throw new BadRequestException(
          'Gia hạn hợp đồng phải giữ nguyên gói dịch vụ cũ theo quy tắc R6. Để đổi gói hoặc bác sĩ, vui lòng chấm dứt hợp đồng và mua mới.',
        );
      }
      const oldTerms = readFrozenContractTerms(
        old.billingSnapshot,
        Number(old.totalAmount),
      );
      if (dto.packageId) {
        const requestedPkg = await session.findPackage(dto.packageId);
        const matchesOldId = Boolean(
          old.packageId && dto.packageId === old.packageId,
        );
        const matchesLineage = Boolean(
          requestedPkg &&
          oldTerms.package.code &&
          requestedPkg.lineageCode === oldTerms.package.code,
        );
        if (!requestedPkg || (!matchesOldId && !matchesLineage)) {
          throw new BadRequestException(
            'Gia hạn hợp đồng phải giữ nguyên gói dịch vụ cũ theo quy tắc R6. Để đổi gói hoặc bác sĩ, vui lòng chấm dứt hợp đồng và mua mới.',
          );
        }
      }

      const now = new Date();
      const ctx = await this.evaluateRenewalContext(session, old, now);
      if (ctx.existing) {
        const agreedVideoVisits =
          readFrozenContractTerms(ctx.existing.billingSnapshot).benefits
            .videoQuotaPolicy === 'CONTRACT'
            ? readFrozenContractTerms(ctx.existing.billingSnapshot).benefits
                .quotas.videoConsultations
            : undefined;
        if (
          dto.videoConsultations !== undefined &&
          agreedVideoVisits !== dto.videoConsultations
        ) {
          throw new ConflictException(
            'Đã có hợp đồng thay thế với điều khoản video khác đang chờ xử lý',
          );
        }
        return this.toContractSummary(ctx.existing);
      }

      if (
        !ctx.preview.eligible ||
        !ctx.pkg ||
        !ctx.quote ||
        !ctx.expectedStartDateObj ||
        !ctx.expectedEndDateObj ||
        !ctx.paymentDeadlineAt
      ) {
        throw new ConflictException(
          ctx.preview.blockingReasons[0]?.message ??
            'Hợp đồng không đủ điều kiện gia hạn.',
        );
      }

      const videoAgreedInContract = ctx.pkg.videoQuotaPolicy === 'CONTRACT';
      if (videoAgreedInContract && dto.videoConsultations === undefined) {
        throw new BadRequestException(
          'Cần nhập số lượt video đã thỏa thuận cho gói này.',
        );
      }
      if (!videoAgreedInContract && dto.videoConsultations !== undefined) {
        throw new BadRequestException('Gói này có số lượt video cố định.');
      }

      const quote = videoAgreedInContract
        ? this.buildRenewalQuoteForPackage(
            ctx.pkg,
            ctx.memberCount,
            dto.videoConsultations,
            ctx.renewalTier,
          )
        : ctx.quote;

      const termsHash = ctx.preview.termsHash!;
      const snapshot = {
        package: quote.package,
        members: quote.members,
        pricing: quote.pricing,
        benefits: quote.benefits,
        renewalConfirmation: {
          confirmedByUserId: actor.id,
          confirmedAt: now.toISOString(),
          ipAddress: 'api-upgrade',
          termsHash,
          caseType: ctx.preview.caseType,
        },
      };
      await this.assertFamilyContractCapacityAndNoPatientOverlap(
        session,
        old.familyId,
        ctx.activePatients.map((p) => p.id),
        {
          excludeSourceContractId: old.id,
          skipCapacityCheck: old.contractStatus === 'ACTIVE',
        },
      );

      const contractNumber =
        'MC' + randomUUID().replaceAll('-', '').toUpperCase();
      const item = await session.createUpgrade({
        contractNumber,
        familyId: old.familyId,
        facilityId: old.facilityId,
        doctorId: old.doctorId,
        packageId: ctx.pkg.id,
        totalAmount: quote.pricing.totalPriceVnd,
        remainingHomeVisits: ctx.pkg.periodicVisitsQuota,
        remainingTelehealth: quote.benefits.quotas.videoConsultations,
        startDate: ctx.expectedStartDateObj,
        endDate: ctx.expectedEndDateObj,
        contractStatus: 'PENDING_PAYMENT',
        holdExpiresAt: ctx.paymentDeadlineAt,
        billingSnapshot: snapshot as unknown as Prisma.InputJsonValue,
        memberCount: ctx.memberCount,
        isDemo: old.isDemo,
        upgradedFromId: old.id,
        homeVisitAddress:
          (old as { homeVisitAddress?: string | null }).homeVisitAddress ??
          null,
        careGroupName:
          (old as { careGroupName?: string | null }).careGroupName ?? null,
        isProxyRegistration: Boolean(
          (old as { isProxyRegistration?: boolean }).isProxyRegistration,
        ),
        onSiteContactName:
          (old as { onSiteContactName?: string | null }).onSiteContactName ??
          null,
        onSiteContactPhone:
          (old as { onSiteContactPhone?: string | null }).onSiteContactPhone ??
          null,
        onSiteContactRelation:
          (old as { onSiteContactRelation?: string | null })
            .onSiteContactRelation ?? null,
        documensoEnvelopeId: null,
        documensoItemId: null,
      });

      if (ctx.activePatients.length > 0 && session.createContractMembers) {
        await session.createContractMembers(
          item.id,
          ctx.activePatients.map((p) => p.id),
        );
      }
      if (session.saveUpgradeSignature) {
        await session.saveUpgradeSignature({
          contractId: item.id,
          termsHash,
          signerRole: 'FAMILY_REP',
          signerUserId: actor.id,
          signatureHash: createTermsHash({
            termsHash,
            userId: actor.id,
            at: now.toISOString(),
          }),
          ipAddress: 'api-upgrade',
        });
      }
      await session.recordChange(
        actor.id,
        item,
        'CREATE_PACKAGE_UPGRADE_CONTRACT',
        item.id,
      );
      return {
        ...this.toContractSummary(item),
        documensoEnvelopeId: null,
        documensoItemId: null,
        holdExpiresAt: ctx.paymentDeadlineAt,
      };
    });
  }
  getContractChangeTerms(
    actor: AuthenticatedUser,
    id: string,
    addendumId?: string,
  ) {
    return this.repository.transaction(async (session) => {
      const contract = await this.requirePartyContract(session, id, actor);
      if (addendumId) {
        const item = await session.findAddendum(addendumId);
        if (!item || item.contractId !== id)
          throw new NotFoundException('Không tìm thấy phụ lục');
        return {
          id: item.id,
          termsHash: item.termsHash,
          terms: item.termsSnapshot,
          amountVnd: moneyToNumber(item.additionalAmount),
          status: item.status,
          signedRoles: item.signatures.map((s) => s.signerRole),
        };
      }
      return {
        id: contract.id,
        termsHash: calculateContractTermsHash(contract),
        terms: contract.billingSnapshot,
        memberCount: contract.memberCount,
        startDate: contract.startDate,
        endDate: contract.endDate,
        status: contract.contractStatus,
        signedRoles: (await session.findContractSignatures(id)).map(
          (s) => s.signerRole,
        ),
      };
    });
  }
  // Mỗi bên xác nhận bằng tài khoản của chính mình, theo đúng thứ tự trong hợp đồng.
  signContractAddendum(
    actor: AuthenticatedUser,
    id: string,
    addendumId: string,
    dto: SignContractChangeDto,
    ip: string,
  ) {
    return this.repository.transaction(async (session) => {
      const contract = await this.requirePartyContract(session, id, actor);
      this.assertContractServing(contract);
      const item = await session.findAddendum(addendumId);
      if (!item || item.contractId !== id)
        throw new NotFoundException('Không tìm thấy phụ lục');
      if (item.status !== 'PENDING_PAYMENT')
        throw new ConflictException(
          'Phụ lục không còn ở trạng thái chờ ký hoặc thanh toán',
        );
      const role = getContractSignerRole(contract, actor);
      this.validateAcceptance(dto, item.termsHash);
      const old = item.signatures.find((s) => s.signerRole === role);
      if (old) {
        if (old.signerUserId !== actor.id)
          throw new ConflictException('Vai trò này đã ký');
        return old;
      }
      this.assertSigningOrder(
        role,
        item.signatures.map((s) => s.signerRole),
      );
      // Lưu việc tài khoản đã xác nhận đúng bản điều khoản. Không giả chữ ký của bên còn lại.
      const signature = await session.saveAddendumSignature({
        contractId: id,
        addendumId,
        signerRole: role,
        signerUserId: actor.id,
        termsHash: item.termsHash,
        signatureHash: createTermsHash({
          termsHash: item.termsHash,
          userId: actor.id,
          at: new Date().toISOString(),
        }),
        ipAddress: ip.slice(0, 45),
      });
      if (
        item.signatures.length === 3 &&
        moneyToNumber(item.additionalAmount) === 0
      )
        await session.activateFreeAddendum(id, item.id);
      await session.recordChange(
        actor.id,
        contract,
        'SIGN_CONTRACT_ADDENDUM',
        item.id,
      );
      return signature;
    });
  }
  signUpgradedContract(
    actor: AuthenticatedUser,
    id: string,
    dto: SignContractChangeDto,
    ip: string,
  ) {
    return this.repository.transaction(async (session) => {
      const contract = await this.requirePartyContract(session, id, actor);
      if (!contract.upgradedFromId)
        throw new ConflictException(
          'Hợp đồng ban đầu phải dùng quy trình ký bốn bên',
        );
      const snapshotObj =
        contract.billingSnapshot &&
        typeof contract.billingSnapshot === 'object' &&
        !Array.isArray(contract.billingSnapshot)
          ? (contract.billingSnapshot as Record<string, unknown>)
          : null;
      if (
        snapshotObj?.renewalConfirmation != null ||
        !(contract as { documensoEnvelopeId?: string | null })
          .documensoEnvelopeId
      ) {
        throw new ConflictException(
          'Kỳ gia hạn hợp đồng không sử dụng quy trình ký 4 bên (R8).',
        );
      }
      if (
        !['PENDING_APPROVAL', 'PENDING_PAYMENT'].includes(
          contract.contractStatus,
        )
      )
        throw new ConflictException('Hợp đồng không ở trạng thái chờ ký');
      const hash = calculateContractTermsHash(contract);
      this.validateAcceptance(dto, hash);
      const role = getContractSignerRole(contract, actor);
      const signatures = await session.findContractSignatures(id);
      const previous = signatures.find((s) => s.signerRole === role);
      if (previous) {
        if (previous.signerUserId !== actor.id)
          throw new ConflictException('Vai trò này đã ký');
        return previous;
      }
      this.assertSigningOrder(
        role,
        signatures.map((s) => s.signerRole),
      );
      const item = await session.saveUpgradeSignature({
        contractId: id,
        termsHash: hash,
        signerRole: role,
        signerUserId: actor.id,
        signatureHash: createTermsHash({
          termsHash: hash,
          userId: actor.id,
          at: new Date().toISOString(),
        }),
        ipAddress: ip.slice(0, 45),
      });
      if (signatures.length === 3)
        await session.updateContractStatus(id, 'PENDING_PAYMENT');
      await session.recordChange(
        actor.id,
        contract,
        'SIGN_UPGRADED_CONTRACT',
        id,
      );
      return item;
    });
  }
  private async handleContractTerminationRequest(
    session: ContractsSession,
    actor: AuthenticatedUser,
    id: string,
    contract: ChangeContract,
    role: SignerRole,
    reason?: string,
  ) {
    if (!['FAMILY_REP', 'HEALTHCARE_FACILITY', 'ADMIN'].includes(actor.role))
      throw new ForbiddenException('Bạn không có quyền yêu cầu chấm dứt hợp đồng');
    if (['TERMINATED', 'EXPIRED'].includes(contract.contractStatus))
      throw new ConflictException('Hợp đồng đã kết thúc');
    const old = await session.findPendingTermination(id);
    if (old) {
      if (old.reason !== reason)
        throw new ConflictException(
          'Đang có một yêu cầu chấm dứt hợp đồng khác chờ xử lý',
        );
      return old;
    }
    const hash = createTermsHash({
      contractId: id,
      reason,
      amount: contract.totalAmount.toString(),
      endDate: contract.endDate.toISOString(),
    });
    const item = await session.createTermination({
      contractId: id,
      requestedByUserId: actor.id,
      reason: reason!,
      termsHash: hash,
      consents: [
        {
          role,
          userId: actor.id,
          acceptedAt: new Date().toISOString(),
          termsHash: hash,
        },
      ],
    });
    await session.recordChange(
      actor.id,
      contract,
      'REQUEST_CONTRACT_TERMINATION',
      item.id,
    );
    return item;
  }

  private async approveContractTermination(
    session: ContractsSession,
    actor: AuthenticatedUser,
    id: string,
    contract: ChangeContract,
    item: any,
    consents: TerminationConsent[],
  ) {
    if (actor.role !== 'ADMIN')
      throw new ForbiddenException('Chỉ Quản trị viên mới được duyệt chấm dứt hợp đồng');
    if (!contract.doctor || !contract.doctorId) {
      throw new BadRequestException('Hợp đồng chưa có bác sĩ phân công');
    }
    const required = [
      ['FAMILY_REP', contract.familyUnit.representativeUserId],
      ['HEALTHCARE_FACILITY', contract.facility.userId],
      ['ASSIGNED_DOCTOR', contract.doctor.userId],
    ];
    if (
      required.some(
        ([r, userId]) =>
          !consents.some(
            (c) =>
              c.role === r &&
              c.userId === userId &&
              c.termsHash === item.termsHash,
          ),
      )
    )
      throw new ConflictException(
        'Gia đình, cơ sở y tế và bác sĩ phụ trách phải đồng ý trước khi Quản trị viên duyệt',
      );
    await terminateContractInSession(
      session,
      { slotLedger: this.slotLedger },
      {
        actor,
        contractId: id,
        contract,
        reason: item.reason,
        childStatus: 'CANCELLED',
      },
    );
    const updated = await session.updateTermination(id, item.id, {
      status: 'APPROVED',
      decidedByUserId: actor.id,
      decidedAt: new Date().toISOString(),
      consents: [
        ...consents.filter((c) => c.role !== 'ADMIN'),
        {
          role: 'ADMIN',
          userId: actor.id,
          acceptedAt: new Date().toISOString(),
          termsHash: item.termsHash,
        },
      ] as unknown as Prisma.JsonValue,
    });
    await session.recordChange(
      actor.id,
      contract,
      'APPROVE_CONTRACT_TERMINATION',
      item.id,
    );
    return {
      ...updated,
      contractStatus: 'TERMINATED' as const,
      refundProcessed: false as const,
    };
  }

  // REQUEST chỉ tạo đề nghị (trừ FAMILY_REP tự hủy ngay ACTIVE/PENDING_ACTIVATION).
  // APPROVE của Admin mới thực sự đóng hợp đồng sau khi đủ đồng ý đối với luồng 3 bên.
  terminateContract(
    actor: AuthenticatedUser,
    id: string,
    dto: TerminateContractDto,
  ) {
    return this.repository.transaction(async (session) => {
      const contract = await this.requirePartyContract(session, id, actor);
      const role = getContractSignerRole(contract, actor);
      if (dto.action === 'REQUEST') {
        if (
          actor.role === 'FAMILY_REP' &&
          (contract.contractStatus === 'ACTIVE' ||
            contract.contractStatus === 'PENDING_ACTIVATION')
        ) {
          const reason = dto.reason?.trim() ?? '';
          if (!reason) {
            throw new BadRequestException(
              'Vui lòng nhập lý do hủy gói dịch vụ',
            );
          }
          await terminateContractInSession(
            session,
            { slotLedger: this.slotLedger },
            {
              actor,
              contractId: id,
              contract,
              reason,
              childStatus: 'TERMINATED',
            },
          );
          await session.recordChange(
            actor.id,
            contract,
            'FAMILY_SELF_TERMINATE_CONTRACT',
            id,
          );
          const tx = session.getTx?.();
          if (tx?.notification?.create) {
            const doctorUserId = contract.doctor?.userId;
            if (doctorUserId) {
              await tx.notification.create({
                data: {
                  userId: doctorUserId,
                  title: 'Gia đình đã hủy gói dịch vụ',
                  content: `Gia đình đã chủ động hủy hợp đồng ${contract.contractNumber}. Lý do: ${reason}`,
                  type: 'CONTRACT_TERMINATED',
                  referenceId: id,
                },
              });
            }
            const facilityUserId = contract.facility?.userId;
            if (facilityUserId && facilityUserId !== doctorUserId) {
              await tx.notification.create({
                data: {
                  userId: facilityUserId,
                  title: 'Gia đình đã hủy gói dịch vụ',
                  content: `Gia đình đã chủ động hủy hợp đồng ${contract.contractNumber}. Lý do: ${reason}`,
                  type: 'CONTRACT_TERMINATED',
                  referenceId: id,
                },
              });
            }
          }
          return {
            id,
            contractStatus: 'TERMINATED' as const,
            terminationReason: reason,
            refundProcessed: false as const,
          };
        }
        return this.handleContractTerminationRequest(
          session,
          actor,
          id,
          contract,
          role,
          dto.reason,
        );
      }
      const item = await session.findTermination(id, dto.requestId!);
      if (!item || item.contractId !== id)
        throw new NotFoundException('Không tìm thấy yêu cầu chấm dứt hợp đồng');
      if (item.status !== 'PENDING')
        throw new ConflictException(
          'Yêu cầu chấm dứt hợp đồng đã được quyết định',
        );
      if (dto.action === 'REJECT') {
        if (actor.role !== 'ADMIN')
          throw new ForbiddenException('Chỉ Quản trị viên mới được từ chối yêu cầu');
        const updated = await session.updateTermination(id, item.id, {
          status: 'REJECTED',
          decisionNotes: dto.reason,
          decidedByUserId: actor.id,
          decidedAt: new Date().toISOString(),
        });
        await session.recordChange(
          actor.id,
          contract,
          'REJECT_CONTRACT_TERMINATION',
          item.id,
        );
        return updated;
      }
      if (dto.termsHash !== item.termsHash)
        throw new ConflictException('Điều khoản chấm dứt hợp đồng đã thay đổi');
      const consents = item.consents as unknown as TerminationConsent[];
      if (dto.action === 'CONSENT') {
        if (consents.some((c) => c.role === role && c.userId === actor.id))
          return item;
        if (consents.some((c) => c.role === role))
          throw new ConflictException(
            'Một tài khoản khác đã đồng ý thay cho vai trò này',
          );
        const updated = await session.updateTermination(id, item.id, {
          consents: [
            ...consents,
            {
              role,
              userId: actor.id,
              acceptedAt: new Date().toISOString(),
              termsHash: item.termsHash,
            },
          ] as unknown as Prisma.JsonValue,
        });
        await session.recordChange(
          actor.id,
          contract,
          'CONSENT_CONTRACT_TERMINATION',
          item.id,
        );
        return updated;
      }
      return this.approveContractTermination(
        session,
        actor,
        id,
        contract,
        item,
        consents,
      );
    });
  }
  private toContractSummary(contract: ChangeContract): ContractSummary {
    // Chỉ trả điều khoản hợp đồng. Không trả user/passwordHash hay tài khoản ngân hàng từ include nội bộ.
    return {
      id: contract.id,
      contractNumber: contract.contractNumber,
      familyId: contract.familyId,
      facilityId: contract.facilityId,
      doctorId: contract.doctorId,
      packageId: contract.packageId,
      totalAmount: moneyToNumber(contract.totalAmount),
      remainingHomeVisits: contract.remainingHomeVisits,
      remainingTelehealth: contract.remainingTelehealth,
      startDate: contract.startDate,
      endDate: contract.endDate,
      contractStatus: contract.contractStatus,
      upgradedFromId: contract.upgradedFromId,
      memberCount: contract.memberCount,
      isDemo: contract.isDemo,
      homeVisitAddress:
        (contract as { homeVisitAddress?: string | null }).homeVisitAddress ??
        null,
      careGroupName:
        (contract as { careGroupName?: string | null }).careGroupName ?? null,
      isProxyRegistration: Boolean(
        (contract as { isProxyRegistration?: boolean }).isProxyRegistration,
      ),
      onSiteContactName:
        (contract as { onSiteContactName?: string | null }).onSiteContactName ??
        null,
      onSiteContactPhone:
        (contract as { onSiteContactPhone?: string | null })
          .onSiteContactPhone ?? null,
      onSiteContactRelation:
        (contract as { onSiteContactRelation?: string | null })
          .onSiteContactRelation ?? null,
      pricingBreakdown:
        buildPricingBreakdown(
          contract.billingSnapshot as Parameters<
            typeof buildPricingBreakdown
          >[0],
        ) ?? null,
    };
  }
  private async requirePartyContract(
    session: ContractsSession,
    id: string,
    actor: AuthenticatedUser,
  ) {
    const contract = await session.findContractForUpdate(id);
    if (!contract) throw new NotFoundException('Không tìm thấy hợp đồng');
    try {
      getContractSignerRole(contract, actor);
    } catch {
      throw new NotFoundException('Không tìm thấy hợp đồng');
    }
    return contract;
  }
  private validateAndNormalizeOnSiteContact(dto: {
    onSiteContactName?: string | null;
    onSiteContactPhone?: string | null;
    onSiteContactRelation?: string | null;
  }) {
    const onSiteContactName = dto.onSiteContactName?.trim() || null;
    const rawPhone = dto.onSiteContactPhone?.trim() || null;
    const onSiteContactPhone = rawPhone
      ? rawPhone.replace(/[\s.-]+/g, '')
      : null;
    const onSiteContactRelation = dto.onSiteContactRelation?.trim() || null;

    const hasAnyOnSiteField = Boolean(
      onSiteContactName || onSiteContactPhone || onSiteContactRelation,
    );
    if (!hasAnyOnSiteField) {
      return {
        onSiteContactName: null,
        onSiteContactPhone: null,
        onSiteContactRelation: null,
      };
    }

    if (!isValidOnSiteContactName(onSiteContactName)) {
      throw new BadRequestException(
        'Họ tên người liên hệ tại điểm khám phải từ 2 đến 100 ký tự, chỉ gồm chữ cái và khoảng trắng',
      );
    }
    if (!onSiteContactPhone || !VN_PHONE_REGEX.test(onSiteContactPhone)) {
      throw new BadRequestException(
        'Số điện thoại người liên hệ tại điểm khám không hợp lệ (di động 10 số bắt đầu bằng 03/05/07/08/09, cố định 11 số bắt đầu bằng 02, hoặc dạng +84)',
      );
    }

    return {
      onSiteContactName,
      onSiteContactPhone,
      onSiteContactRelation,
    };
  }

  private inferProxyRegistration(
    patientIds: string[],
    selectedPatients: Array<{ id: string; relationshipToHead?: string }>,
    initialHealthSnapshot: {
      members?: Array<{ relationshipToHead?: string | null }>;
    } | null,
  ): boolean {
    if (patientIds.length === 0) return false;
    const withRel = selectedPatients.filter(
      (p) => typeof p.relationshipToHead === 'string' && p.relationshipToHead.length > 0,
    );
    if (withRel.length > 0) {
      return !withRel.some((p) => p.relationshipToHead === 'SELF');
    }
    const snapshotMembersWithRel = (initialHealthSnapshot?.members ?? []).filter(
      (m) =>
        typeof m.relationshipToHead === 'string' &&
        m.relationshipToHead.length > 0,
    );
    if (snapshotMembersWithRel.length > 0) {
      return !snapshotMembersWithRel.some(
        (m) => m.relationshipToHead === 'SELF',
      );
    }
    return false;
  }

  // Chỉ bản nháp chưa thanh toán mới được hủy/thay thế; hóa đơn PAID khóa vĩnh viễn.
  /**
   * Luật đa hợp đồng dưới khóa FOR UPDATE trên family_units:
   * Không trùng patientId với bất kỳ hợp đồng đang mở nào khác (trừ hợp đồng nguồn khi gia hạn).
   * Không giới hạn số hợp đồng đang mở trên mỗi tài khoản gia đình.
   */
  private async assertFamilyContractCapacityAndNoPatientOverlap(
    session: ContractsSession,
    familyId: string,
    patientIds: string[],
    options?: {
      exceptContractId?: string;
      excludeSourceContractId?: string;
      skipCapacityCheck?: boolean;
    },
  ) {
    if (!session.findOpenContractsWithMembersForFamily) {
      return;
    }
    const openContracts = await session.findOpenContractsWithMembersForFamily(
      familyId,
      options?.exceptContractId,
    );

    if (patientIds.length > 0) {
      const requestedSet = new Set(patientIds);
      for (const open of openContracts) {
        if (
          options?.excludeSourceContractId &&
          open.id === options.excludeSourceContractId
        ) {
          continue;
        }
        const overlaps = open.members.filter((m) =>
          requestedSet.has(m.patientId),
        );
        if (overlaps.length > 0) {
          const names = overlaps
            .map((m) => m.fullName?.trim() || m.patientId)
            .join(', ');
          const label = open.careGroupName
            ? `${open.careGroupName} (${open.contractNumber})`
            : open.contractNumber;
          throw new ConflictException({
            code: 'PATIENT_ALREADY_IN_OPEN_CONTRACT',
            message: `Thành viên ${names} đang thuộc hợp đồng ${label} đang hiệu lực hoặc chờ xử lý. Mỗi thành viên chỉ được thuộc tối đa 1 hợp đồng đang mở.`,
            conflictingPatientIds: overlaps.map((m) => m.patientId),
            contractId: open.id,
            contractNumber: open.contractNumber,
          });
        }
      }
    }
  }
  private async requireReplaceableDraft(
    session: ContractsSession,
    contractId: string,
    familyId: string,
  ): Promise<ChangeContract> {
    const contract = await session.findContractForUpdate(contractId);
    if (!contract)
      throw new NotFoundException('Không tìm thấy hợp đồng cần hủy bản nháp');
    if (contract.familyId !== familyId) {
      throw new ForbiddenException(
        'Hợp đồng cần hủy không thuộc hộ gia đình hiện tại',
      );
    }
    if (
      !['PENDING_DOCTOR_REVIEW', 'PENDING_APPROVAL', 'PENDING_PAYMENT'].includes(
        contract.contractStatus,
      )
    ) {
      throw new ConflictException(
        'Chỉ có thể hủy hợp đồng đang ở trạng thái PENDING_DOCTOR_REVIEW, PENDING_APPROVAL hoặc PENDING_PAYMENT',
      );
    }
    if (await session.hasPaidInvoice(contractId)) {
      throw new ConflictException(
        'Hợp đồng đã có giao dịch thanh toán PAID, không thể hủy bản nháp',
      );
    }
    return contract;
  }
  private async terminateUnpaidDraft(
    session: ContractsSession,
    contract: ChangeContract,
    reason: string,
    actorId: string,
    action: string,
  ) {
    await session.updateContractStatus(
      contract.id,
      contract.upgradedFromId ? 'CANCELLED' : 'TERMINATED',
      reason,
    );
    await session.cancelPendingInvoices(contract.id);
    await session.clearDocumensoState?.(contract.id);
    const tx = session.getTx?.();
    if (tx && this.slotLedger?.releaseContractHolds) {
      await this.slotLedger.releaseContractHolds(tx, contract.id);
    }
    await session.recordChange(actorId, contract, action, contract.id);
  }
  private assertContractServing(contract: ChangeContract) {
    if (
      contract.contractStatus !== 'ACTIVE' ||
      contract.endDate <= todayInVietnam() ||
      contract.startDate > todayInVietnam()
    )
      throw new ConflictException('Hợp đồng hiện không còn trong thời gian phục vụ');
  }
  private validateAcceptance(dto: SignContractChangeDto, hash: string) {
    if (!dto.acceptedTerms)
      throw new BadRequestException('Cần có xác nhận đồng ý rõ ràng');
    if (dto.termsHash !== hash)
      throw new ConflictException('Vui lòng đọc và đồng ý với điều khoản hiện hành');
  }
  private assertSigningOrder(role: SignerRole, signed: SignerRole[]) {
    if (role === 'FAMILY_REP') {
      return;
    }
    if (!signed.includes('FAMILY_REP')) {
      throw new ConflictException(
        'Đại diện hộ gia đình (Bên A) phải ký hợp đồng trước khi các bên còn lại ký',
      );
    }
  }

  private isDocumensoConfigured(): boolean {
    if (!this.documensoClient) return false;
    return typeof this.documensoClient.isConfigured === 'function'
      ? this.documensoClient.isConfigured()
      : true;
  }

  private assertRealPartyDataIfStrict(
    contractInput: BuildDocumensoContractHtmlInput,
  ) {
    // Guard chặn dữ liệu thử nghiệm (DEMO / .invalid) ở thông tin 4 bên:
    // khi bật chế độ nghiêm ngặt thì từ chối khởi tạo TRƯỚC khi render PDF
    // và gọi Documenso để không phát hành hợp đồng pháp lý chứa dữ liệu mẫu.
    if (!isStrictRealPartyMode()) return;
    const validation = validateRealPartyContractData(
      buildDocumensoContractFieldValues(contractInput),
    );
    if (!validation.valid) {
      throw new BadRequestException(
        `Thông tin các bên hợp đồng chứa dữ liệu thử nghiệm chưa hợp lệ: ${validation.issues.join('; ')}`,
      );
    }
  }

  private async loadContractParties(
    session: ContractsSession,
    contract: ChangeContract,
  ) {
    const family = (contract.familyUnit as { representativeUser?: unknown })
      ?.representativeUser
      ? contract.familyUnit
      : ((await session.findFamilyById?.(contract.familyId)) ??
        contract.familyUnit);
    const facility = (contract.facility as { user?: unknown })?.user
      ? contract.facility
      : ((await session.findFacilityById?.(contract.facilityId)) ??
        contract.facility);
    const doctor = !contract.doctorId
      ? null
      : ((await session.findDoctorById?.(contract.doctorId)) ??
        contract.doctor ??
        null);
    const admin = (await session.findFirstActiveAdminUser?.()) ?? null;
    return { family, facility, doctor, admin };
  }

  private buildDocumensoRecipients(params: {
    family: any;
    facility: any;
    doctor: any;
    admin: {
      id?: string;
      email?: string | null;
      fullName?: string | null;
    } | null;
    familyId: string;
    facilityId: string;
  }): DocumensoRecipientInput[] {
    const { family, facility, doctor, admin, familyId, facilityId } = params;
    const facMeta = facility as {
      email?: string;
      representativeName?: string;
      user?: { email?: string; fullName?: string };
    };
    return [
      {
        role: 'FAMILY_REP',
        email:
          family?.representativeUser?.email ||
          `family-${familyId.slice(0, 8)}@famidoc.local`,
        name: family?.representativeUser?.fullName || 'Đại diện Hộ gia đình',
        externalId: family?.representativeUserId,
      },
      {
        role: 'HEALTHCARE_FACILITY',
        email:
          facMeta?.email ||
          facMeta?.user?.email ||
          `facility-${facilityId.slice(0, 8)}@famidoc.local`,
        name:
          facMeta?.representativeName ||
          facMeta?.user?.fullName ||
          facility?.facilityName ||
          'Cơ sở Y tế phối hợp',
        externalId: facility?.userId,
      },
      {
        role: 'ASSIGNED_DOCTOR',
        email:
          doctor?.user?.email ||
          `doctor-${(doctor?.id || facilityId).slice(0, 8)}@famidoc.local`,
        name:
          doctor?.doctorName ||
          doctor?.user?.fullName ||
          'Bác sĩ Gia đình phụ trách',
        externalId: doctor?.userId,
      },
      {
        role: 'ADMIN',
        email: admin?.email || 'admin@famidoc.online',
        name: admin?.fullName || 'Admin FamiDoc',
        externalId: admin?.id,
      },
    ];
  }

  private async resolveSnapshotTierLabelMaps(
    pricing?: {
      facilityTierLabel?: string | null;
      doctorGroupLabel?: string | null;
    } | null,
  ): Promise<TierLabelMaps | undefined> {
    if (pricing?.facilityTierLabel && pricing?.doctorGroupLabel) {
      return undefined;
    }
    if (typeof this.pricingPolicy?.getTierLabelMaps === 'function') {
      return this.pricingPolicy.getTierLabelMaps();
    }
    return undefined;
  }

  private buildContractInputFromContract(
    contract: ChangeContract,
    parties: { family: any; facility: any; doctor: any; admin: any },
    labelMaps?: TierLabelMaps,
  ): BuildDocumensoContractHtmlInput {
    const pkg = contract.servicePackage;
    const snapshot = (contract.billingSnapshot ?? {}) as {
      pricing?: {
        basePriceVnd?: number;
        additionalMembersTotalVnd?: number;
        additionalMemberTotalVnd?: number;
        totalPriceVnd?: number;
      };
      benefits?: { quotas?: { homeVisits?: number; videoConsultations?: number } };
    };
    const totalPriceVnd =
      snapshot.pricing?.totalPriceVnd ?? moneyToNumber(contract.totalAmount);
    const basePriceVnd =
      snapshot.pricing?.basePriceVnd ?? moneyToNumber(pkg.basePrice);
    const tierSurcharge = buildTierSurchargeFromSnapshot(
      snapshot.pricing as Parameters<typeof buildTierSurchargeFromSnapshot>[0],
      snapshot.benefits,
      labelMaps,
    );
    const tierSurchargeTotalVnd = tierSurcharge?.totalVnd ?? 0;
    const additionalMemberTotalVnd =
      snapshot.pricing?.additionalMembersTotalVnd ??
      snapshot.pricing?.additionalMemberTotalVnd ??
      Math.max(0, totalPriceVnd - basePriceVnd - tierSurchargeTotalVnd);
    const durationMonths = pkg.durationMonths || 1;
    const additionalMemberUnitPriceVnd =
      moneyToNumber(pkg.additionalMemberMonthlyPrice) * durationMonths;

    return {
      contractNumber: contract.contractNumber,
      durationMonths: pkg.durationMonths,
      createdAt: contract.createdAt,
      pkg,
      pricing: {
        basePriceVnd,
        additionalMemberTotalVnd,
        additionalMemberUnitPriceVnd,
        ...(tierSurcharge ? { tierSurcharge } : {}),
        totalPriceVnd,
      },
      memberCount: contract.memberCount,
      family: parties.family,
      facility: parties.facility,
      doctor: parties.doctor,
      admin: parties.admin,
      additionalTerms:
        (contract as { additionalTerms?: string | null }).additionalTerms ??
        null,
      homeVisitAddress:
        (contract as { homeVisitAddress?: string | null }).homeVisitAddress ??
        parties.family?.homeAddress ??
        null,
      careGroupName:
        (contract as { careGroupName?: string | null }).careGroupName ?? null,
      isProxyRegistration: Boolean(
        (contract as { isProxyRegistration?: boolean }).isProxyRegistration,
      ),
      onSiteContactName:
        (contract as { onSiteContactName?: string | null }).onSiteContactName ??
        null,
      onSiteContactPhone:
        (contract as { onSiteContactPhone?: string | null })
          .onSiteContactPhone ?? null,
      onSiteContactRelation:
        (contract as { onSiteContactRelation?: string | null })
          .onSiteContactRelation ?? null,
      beneficiaryMembers: (() => {
        const directMembers = (contract as { members?: Array<{ patient?: any }> })
          .members;
        if (Array.isArray(directMembers) && directMembers.length > 0) {
          return directMembers
            .map((m) => m.patient)
            .filter((p) => p && typeof p.fullName === 'string')
            .map((p) => ({
              fullName: p.fullName,
              relationshipToHead: p.relationshipToHead ?? null,
              dateOfBirth: p.dateOfBirth ?? null,
            }));
        }
        const snapMembers = (
          contract as {
            initialHealthSnapshot?: { members?: Array<any> } | null;
          }
        ).initialHealthSnapshot?.members;
        if (Array.isArray(snapMembers) && snapMembers.length > 0) {
          return snapMembers
            .filter((m) => typeof m?.fullName === 'string' && m.fullName.trim())
            .map((m) => ({
              fullName: m.fullName,
              relationshipToHead: m.relationshipToHead ?? null,
              dateOfBirth: m.dateOfBirth ?? null,
            }));
        }
        return [];
      })(),
    };
  }

  private async provisionDocumensoEnvelope(
    contractNumber: string,
    contractInput: BuildDocumensoContractHtmlInput,
    recipients: DocumensoRecipientInput[],
  ): Promise<DocumensoEnvelopeCreatedResult> {
    const contractHtml = buildDocumensoContractHtml(contractInput);
    const pdfRenderer = this.pdfRenderer || new ContractPdfRendererService();
    const pdfBuffer = await pdfRenderer.renderPdf(contractHtml);
    return this.documensoClient!.createFourPartyEnvelope({
      contractId: contractNumber,
      contractNumber,
      pdfBuffer,
      recipients,
    });
  }

  private async saveDocumensoSignersForContract(
    session: ContractsSession,
    contractId: string,
    signers: DocumensoEnvelopeCreatedResult['signers'],
  ) {
    if (!session.saveDocumensoSigners || !signers.length) return;
    await session.saveDocumensoSigners(
      signers.map((signer) => ({
        contractId,
        signerRole: signer.role,
        documensoRecipientId: signer.recipientId,
        documensoToken: signer.token,
        documensoSigningUrl: signer.signingUrl,
        status: 'PENDING',
      })),
    );
  }

  private buildSigningSessionResponse(params: {
    contract: ChangeContract;
    role: SignerRole;
    signedRoles: SignerRole[];
    canSign: boolean;
    signingToken: string | null;
    signingUrl: string | null;
  }) {
    const { contract, role, signedRoles, canSign, signingToken, signingUrl } =
      params;
    const alreadySigned = signedRoles.includes(role);
    const itemId = (contract as { documensoItemId?: string | null })
      .documensoItemId;

    return {
      contractId: contract.id,
      contractNumber: contract.contractNumber,
      contractStatus: contract.contractStatus,
      signerRole: role,
      alreadySigned,
      canSign,
      signingToken,
      signingUrl,
      signedRoles,
      signedPdfUrl: resolveSignedPdfUrl(contract.id, {
        documensoItemId: itemId,
        contractStatus: contract.contractStatus,
        signedRoles,
      }),
    };
  }

  private async prepareSigningSessionState(
    session: ContractsSession,
    actor: AuthenticatedUser,
    id: string,
  ) {
    const contract = await this.requirePartyContract(session, id, actor);
    if (contract.contractStatus === 'PENDING_DOCTOR_REVIEW') {
      throw new ConflictException(
        'Hợp đồng đang chờ bác sĩ thẩm định hồ sơ sức khỏe ban đầu trước khi mở ký',
      );
    }
    if (contract.contractStatus === 'PENDING_APPROVAL') {
      assertSigningDeadline(contract.signingDeadlineAt);
    }
    const role = getContractSignerRole(contract, actor);
    const signatures = await session.findContractSignatures(id);
    const signedRoles = signatures.map((s) => s.signerRole);
    const signers = (await session.findDocumensoSigners?.(id)) ?? [];

    const envelopeId =
      (contract as { documensoEnvelopeId?: string | null })
        .documensoEnvelopeId ?? null;
    const alreadySigned = signedRoles.includes(role);
    const familySigned = signedRoles.includes('FAMILY_REP');
    const existingSigner = signers.find((s) => s.signerRole === role);

    const needsLazyProvision =
      !contract.isDemo &&
      contract.contractStatus === 'PENDING_APPROVAL' &&
      !envelopeId &&
      this.isDocumensoConfigured();

    if (needsLazyProvision) {
      const parties = await this.loadContractParties(session, contract);
      const snapshotPricing = (contract.billingSnapshot as {
        pricing?: {
          facilityTier?: string | null;
          facilityTierLabel?: string | null;
          doctorGroupLabel?: string | null;
        };
      } | null)?.pricing;
      const labelMaps = snapshotPricing?.facilityTier
        ? await this.resolveSnapshotTierLabelMaps(snapshotPricing)
        : undefined;
      const contractInput = this.buildContractInputFromContract(
        contract,
        parties,
        labelMaps,
      );
      this.assertRealPartyDataIfStrict(contractInput);
      const recipients = this.buildDocumensoRecipients({
        ...parties,
        familyId: contract.familyId,
        facilityId: contract.facilityId,
      });
      return {
        mode: 'LAZY_PROVISION' as const,
        contract,
        role,
        signedRoles,
        signers,
        contractInput,
        recipients,
      };
    }

    const needsBackfill =
      !contract.isDemo &&
      contract.contractStatus === 'PENDING_APPROVAL' &&
      !alreadySigned &&
      !(role !== 'FAMILY_REP' && !familySigned) &&
      Boolean(envelopeId) &&
      !existingSigner &&
      this.isDocumensoConfigured() &&
      typeof this.documensoClient?.getEnvelope === 'function';

    if (needsBackfill) {
      const parties = await this.loadContractParties(session, contract);
      const recipients = this.buildDocumensoRecipients({
        ...parties,
        familyId: contract.familyId,
        facilityId: contract.facilityId,
      });
      return {
        mode: 'BACKFILL' as const,
        contract,
        role,
        signedRoles,
        signers,
        envelopeId: envelopeId!,
        recipients,
      };
    }

    return {
      mode: 'DIRECT' as const,
      contract,
      role,
      signedRoles,
      signers,
    };
  }

  private async lazyProvisionSigningSession(
    actor: AuthenticatedUser,
    id: string,
    initial: Extract<
      Awaited<ReturnType<ContractsServiceImpl['prepareSigningSessionState']>>,
      { mode: 'LAZY_PROVISION' }
    >,
  ) {
    const documensoEnvelope = await this.provisionDocumensoEnvelope(
      initial.contract.contractNumber,
      initial.contractInput,
      initial.recipients,
    );

    let wonRace = false;
    let resolved: {
      contract: ChangeContract;
      signedRoles: SignerRole[];
      signers: ContractDocumensoSigner[];
    };
    try {
      resolved = await this.repository.transaction(async (session) => {
        const locked = await this.requirePartyContract(session, id, actor);
        if (locked.contractStatus === 'PENDING_APPROVAL') {
          assertSigningDeadline(locked.signingDeadlineAt);
        }
        const lockedEnvelopeId = (
          locked as { documensoEnvelopeId?: string | null }
        ).documensoEnvelopeId;
        if (
          !lockedEnvelopeId &&
          locked.contractStatus === 'PENDING_APPROVAL' &&
          !locked.isDemo
        ) {
          const updated = await session.updateContractDocumensoEnvelope?.(
            id,
            documensoEnvelope.envelopeId,
            documensoEnvelope.envelopeItemId,
          );
          if (updated === true) {
            wonRace = true;
            await this.saveDocumensoSignersForContract(
              session,
              id,
              documensoEnvelope.signers,
            );
            await session.clearLegacyNonDocumensoSignatures?.(id);
          }
        }

        const refreshedContract = wonRace
          ? ({
              ...locked,
              documensoEnvelopeId: documensoEnvelope.envelopeId,
              documensoItemId: documensoEnvelope.envelopeItemId,
            } as ChangeContract)
          : locked;
        const signatures = await session.findContractSignatures(id);
        const signers = (await session.findDocumensoSigners?.(id)) ?? [];
        return {
          contract: refreshedContract,
          signedRoles: signatures.map((s) => s.signerRole),
          signers,
        };
      });
    } catch (error) {
      await this.deleteEnvelopeSafely(documensoEnvelope.envelopeId);
      throw error;
    }

    if (!wonRace) {
      await this.deleteEnvelopeSafely(documensoEnvelope.envelopeId);
    }
    return resolved;
  }

  private async backfillSigningSessionSigners(
    actor: AuthenticatedUser,
    id: string,
    initial: Extract<
      Awaited<ReturnType<ContractsServiceImpl['prepareSigningSessionState']>>,
      { mode: 'BACKFILL' }
    >,
  ) {
    const remoteEnvelope = await this.documensoClient!.getEnvelope(
      initial.envelopeId,
    );

    const rolesByEmail = new Map<string, SignerRole[]>();
    for (const recipient of initial.recipients) {
      const normalized = recipient.email.trim().toLowerCase();
      if (!normalized) continue;
      const list = rolesByEmail.get(normalized) ?? [];
      list.push(recipient.role);
      rolesByEmail.set(normalized, list);
    }

    const existingRoles = new Set(initial.signers.map((s) => s.signerRole));
    const baseUrl =
      typeof this.documensoClient!.getBaseUrl === 'function'
        ? this.documensoClient!.getBaseUrl()
        : (
            process.env.DOCUMENSO_API_URL?.trim() ||
            'https://sign.famidoc.online'
          ).replace(/\/+$/, '');

    const matchedRows: Array<{
      contractId: string;
      signerRole: SignerRole;
      documensoRecipientId: number;
      documensoToken: string;
      documensoSigningUrl: string;
      status: string;
      completedAt?: Date | null;
    }> = [];

    for (const remoteRec of remoteEnvelope.recipients ?? []) {
      const emailKey = (remoteRec.email ?? '').trim().toLowerCase();
      if (!emailKey) continue;
      const roles = rolesByEmail.get(emailKey);
      if (!roles || roles.length !== 1) continue;
      const matchedRole = roles[0];
      if (existingRoles.has(matchedRole)) continue;
      const token = remoteRec.token?.trim();
      if (!token) continue;
      const rawTimestamp = remoteRec.signedAt || remoteRec.completedAt;
      let completedAt: Date | null = null;
      if (rawTimestamp) {
        const parsed = new Date(rawTimestamp);
        if (!Number.isNaN(parsed.getTime())) {
          completedAt = parsed;
        }
      }
      matchedRows.push({
        contractId: initial.contract.id,
        signerRole: matchedRole,
        documensoRecipientId: remoteRec.id,
        documensoToken: token,
        documensoSigningUrl:
          remoteRec.signingUrl || `${baseUrl}/sign/${token}`,
        status: remoteRec.signingStatus || 'PENDING',
        completedAt,
      });
    }

    const matchedCaller = matchedRows.some(
      (row) => row.signerRole === initial.role,
    );
    if (!matchedCaller) {
      throw new NotFoundException(
        'Hợp đồng này chưa có phiên ký Documenso cho vai trò hiện tại',
      );
    }

    return this.repository.transaction(async (session) => {
      const locked = await this.requirePartyContract(session, id, actor);
      if (locked.contractStatus === 'PENDING_APPROVAL' && !locked.isDemo) {
        assertSigningDeadline(locked.signingDeadlineAt);
        await session.saveDocumensoSigners?.(matchedRows);
      }
      const signatures = await session.findContractSignatures(id);
      const signers = (await session.findDocumensoSigners?.(id)) ?? [];
      return {
        contract: locked,
        signedRoles: signatures.map((s) => s.signerRole),
        signers,
      };
    });
  }

  async getSigningSession(actor: AuthenticatedUser, id: string) {
    const initial = await this.repository.transaction((session) =>
      this.prepareSigningSessionState(session, actor, id),
    );

    const resolved =
      initial.mode === 'LAZY_PROVISION'
        ? await this.lazyProvisionSigningSession(actor, id, initial)
        : initial.mode === 'BACKFILL'
          ? await this.backfillSigningSessionSigners(actor, id, initial)
          : {
              contract: initial.contract,
              signedRoles: initial.signedRoles,
              signers: initial.signers,
            };

    const { contract, signedRoles, signers } = resolved;
    if (contract.contractStatus === 'PENDING_APPROVAL') {
      assertSigningDeadline(contract.signingDeadlineAt);
    }
    const alreadySigned = signedRoles.includes(initial.role);
    const familySigned = signedRoles.includes('FAMILY_REP');

    if (
      contract.isDemo ||
      alreadySigned ||
      contract.contractStatus !== 'PENDING_APPROVAL'
    ) {
      return this.buildSigningSessionResponse({
        contract,
        role: initial.role,
        signedRoles,
        canSign: false,
        signingToken: null,
        signingUrl: null,
      });
    }

    if (initial.role !== 'FAMILY_REP' && !familySigned) {
      throw new ConflictException(
        'Hợp đồng đang chờ Đại diện hộ gia đình (Bên A) ký xác nhận trên Documenso trước khi các bên còn lại ký.',
      );
    }

    const signer = signers.find((s) => s.signerRole === initial.role);
    if (!signer) {
      throw new NotFoundException(
        'Hợp đồng này chưa có phiên ký Documenso cho vai trò hiện tại',
      );
    }

    return this.buildSigningSessionResponse({
      contract,
      role: initial.role,
      signedRoles,
      canSign: true,
      signingToken: signer.documensoToken,
      signingUrl: signer.documensoSigningUrl,
    });
  }

  async syncDocumensoEnvelope(
    actor: AuthenticatedUser,
    id: string,
    ip: string,
  ) {
    await this.repository.transaction((session) =>
      this.requirePartyContract(session, id, actor),
    );
    if (!this.documensoSync) {
      throw new ConflictException('Dịch vụ đồng bộ Documenso chưa sẵn sàng');
    }
    return this.documensoSync.syncContractFromDocumenso(id, ip);
  }

  async downloadSignedPdf(
    actor: AuthenticatedUser,
    id: string,
  ): Promise<{ buffer: Buffer; filename: string }> {
    const { contract, signedRoles } = await this.repository.transaction(
      async (session) => {
        const contract = await this.requirePartyContract(session, id, actor);
        const signatures = await session.findContractSignatures(id);
        return {
          contract,
          signedRoles: signatures.map((s) => s.signerRole),
        };
      },
    );
    const itemId = (contract as { documensoItemId?: string | null })
      .documensoItemId;
    if (!itemId) {
      throw new BaseApiException({
        errorCode: ContractErrorCode.SIGNED_PDF_NOT_PROVISIONED,
        status: HttpStatus.NOT_FOUND,
        message:
          'Hợp đồng chưa được khởi tạo trên hệ thống ký số Documenso nên chưa có bản PDF đã ký. Vui lòng hoàn tất quy trình ký 4 bên trước.',
      });
    }
    if (
      !isSignedPdfReady({
        documensoItemId: itemId,
        contractStatus: contract.contractStatus,
        signedRoles,
      })
    ) {
      throw new ConflictException(
        'Hợp đồng chưa hoàn tất đủ 4/4 chữ ký nên chưa thể xuất bản PDF đã ký. Vui lòng chờ cả bốn bên ký xong.',
      );
    }
    if (!this.documensoClient) {
      throw new ConflictException('Documenso client chưa được cấu hình');
    }
    const buffer = await this.documensoClient.downloadSignedItemPdf(itemId);
    return {
      buffer,
      filename: `${contract.contractNumber || contract.id}-signed.pdf`,
    };
  }

  async getFamilyGateStatus(actor: AuthenticatedUser) {
    if (actor.role !== 'FAMILY_REP') {
      throw new ForbiddenException(
        'Chỉ tài khoản hộ gia đình mới có trạng thái cổng gói',
      );
    }
    return this.repository.transaction(async (session) => {
      let familyId = actor.familyUnitId;
      if (!familyId) {
        const fam = await session.findFamilyByRepresentativeUserId?.(actor.id);
        familyId = fam?.id ?? null;
      }
      if (!familyId) {
        return {
          hasActiveContract: false,
          hasHistoricalContracts: false,
          activeContract: null,
          activeContracts: [],
          pendingContract: null,
          pendingContracts: [],
          openContractCount: 0,
          maxOpenContracts: null,
          familyUnit: null,
          patientCount: 0,
        };
      }
      const gate = (await session.findFamilyGateStatus?.(familyId)) ?? {
        activeContract: null,
        activeContracts: [],
        pendingContract: null,
        pendingContracts: [],
        openContractCount: 0,
        maxOpenContracts: null,
        familyUnit: null,
        patientCount: 0,
        hasHistoricalContracts: false,
      };
      const activeContracts =
        gate.activeContracts ?? (gate.activeContract ? [gate.activeContract] : []);
      const pendingContracts =
        gate.pendingContracts ??
        (gate.pendingContract ? [gate.pendingContract] : []);
      const activeContract = gate.activeContract ?? activeContracts[0] ?? null;
      const pendingContract =
        gate.pendingContract ?? pendingContracts[0] ?? null;
      const openContractCount =
        gate.openContractCount ??
        activeContracts.length + pendingContracts.length;
      const maxOpenContracts = gate.maxOpenContracts ?? null;
      return {
        hasActiveContract: activeContracts.length > 0,
        hasHistoricalContracts: Boolean(gate.hasHistoricalContracts),
        activeContract,
        activeContracts,
        pendingContract,
        pendingContracts,
        openContractCount,
        maxOpenContracts,
        familyUnit: gate.familyUnit ?? null,
        patientCount: gate.patientCount,
      };
    });
  }
}
