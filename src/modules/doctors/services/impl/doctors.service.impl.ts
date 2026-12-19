import {
  effectiveDoctorGroup,
  effectiveFacilityTier,
} from '../../../pricing-policy/pricing-tiers';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { hash, hashSync } from 'bcryptjs';
import { PrismaService } from '../../../../core/database/prisma.service';
import { StorageService } from '../../../../core/services/storage.service';
import { VietnamAddressService } from '../../../../core/services/vietnam-address.service';
import {
  composeFacilityFullAddress,
  resolveFacilityAddress,
  type ResolvedFacilityAddress,
} from '../../utils/facility-address.util';
import { validateUploadedDocumentFile } from '../../../../core/validation/document-file.validator';
import { validateUploadedImageFile } from '../../../../core/validation/image-file.validator';
import {
  deleteAvatarQuietly,
  uploadAvatarFile,
} from '../../../../core/services/avatar-storage.util';
import {
  isUploadedAvatarKey,
  resolveAvatarUrl,
} from '../../../../shared/utils/avatar-url.util';
import {
  getVietnamMonthWindow,
  todayInVietnam,
  toVietnamCalendarDate,
} from '../../../../core/business/business-helpers';
import type { AuthenticatedUser } from '../../../../core/auth/authenticated-request';
import {
  DoctorCredentialType,
  DoctorDegree,
  Prisma,
} from '@prisma/client';
import {
  buildFacilityLegalSnapshot,
  isFacilityLegalSnapshotEqual,
  type FacilityLegalSnapshot,
} from '../../utils/facility-legal-snapshot.util';
import {
  assertFacilityLegalIdentityAvailable,
  assertFacilityLicenseDate,
  assertNoFacilityLegalPlaceholder,
} from '../../utils/facility-legal-validation.util';
import type {
  DoctorStatusCounts,
  FacilityLegalDocumentDto,
  FacilityLegalDocumentsResponse,
  FacilityLegalDocumentType,
  IDoctorsService,
  UploadedDoctorCredentialFiles,
  UploadedFacilityLegalFiles,
} from '../interfaces/doctors.service.interface';
import type { ProvisionDoctorDto } from '../../dtos/provision-doctor.dto';
import type { SubmitDoctorCredentialsDto } from '../../dtos/submit-credentials.dto';
import type {
  FacilityVerifyCredentialsDto,
  PlatformApproveCredentialsDto,
} from '../../dtos/verify-credentials.dto';
import type { DoctorResponseDto } from '../../dtos/doctor-response.dto';
import type { CreateFacilityDto } from '../../dtos/create-facility.dto';
import type { DeleteFacilityDto } from '../../dtos/delete-facility.dto';
import type {
  DeleteFacilityDoctorDto,
  SuspendFacilityDoctorDto,
} from '../../dtos/facility-doctor-lifecycle.dto';
import type { SubmitFacilityLegalProfileDto } from '../../dtos/submit-facility-legal-profile.dto';
import type { VerifyFacilityLegalDto } from '../../dtos/verify-facility-legal.dto';
import type { FacilityResponseDto } from '../../dtos/facility-response.dto';
import type { AdminFacilityListResponseDto } from '../../dtos/facility-response.dto';
import type {
  AdminFacilityOnboardingStatusFilter,
  AdminFacilitySortOption,
  ListAdminFacilitiesQueryDto,
} from '../../dtos/list-admin-facilities-query.dto';
import {
  ADMIN_FACILITY_ONBOARDING_STATUSES,
  ADMIN_FACILITY_SORT_OPTIONS,
} from '../../dtos/list-admin-facilities-query.dto';
import {
  BusinessConflictException,
  ValidationException,
} from '../../../../core/exceptions/api.exception';
import {
  DoctorErrorCode,
  ValidationIssue,
} from '../../../../core/constants/error-codes.constant';
import type { FacilityOverviewResponseDto } from '../../dtos/facility-overview-response.dto';
import { DoctorClinicalTier } from '@prisma/client';
import {
  computeQuotaMetrics,
  countActiveAndHeldMap,
} from '../../../contracts/pricing/doctor-quota.helper';
import {
  CONTRACTS_SERVICE_TOKEN,
  type IContractsService,
} from '../../../contracts/services/interfaces/contracts.service.interface';
import { inferDoctorClinicalTier } from '../../utils/doctor-clinical-tier.util';
import { resolveAppPublicUrl } from '../../../../core/mailer/templates/famidoc-email-layout';
import {
  buildDoctorLevel2ApprovedEmail,
  buildDoctorLevel2ApprovedFacilityNoticeEmail,
  buildDoctorLevel2RejectedEmail,
  buildDoctorLevel2RejectedFacilityNoticeEmail,
  buildDoctorProvisioningEmail,
  buildFacilityLegalApprovedEmail,
  buildFacilityLegalRejectedEmail,
  buildFacilityProvisioningEmail,
} from '../../../../core/mailer/templates/onboarding-email.templates';
import type { ListDoctorsQueryDto } from '../../dtos/list-doctors-query.dto';
import {
  MAX_BULK_IMPORT_CONFIRM_BATCH,
  MAX_BULK_IMPORT_READ_ROWS,
  type BulkDoctorExistingRowDto,
  type BulkDoctorInvalidRowDto,
  type BulkDoctorNormalizedRowDto,
  type BulkImportCreatedDoctorDto,
  type BulkImportDoctorsPreviewResponseDto,
  type BulkImportFailedRowDto,
  type ConfirmBulkImportDoctorsDto,
  type ConfirmBulkImportDoctorsResponseDto,
} from '../../dtos/bulk-import-doctors.dto';
import {
  buildDoctorImportTemplateWorkbookBuffer,
  DEFAULT_DOCTOR_SPECIALTY,
  normalizeEmailValue,
  parseDoctorsExcelBuffer,
  SUGGESTED_ACADEMIC_TITLES,
  validateDoctorProvisionFields,
} from '../../utils/doctor-excel-import.util';
import {
  buildSpecialtyNotInCatalogMessage,
  DOCTOR_TITLE_HINT,
  matchSpecialtyInCatalog,
  parseDoctorTitle,
  validateSpecialtyText,
} from '../../utils/doctor-provision-validation.util';
import {
  validateDoctorCredentialItems,
} from '../../utils/doctor-credential-validation.util';
import {
  getVietnamesePhoneVariants,
  normalizeVietnameseMobilePhone,
  VN_MOBILE_PHONE_REGEX,
} from '../../utils/vietnamese-phone.util';
import {
  resolveCredentialLabel,
  readDoctorCredentialFiles,
  planDoctorCredentialFiles,
  uploadAndPrepareDoctorCredentials,
} from '../../utils/doctor-credential-files.util';
import {
  DoctorProvisionCatalogs,
  resolveDoctorCatalogSnapshots,
  syncDoctorSpecialtiesInTx,
  loadDoctorProvisionCatalogs,
  resolveSubmittedDoctorProfile,
  assertPracticeLicenseNumberAvailable,
} from '../../utils/doctor-profile-submission.util';
import {
  FacilityLegalStoredEntry,
  readFacilityLegalEntries,
  uploadFacilityLegalFiles,
} from '../../utils/facility-legal-files.util';

const DOCTOR_DETAIL_INCLUDE = {
  facility: true,
  credentials: true,
  user: { select: { email: true, phone: true, avatarUrl: true } },
  doctorSpecialties: {
    include: { specialty: true },
    orderBy: [{ isPrimary: 'desc' as const }, { createdAt: 'asc' as const }],
  },
};

interface ResolvedDoctorClassification {
  errors: Array<{ field: 'specialty' | 'academicTitle'; message: string }>;
  specialty: string;
  specialtyIds: string[];
  academicTitle?: string;
  doctorDegree?: DoctorDegree;
  degreeId?: string;
  academicTitleId?: string;
}

@Injectable()
export class DoctorsServiceImpl implements IDoctorsService {
  private readonly logger = new Logger(DoctorsServiceImpl.name);
  private readonly defaultVietnamAddressService = new VietnamAddressService();

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject('MAILER_SERVICE')
    private readonly mailerService?: any,
    private readonly storage?: StorageService,
    @Optional()
    @Inject(CONTRACTS_SERVICE_TOKEN)
    private readonly contractsService?: IContractsService,
    @Optional()
    private readonly vietnamAddressService?: VietnamAddressService,
  ) {}

  private async assertActiveFacilityWithB2bContract(actor: AuthenticatedUser) {
    if (actor.role !== 'HEALTHCARE_FACILITY') {
      throw new ForbiddenException(
        'Chỉ Cơ sở y tế đối tác mới có quyền khởi tạo tài khoản Bác sĩ trực thuộc đơn vị mình',
      );
    }

    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { userId: actor.id },
    });
    if (!facility || facility.verificationStatus !== 'ACTIVE') {
      throw new BadRequestException(
        'Tài khoản của bạn chưa liên kết với cơ sở y tế hợp lệ hoặc cơ sở y tế chưa được kích hoạt hoạt động',
      );
    }

    const today = todayInVietnam();
    const activeContract = await this.prisma.b2bStaffingContract.findFirst({
      where: {
        facilityId: facility.id,
        status: 'ACTIVE',
        startDate: { lte: today },
        endDate: { gte: today },
      },
    });

    if (!activeContract) {
      throw new BadRequestException(
        'Cơ sở y tế chưa có hợp đồng nhân lực B2B đang có hiệu lực',
      );
    }

    return facility;
  }

  private async sendDoctorProvisioningEmail(params: {
    email: string;
    doctorName: string;
    facilityName: string;
    initialPassword: string;
  }): Promise<{ mailSent: boolean; mailWarning?: string }> {
    if (!this.mailerService?.sendMail) {
      return {
        mailSent: false,
        mailWarning: 'Dịch vụ gửi mail chưa được cấu hình',
      };
    }

    try {
      const emailPayload = buildDoctorProvisioningEmail({
        email: params.email,
        doctorName: params.doctorName,
        facilityName: params.facilityName,
        initialPassword: params.initialPassword,
        loginUrl: resolveAppPublicUrl('/login'),
      });
      await this.mailerService.sendMail({
        to: params.email,
        ...emailPayload,
      });
      return { mailSent: true };
    } catch (err) {
      this.logger.warn(
        `Gửi email mời bác sĩ ${params.email} thất bại: ${(err as Error)?.message ?? err}`,
      );
      return {
        mailSent: false,
        mailWarning:
          'Tài khoản đã được tạo nhưng gửi email thông tin đăng nhập thất bại',
      };
    }
  }

  private async createDoctorRecordsInTransaction(params: {
    actorUserId: string;
    facilityId: string;
    ip: string;
    email: string;
    phone: string;
    doctorName: string;
    specialty: string;
    academicTitle?: string;
    doctorDegree?: DoctorDegree;
    clinicalTierId?: string;
    degreeId?: string;
    academicTitleId?: string;
    specialtyIds?: string[];
    experienceYears: number;
    bio?: string;
    passwordHash: string;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const catalogSnapshot = await resolveDoctorCatalogSnapshots(tx, {
        clinicalTierId: params.clinicalTierId,
        degreeId: params.degreeId,
        academicTitleId: params.academicTitleId,
        specialtyIds: params.specialtyIds,
        specialty: params.specialty,
        academicTitle: params.academicTitle,
        doctorDegree: params.doctorDegree,
        experienceYears: params.experienceYears,
      });

      const newUser = await tx.user.create({
        data: {
          email: params.email,
          phone: params.phone,
          fullName: params.doctorName,
          passwordHash: params.passwordHash,
          role: 'DOCTOR',
          status: 'PENDING',
          mustChangePassword: true,
        },
      });

      const doctor = await tx.doctor.create({
        data: {
          userId: newUser.id,
          facilityId: params.facilityId,
          doctorName: params.doctorName,
          specialty:
            catalogSnapshot.specialty ||
            params.specialty ||
            DEFAULT_DOCTOR_SPECIALTY,
          academicTitle: catalogSnapshot.academicTitle ?? null,
          doctorDegree: catalogSnapshot.doctorDegree ?? null,
          ...(catalogSnapshot.clinicalTier
            ? { clinicalTier: catalogSnapshot.clinicalTier }
            : {}),
          ...(catalogSnapshot.clinicalTierId
            ? { clinicalTierId: catalogSnapshot.clinicalTierId }
            : {}),
          ...(catalogSnapshot.degreeId
            ? { degreeId: catalogSnapshot.degreeId }
            : {}),
          ...(catalogSnapshot.academicTitleId
            ? { academicTitleId: catalogSnapshot.academicTitleId }
            : {}),
          experienceYears: params.experienceYears,
          bio: params.bio || null,
          onboardingStatus: 'PENDING_SUBMISSION',
        },
        include: {
          facility: true,
          credentials: true,
          user: { select: { email: true, phone: true, avatarUrl: true } },
        },
      });

      await syncDoctorSpecialtiesInTx(
        tx,
        doctor.id,
        catalogSnapshot.resolvedSpecialtyIds,
        false,
      );

      await tx.auditLog.create({
        data: {
          actorUserId: params.actorUserId,
          action: 'DOCTOR_ACCOUNT_PROVISIONED',
          resourceName: 'Doctor',
          resourceId: doctor.id,
          clientIp: params.ip || '127.0.0.1',
          timestamp: new Date(),
        },
      });

      return doctor;
    });
  }

  /**
   * Chuẩn hoá chuyên khoa + học hàm/học vị theo danh mục CSDL.
   * - Chuyên khoa: phải khớp danh mục đang hoạt động (chấp nhận tên cũ/viết tắt phổ biến).
   *   Nếu CSDL chưa có danh mục → chỉ kiểm tra định dạng chữ.
   * - Học hàm/học vị: chỉ nhận ký hiệu chuẩn (BS, BSNT, ThS, CKI, CKII, TS, PGS, GS).
   */
  private resolveDoctorClassification(
    input: { specialty?: string; academicTitle?: string },
    catalogs: DoctorProvisionCatalogs,
  ): ResolvedDoctorClassification {
    const errors: ResolvedDoctorClassification['errors'] = [];
    const specialtyInput = input.specialty?.trim() || DEFAULT_DOCTOR_SPECIALTY;
    let specialty = specialtyInput;
    const specialtyIds: string[] = [];

    if (catalogs.specialties.length > 0) {
      const matched = matchSpecialtyInCatalog(specialtyInput, catalogs.specialties);
      if (matched) {
        specialty = matched.nameVi;
        specialtyIds.push(matched.id);
      } else {
        errors.push({
          field: 'specialty',
          message: buildSpecialtyNotInCatalogMessage(
            specialtyInput,
            catalogs.specialties,
          ),
        });
      }
    } else {
      const textError = validateSpecialtyText(specialtyInput);
      if (textError) errors.push({ field: 'specialty', message: textError });
    }

    const result: ResolvedDoctorClassification = {
      errors,
      specialty,
      specialtyIds,
    };

    const titleInput = input.academicTitle?.trim();
    if (titleInput) {
      const parsed = parseDoctorTitle(titleInput);
      if (!parsed) {
        errors.push({ field: 'academicTitle', message: DOCTOR_TITLE_HINT });
      } else {
        result.academicTitle = parsed.label;
        result.doctorDegree = parsed.doctorDegree;
        const degreeRow = parsed.degreeCode
          ? catalogs.degrees.find((d) => d.code === parsed.degreeCode)
          : undefined;
        const titleRow = parsed.academicCode
          ? catalogs.academicTitles.find((t) => t.code === parsed.academicCode)
          : undefined;
        if (degreeRow) result.degreeId = degreeRow.id;
        if (titleRow) result.academicTitleId = titleRow.id;
      }
    }

    return result;
  }

  /** Kiểm tra các ID danh mục do client gửi lên có tồn tại & còn hoạt động. */
  private async assertDoctorCatalogIdsActive(dto: ProvisionDoctorDto) {
    const invalidParams: Array<{ field: string; issue: string; message: string }> =
      [];
    const isInactive = (row: any) => !row || row.isActive === false;

    if (dto.specialtyIds?.length) {
      const uniqueIds = Array.from(new Set(dto.specialtyIds));
      const rows =
        typeof this.prisma.medicalSpecialty?.findMany === 'function'
          ? await this.prisma.medicalSpecialty.findMany({
              where: { id: { in: uniqueIds }, isActive: true },
            })
          : uniqueIds.map((id) => ({ id }));
      const found = new Set((rows ?? []).map((r: any) => r.id));
      if (uniqueIds.some((id) => !found.has(id))) {
        invalidParams.push({
          field: 'specialty',
          issue: 'not_in_catalog',
          message:
            'Chuyên khoa đã chọn không tồn tại hoặc đã ngừng sử dụng. Vui lòng tải lại trang và chọn lại.',
        });
      }
    }

    if (
      dto.degreeId &&
      typeof this.prisma.doctorDegreeCatalog?.findUnique === 'function'
    ) {
      const row = await this.prisma.doctorDegreeCatalog.findUnique({
        where: { id: dto.degreeId },
      });
      if (isInactive(row)) {
        invalidParams.push({
          field: 'academicTitle',
          issue: 'not_in_catalog',
          message: 'Học vị đã chọn không tồn tại hoặc đã ngừng sử dụng.',
        });
      }
    }

    if (
      dto.academicTitleId &&
      typeof this.prisma.doctorAcademicTitleCatalog?.findUnique === 'function'
    ) {
      const row = await this.prisma.doctorAcademicTitleCatalog.findUnique({
        where: { id: dto.academicTitleId },
      });
      if (isInactive(row)) {
        invalidParams.push({
          field: 'academicTitle',
          issue: 'not_in_catalog',
          message: 'Học hàm đã chọn không tồn tại hoặc đã ngừng sử dụng.',
        });
      }
    }

    if (
      dto.clinicalTierId &&
      typeof this.prisma.doctorClinicalTierCatalog?.findUnique === 'function'
    ) {
      const row = await this.prisma.doctorClinicalTierCatalog.findUnique({
        where: { id: dto.clinicalTierId },
      });
      if (isInactive(row)) {
        invalidParams.push({
          field: 'clinicalTierId',
          issue: 'not_in_catalog',
          message: 'Hạng lâm sàng đã chọn không tồn tại hoặc đã ngừng sử dụng.',
        });
      }
    }

    if (invalidParams.length > 0) {
      throw new ValidationException(invalidParams, invalidParams[0].message);
    }
  }

  /** Báo trùng email / SĐT theo từng trường để giao diện hiển thị đúng ô. */
  private async assertDoctorContactAvailable(email: string, phone: string) {
    const [emailOwner, phoneOwner] = await Promise.all([
      this.prisma.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
        select: { id: true },
      }),
      this.prisma.user.findFirst({
        where: { phone: { in: getVietnamesePhoneVariants(phone) } },
        select: { id: true },
      }),
    ]);
    if (!emailOwner && !phoneOwner) return;

    const invalidParams: Array<{
      field: string;
      issue: string;
      message: string;
      rejectedValue?: string;
    }> = [];
    if (emailOwner) {
      invalidParams.push({
        field: 'email',
        issue: 'already_exists',
        message: 'Email này đã được dùng cho một tài khoản khác trên hệ thống',
        rejectedValue: email,
      });
    }
    if (phoneOwner) {
      invalidParams.push({
        field: 'phone',
        issue: 'already_exists',
        message:
          'Số điện thoại này đã được dùng cho một tài khoản khác trên hệ thống',
        rejectedValue: phone,
      });
    }
    const message =
      emailOwner && phoneOwner
        ? 'Email và số điện thoại của bác sĩ đã được dùng cho tài khoản khác trên hệ thống'
        : invalidParams[0].message;
    throw new BusinessConflictException(
      emailOwner
        ? DoctorErrorCode.DOCTOR_EMAIL_ALREADY_EXISTS
        : DoctorErrorCode.DOCTOR_PHONE_ALREADY_EXISTS,
      message,
      message,
      { invalidParams },
    );
  }

  async provisionDoctorAccount(
    actor: AuthenticatedUser,
    dto: ProvisionDoctorDto,
    ip: string,
  ): Promise<DoctorResponseDto> {
    const facility = await this.assertActiveFacilityWithB2bContract(actor);

    // Kiểm tra lại toàn bộ trường bằng cùng bộ quy tắc với import Excel
    const { fieldErrors, value } = validateDoctorProvisionFields({
      doctorName: dto.doctorName,
      email: dto.email,
      phone: dto.phone,
      specialty: dto.specialty,
      academicTitle: dto.academicTitle,
      experienceYears: dto.experienceYears,
      bio: dto.bio,
    });
    if (fieldErrors.length > 0) {
      throw new ValidationException(
        fieldErrors.map((e) => ({
          field: e.field,
          issue: 'invalid',
          message: e.message,
        })),
        fieldErrors[0].message,
      );
    }
    const { email, phone, doctorName } = value;

    await this.assertDoctorCatalogIdsActive(dto);

    const hasSpecialtyIds = Boolean(dto.specialtyIds?.length);
    const catalogs = await loadDoctorProvisionCatalogs(this.prisma, );
    const classification = this.resolveDoctorClassification(
      {
        specialty: hasSpecialtyIds ? DEFAULT_DOCTOR_SPECIALTY : value.specialty,
        academicTitle: value.academicTitle,
      },
      catalogs,
    );
    if (classification.errors.length > 0) {
      throw new ValidationException(
        classification.errors.map((e) => ({
          field: e.field,
          issue: 'invalid',
          message: e.message,
        })),
        classification.errors[0].message,
      );
    }

    await this.assertDoctorContactAvailable(email, phone);

    const initialPassword = this.generateRandomInitialPassword();
    const initialPasswordHash = hashSync(initialPassword, 10);
    const titleFromText = Boolean(classification.academicTitle);

    const result = await this.createDoctorRecordsInTransaction({
      actorUserId: actor.id,
      facilityId: facility.id,
      ip,
      email,
      phone,
      doctorName,
      // Khi client gửi specialtyIds → lấy tên chuẩn từ danh mục
      specialty: hasSpecialtyIds ? '' : classification.specialty,
      academicTitle: classification.academicTitle,
      doctorDegree: dto.doctorDegree ?? classification.doctorDegree,
      clinicalTierId: dto.clinicalTierId,
      degreeId: titleFromText
        ? (classification.degreeId ?? dto.degreeId)
        : dto.degreeId,
      academicTitleId: titleFromText
        ? (classification.academicTitleId ?? dto.academicTitleId)
        : dto.academicTitleId,
      specialtyIds: hasSpecialtyIds ? dto.specialtyIds : classification.specialtyIds,
      experienceYears: value.experienceYears,
      bio: value.bio,
      passwordHash: initialPasswordHash,
    });

    const mailResult = await this.sendDoctorProvisioningEmail({
      email,
      doctorName,
      facilityName: facility.facilityName,
      initialPassword,
    });

    const formatted = this.formatDoctor(result, undefined, mailResult);
    return {
      ...formatted,
      email: formatted.email ?? email,
      phone: formatted.phone ?? phone,
    };
  }

  async generateDoctorImportTemplate(
    actor: AuthenticatedUser,
  ): Promise<Buffer> {
    await this.assertActiveFacilityWithB2bContract(actor);
    const catalogs = await loadDoctorProvisionCatalogs(this.prisma, );
    return buildDoctorImportTemplateWorkbookBuffer({
      specialties: catalogs.specialties.map((s) => s.nameVi),
      academicTitles: SUGGESTED_ACADEMIC_TITLES,
    });
  }

  private partitionParsedExcelRows(
    parsedRows: Awaited<ReturnType<typeof parseDoctorsExcelBuffer>>['rows'],
  ) {
    const invalidRows: BulkDoctorInvalidRowDto[] = [];
    const candidateRows: BulkDoctorNormalizedRowDto[] = [];
    const seenEmails = new Map<string, number>();
    const seenPhones = new Map<string, number>();

    for (const item of parsedRows) {
      if (!item.isValid) {
        invalidRows.push(item.invalidRow);
        continue;
      }

      const row = item.row;
      const internalErrors: string[] = [];
      const dupEmailRow = seenEmails.get(row.email);
      if (dupEmailRow !== undefined) {
        internalErrors.push(
          `Email bị trùng với dòng ${dupEmailRow} trong cùng file Excel`,
        );
      }
      const dupPhoneRow = seenPhones.get(row.phone);
      if (dupPhoneRow !== undefined) {
        internalErrors.push(
          `Số điện thoại bị trùng với dòng ${dupPhoneRow} trong cùng file Excel`,
        );
      }

      if (internalErrors.length > 0) {
        invalidRows.push({
          rowNumber: row.rowNumber,
          raw: {
            doctorName: row.doctorName,
            email: row.email,
            phone: row.phone,
            specialty: row.specialty,
            academicTitle: row.academicTitle,
            experienceYears: row.experienceYears,
            bio: row.bio,
          },
          errors: internalErrors,
        });
        continue;
      }

      seenEmails.set(row.email, row.rowNumber);
      seenPhones.set(row.phone, row.rowNumber);
      candidateRows.push(row);
    }

    return { invalidRows, candidateRows };
  }

  private async classifyExcelCandidateRowsAgainstDb(
    facilityId: string,
    candidateRows: BulkDoctorNormalizedRowDto[],
    invalidRows: BulkDoctorInvalidRowDto[],
  ) {
    const validRows: BulkDoctorNormalizedRowDto[] = [];
    const existingRows: BulkDoctorExistingRowDto[] = [];
    if (candidateRows.length === 0) {
      return { validRows, existingRows };
    }

    const candidateEmails = candidateRows.map((r) => r.email);
    const candidatePhones = Array.from(
      new Set(
        candidateRows.flatMap((r) => getVietnamesePhoneVariants(r.phone)),
      ),
    );

    const existingUsers = await this.prisma.user.findMany({
      where: {
        OR: [
          ...candidateEmails.map((em) => ({
            email: { equals: em, mode: 'insensitive' as const },
          })),
          { phone: { in: candidatePhones } },
        ],
      },
      select: {
        id: true,
        email: true,
        phone: true,
        fullName: true,
        role: true,
        doctor: {
          select: {
            id: true,
            facilityId: true,
            doctorName: true,
            onboardingStatus: true,
          },
        },
      },
    });

    const byEmail = new Map<string, (typeof existingUsers)[number]>();
    const byPhone = new Map<string, (typeof existingUsers)[number]>();
    for (const user of existingUsers) {
      if (user.email) byEmail.set(normalizeEmailValue(user.email), user);
      if (user.phone) {
        byPhone.set(normalizeVietnameseMobilePhone(user.phone), user);
      }
    }

    for (const row of candidateRows) {
      const emailOwner = byEmail.get(row.email);
      const phoneOwner = byPhone.get(row.phone);

      if (
        emailOwner &&
        phoneOwner &&
        emailOwner.id === phoneOwner.id &&
        emailOwner.doctor?.facilityId === facilityId
      ) {
        existingRows.push({
          rowNumber: row.rowNumber,
          doctorName: row.doctorName,
          email: row.email,
          phone: row.phone,
          existingDoctorId: emailOwner.doctor.id,
          existingDoctorName: emailOwner.doctor.doctorName,
          existingOnboardingStatus: emailOwner.doctor.onboardingStatus,
          reason:
            'Bác sĩ đã tồn tại tại cơ sở y tế này (tự động bỏ qua an toàn)',
        });
        continue;
      }

      if (emailOwner || phoneOwner) {
        const conflictErrors: string[] = [];
        if (emailOwner && phoneOwner && emailOwner.id !== phoneOwner.id) {
          conflictErrors.push(
            'Email và số điện thoại đang trùng với hai tài khoản khác nhau trên hệ thống',
          );
        } else if (emailOwner) {
          conflictErrors.push(
            emailOwner.doctor?.facilityId === facilityId
              ? `Email đã thuộc về bác sĩ ${emailOwner.doctor.doctorName} tại CSYT nhưng số điện thoại không khớp`
              : 'Email đã tồn tại trên hệ thống',
          );
        } else if (phoneOwner) {
          conflictErrors.push(
            phoneOwner.doctor?.facilityId === facilityId
              ? `Số điện thoại đã thuộc về bác sĩ ${phoneOwner.doctor.doctorName} tại CSYT nhưng email không khớp`
              : 'Số điện thoại đã tồn tại trên hệ thống',
          );
        }

        invalidRows.push({
          rowNumber: row.rowNumber,
          raw: {
            doctorName: row.doctorName,
            email: row.email,
            phone: row.phone,
            specialty: row.specialty,
            academicTitle: row.academicTitle,
            experienceYears: row.experienceYears,
            bio: row.bio,
          },
          errors: conflictErrors,
        });
        continue;
      }

      validRows.push(row);
    }

    return { validRows, existingRows };
  }

  async previewDoctorsExcelImport(
    actor: AuthenticatedUser,
    file?: Express.Multer.File,
  ): Promise<BulkImportDoctorsPreviewResponseDto> {
    const facility = await this.assertActiveFacilityWithB2bContract(actor);
    if (!file) {
      throw new BadRequestException(
        'Vui lòng tải lên tệp Excel (.xlsx) để kiểm tra danh sách bác sĩ',
      );
    }

    const parsed = await parseDoctorsExcelBuffer(
      file.buffer,
      file.originalname,
    );

    const { invalidRows, candidateRows: parsedCandidates } =
      this.partitionParsedExcelRows(parsed.rows);

    // Đối chiếu chuyên khoa / học vị với danh mục CSDL
    const catalogs = await loadDoctorProvisionCatalogs(this.prisma, );
    const candidateRows: BulkDoctorNormalizedRowDto[] = [];
    for (const row of parsedCandidates) {
      const classification = this.resolveDoctorClassification(
        { specialty: row.specialty, academicTitle: row.academicTitle },
        catalogs,
      );
      if (classification.errors.length > 0) {
        invalidRows.push({
          rowNumber: row.rowNumber,
          raw: {
            doctorName: row.doctorName,
            email: row.email,
            phone: row.phone,
            specialty: row.specialty,
            academicTitle: row.academicTitle,
            experienceYears: row.experienceYears,
            bio: row.bio,
          },
          errors: classification.errors.map((e) => e.message),
        });
        continue;
      }
      candidateRows.push({
        ...row,
        specialty: classification.specialty,
        ...(classification.academicTitle
          ? { academicTitle: classification.academicTitle }
          : {}),
      });
    }

    const { validRows, existingRows } =
      await this.classifyExcelCandidateRowsAgainstDb(
        facility.id,
        candidateRows,
        invalidRows,
      );

    invalidRows.sort((a, b) => a.rowNumber - b.rowNumber);

    return {
      summary: {
        totalReadRows: parsed.totalReadRows,
        validCount: validRows.length,
        existingSkippedCount: existingRows.length,
        invalidCount: invalidRows.length,
        maxReadRows: MAX_BULK_IMPORT_READ_ROWS,
        maxConfirmBatch: MAX_BULK_IMPORT_CONFIRM_BATCH,
      },
      validRows,
      existingRows,
      invalidRows,
    };
  }

  private deduplicateBulkImportItems(
    items: ConfirmBulkImportDoctorsDto['doctors'],
    failedRows: BulkImportFailedRowDto[],
  ) {
    const seenEmails = new Set<string>();
    const seenPhones = new Set<string>();
    const dedupedItems: Array<{
      rowNumber?: number;
      email: string;
      phone: string;
      doctorName: string;
      specialty: string;
      academicTitle?: string;
      experienceYears: number;
      bio?: string;
    }> = [];

    for (const item of items) {
      const { errors, value } = validateDoctorProvisionFields(item);
      const { email, phone, doctorName } = value;

      if (errors.length > 0) {
        failedRows.push({
          rowNumber: item.rowNumber,
          doctorName: doctorName || String(item.doctorName ?? ''),
          email: email || String(item.email ?? ''),
          phone: phone || String(item.phone ?? ''),
          reason: errors.join('; '),
        });
        continue;
      }

      if (seenEmails.has(email) || seenPhones.has(phone)) {
        failedRows.push({
          rowNumber: item.rowNumber,
          doctorName,
          email,
          phone,
          reason:
            'Email hoặc số điện thoại bị trùng lặp trong danh sách xác nhận',
        });
        continue;
      }
      seenEmails.add(email);
      seenPhones.add(phone);

      dedupedItems.push({
        rowNumber: item.rowNumber,
        email,
        phone,
        doctorName,
        specialty: value.specialty || DEFAULT_DOCTOR_SPECIALTY,
        academicTitle: value.academicTitle,
        experienceYears: value.experienceYears,
        bio: value.bio,
      });
    }
    return dedupedItems;
  }

  private async filterExistingBulkImportUsers<
    T extends {
      rowNumber?: number;
      doctorName: string;
      email: string;
      phone: string;
    },
  >(dedupedItems: T[], failedRows: BulkImportFailedRowDto[]): Promise<T[]> {
    const readyToCreate: T[] = [];
    if (dedupedItems.length === 0) return readyToCreate;

    const candidateEmails = dedupedItems.map((i) => i.email);
    const candidatePhones = Array.from(
      new Set(
        dedupedItems.flatMap((i) => getVietnamesePhoneVariants(i.phone)),
      ),
    );
    const existingUsers = await this.prisma.user.findMany({
      where: {
        OR: [
          ...candidateEmails.map((em) => ({
            email: { equals: em, mode: 'insensitive' as const },
          })),
          { phone: { in: candidatePhones } },
        ],
      },
      select: { email: true, phone: true },
    });

    const existingEmailSet = new Set(
      existingUsers
        .map((u) => (u.email ? normalizeEmailValue(u.email) : ''))
        .filter(Boolean),
    );
    const existingPhoneSet = new Set(
      existingUsers
        .map((u) => (u.phone ? normalizeVietnameseMobilePhone(u.phone) : ''))
        .filter(Boolean),
    );

    for (const item of dedupedItems) {
      if (
        existingEmailSet.has(item.email) ||
        existingPhoneSet.has(item.phone)
      ) {
        failedRows.push({
          rowNumber: item.rowNumber,
          doctorName: item.doctorName,
          email: item.email,
          phone: item.phone,
          reason:
            'Email hoặc số điện thoại đã tồn tại trên hệ thống trước lúc xác nhận',
        });
        continue;
      }
      readyToCreate.push(item);
    }
    return readyToCreate;
  }

  private async sendBulkProvisioningEmails(
    createdPendingMail: Array<{
      rowNumber?: number;
      doctor: DoctorResponseDto;
      email: string;
      doctorName: string;
      initialPassword: string;
    }>,
    facilityName: string,
  ): Promise<BulkImportCreatedDoctorDto[]> {
    const createdDoctors: BulkImportCreatedDoctorDto[] = [];
    const MAIL_CONCURRENCY = 5;
    for (let i = 0; i < createdPendingMail.length; i += MAIL_CONCURRENCY) {
      const chunk = createdPendingMail.slice(i, i + MAIL_CONCURRENCY);
      const chunkResults = await Promise.all(
        chunk.map(async (entry) => {
          const mailResult = await this.sendDoctorProvisioningEmail({
            email: entry.email,
            doctorName: entry.doctorName,
            facilityName,
            initialPassword: entry.initialPassword,
          });
          return {
            rowNumber: entry.rowNumber,
            doctor: entry.doctor,
            mailSent: mailResult.mailSent,
            ...(mailResult.mailWarning
              ? { mailWarning: mailResult.mailWarning }
              : {}),
          };
        }),
      );
      createdDoctors.push(...chunkResults);
    }
    return createdDoctors;
  }

  async confirmDoctorsBulkImport(
    actor: AuthenticatedUser,
    dto: ConfirmBulkImportDoctorsDto,
    ip: string,
  ): Promise<ConfirmBulkImportDoctorsResponseDto> {
    const facility = await this.assertActiveFacilityWithB2bContract(actor);

    const items = dto?.doctors ?? [];
    if (items.length === 0) {
      throw new BadRequestException(
        'Vui lòng chọn ít nhất 1 bác sĩ để khởi tạo tài khoản',
      );
    }
    if (items.length > MAX_BULK_IMPORT_CONFIRM_BATCH) {
      throw new BadRequestException(
        `Mỗi lượt xác nhận chỉ được khởi tạo tối đa ${MAX_BULK_IMPORT_CONFIRM_BATCH} bác sĩ mới`,
      );
    }

    const failedRows: BulkImportFailedRowDto[] = [];
    const dedupedItems = this.deduplicateBulkImportItems(items, failedRows);

    const catalogs = await loadDoctorProvisionCatalogs(this.prisma, );
    const classifiedItems: Array<
      (typeof dedupedItems)[number] & {
        specialtyIds: string[];
        doctorDegree?: DoctorDegree;
        degreeId?: string;
        academicTitleId?: string;
      }
    > = [];
    for (const item of dedupedItems) {
      const classification = this.resolveDoctorClassification(
        { specialty: item.specialty, academicTitle: item.academicTitle },
        catalogs,
      );
      if (classification.errors.length > 0) {
        failedRows.push({
          rowNumber: item.rowNumber,
          doctorName: item.doctorName,
          email: item.email,
          phone: item.phone,
          reason: classification.errors.map((e) => e.message).join('; '),
        });
        continue;
      }
      classifiedItems.push({
        ...item,
        specialty: classification.specialty,
        academicTitle: classification.academicTitle,
        specialtyIds: classification.specialtyIds,
        doctorDegree: classification.doctorDegree,
        degreeId: classification.degreeId,
        academicTitleId: classification.academicTitleId,
      });
    }

    const readyToCreate = await this.filterExistingBulkImportUsers(
      classifiedItems,
      failedRows,
    );

    const preparedItems = await Promise.all(
      readyToCreate.map(async (item) => {
        const initialPassword = this.generateRandomInitialPassword();
        const passwordHash = await hash(initialPassword, 10);
        return { ...item, initialPassword, passwordHash };
      }),
    );

    const createdPendingMail: Array<{
      rowNumber?: number;
      doctor: DoctorResponseDto;
      email: string;
      doctorName: string;
      initialPassword: string;
    }> = [];

    for (const item of preparedItems) {
      try {
        const doctor = await this.createDoctorRecordsInTransaction({
          actorUserId: actor.id,
          facilityId: facility.id,
          ip,
          email: item.email,
          phone: item.phone,
          doctorName: item.doctorName,
          specialty: item.specialty,
          academicTitle: item.academicTitle,
          doctorDegree: item.doctorDegree,
          degreeId: item.degreeId,
          academicTitleId: item.academicTitleId,
          specialtyIds: item.specialtyIds,
          experienceYears: item.experienceYears,
          bio: item.bio,
          passwordHash: item.passwordHash,
        });
        createdPendingMail.push({
          rowNumber: item.rowNumber,
          doctor: {
            ...this.formatDoctor(doctor),
            email: doctor.user?.email ?? item.email,
            phone: doctor.user?.phone ?? item.phone,
          },
          email: item.email,
          doctorName: item.doctorName,
          initialPassword: item.initialPassword,
        });
      } catch (err: any) {
        const isUniqueViolation = err?.code === 'P2002';
        failedRows.push({
          rowNumber: item.rowNumber,
          doctorName: item.doctorName,
          email: item.email,
          phone: item.phone,
          reason: isUniqueViolation
            ? 'Email hoặc số điện thoại vừa được tạo bởi một thao tác khác'
            : err?.message || 'Không thể khởi tạo tài khoản bác sĩ',
        });
      }
    }

    const createdDoctors = await this.sendBulkProvisioningEmails(
      createdPendingMail,
      facility.facilityName,
    );

    const mailSentCount = createdDoctors.filter((d) => d.mailSent).length;
    const mailFailedCount = createdDoctors.length - mailSentCount;

    return {
      summary: {
        requestedCount: items.length,
        createdCount: createdDoctors.length,
        failedCount: failedRows.length,
        mailSentCount,
        mailFailedCount,
      },
      createdDoctors,
      failedRows,
    };
  }

  private validateDoctorCredentialSubmissionState(
    actor: AuthenticatedUser,
    doctor: any,
  ): void {
    if (actor.role === 'DOCTOR' && doctor.userId !== actor.id) {
      throw new ForbiddenException(
        'Bạn không có quyền nộp chứng chỉ cho bác sĩ khác',
      );
    }

    if (doctor.onboardingStatus === 'ACTIVE') {
      throw new BadRequestException(
        'Bác sĩ đã hoàn tất onboarding và đang hoạt động (ACTIVE), không thể nộp lại hồ sơ',
      );
    }
    if (doctor.onboardingStatus === 'PENDING_FACILITY_REVIEW') {
      throw new ConflictException(
        'Hồ sơ chứng chỉ của bác sĩ đã được nộp và đang chờ Cơ sở y tế thẩm định Cấp 1, không thể nộp đè.',
      );
    }
    if (doctor.onboardingStatus === 'FACILITY_VERIFIED') {
      throw new BadRequestException(
        'Hồ sơ bác sĩ đã được Cơ sở y tế duyệt Cấp 1 và đang chờ Quản trị viên thẩm định Cấp 2, không thể tự ý nộp đè.',
      );
    }
    if (doctor.onboardingStatus === 'SUSPENDED') {
      throw new BadRequestException(
        'Tài khoản bác sĩ đang bị tạm đình chỉ (SUSPENDED), không thể nộp hồ sơ.',
      );
    }
  }

  async submitDoctorCredentials(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: SubmitDoctorCredentialsDto,
    ip: string,
    uploadedFiles?: UploadedDoctorCredentialFiles,
  ): Promise<DoctorResponseDto> {
    const doctor =
      doctorId === 'me'
        ? await this.prisma.doctor.findFirst({
            where: { userId: actor.id },
            include: {
              facility: true,
              credentials: true,
              user: { select: { email: true, phone: true, avatarUrl: true } },
            },
          })
        : await this.prisma.doctor.findUnique({
            where: { id: doctorId },
            include: {
              facility: true,
              credentials: true,
              user: { select: { email: true, phone: true, avatarUrl: true } },
            },
          });

    if (!doctor) {
      throw new NotFoundException('Không tìm thấy thông tin bác sĩ');
    }

    const actualDoctorId = doctor.id;
    this.validateDoctorCredentialSubmissionState(actor, doctor);

    // Gom toàn bộ lỗi hồ sơ cá nhân + 3 giấy tờ để giao diện hiện đúng từng ô một lần.
    const credentialErrors = validateDoctorCredentialItems(dto.credentials ?? []);
    const { plans: filePlans, errors: fileErrors } = planDoctorCredentialFiles(
      dto,
      doctor.credentials ?? [],
      uploadedFiles,
    );
    const { errors: profileErrors, profile } =
      await resolveSubmittedDoctorProfile(this.prisma, actor, doctor, dto);
    const avatarFile = uploadedFiles?.avatar?.[0];
    const avatarErrors = this.collectAvatarErrors(
      avatarFile,
      doctor.user?.avatarUrl,
      actor.role === 'DOCTOR',
    );
    const invalidParams = [
      ...profileErrors,
      ...credentialErrors,
      ...fileErrors,
      ...avatarErrors,
    ];
    if (invalidParams.length > 0) {
      throw new ValidationException(invalidParams as any, invalidParams[0].message);
    }
    // Kiểm tra trùng số CCHN trước khi tải tệp lên kho lưu trữ.
    await assertPracticeLicenseNumberAvailable(this.prisma, actualDoctorId, dto.credentials);

    const preparedCredentials = await uploadAndPrepareDoctorCredentials(this.storage, this.logger, 
      actualDoctorId,
      dto,
      filePlans,
    );
    const avatarKey = avatarFile
      ? await uploadAvatarFile(this.storage, doctor.userId, avatarFile)
      : null;

    const submission = this.prisma.$transaction(async (tx) => {
      if (avatarKey || profile.doctorName) {
        await tx.user.update({
          where: { id: doctor.userId },
          data: {
            ...(avatarKey ? { avatarUrl: avatarKey } : {}),
            ...(profile.doctorName ? { fullName: profile.doctorName } : {}),
          },
        });
      }

      await tx.doctorCredential.deleteMany({
        where: { doctorId: actualDoctorId },
      });

      await tx.doctorCredential.createMany({
        data: preparedCredentials,
      });

      const catalogSnapshot = await resolveDoctorCatalogSnapshots(tx, {
        clinicalTierId: profile.clinicalTierId,
        degreeId: profile.degreeId,
        academicTitleId: profile.academicTitleId,
        specialtyIds: profile.specialtyIds,
        specialty: profile.specialty,
        academicTitle: profile.academicTitle,
        doctorDegree: profile.doctorDegree,
      });

      const updated = await tx.doctor.update({
        where: { id: actualDoctorId },
        data: {
          onboardingStatus: 'PENDING_FACILITY_REVIEW',
          rejectionReason: null,
          credentialsSubmittedAt: new Date(),
          ...(profile.doctorName ? { doctorName: profile.doctorName } : {}),
          ...(catalogSnapshot.doctorDegree !== undefined
            ? { doctorDegree: catalogSnapshot.doctorDegree }
            : {}),
          ...(catalogSnapshot.academicTitle !== undefined
            ? { academicTitle: catalogSnapshot.academicTitle }
            : {}),
          ...(catalogSnapshot.clinicalTier
            ? { clinicalTier: catalogSnapshot.clinicalTier }
            : {}),
          ...(catalogSnapshot.clinicalTierId
            ? { clinicalTierId: catalogSnapshot.clinicalTierId }
            : {}),
          // Học hàm/học vị đã chuẩn hoá → ghi đè cả 2 mã danh mục (xoá mã cũ nếu
          // bác sĩ hạ/đổi học hàm, VD từ PGS.TS.BS về BS.CKI).
          ...(profile.academicTitle
            ? {
                degreeId: catalogSnapshot.degreeId ?? null,
                academicTitleId: catalogSnapshot.academicTitleId ?? null,
              }
            : {}),
          ...(catalogSnapshot.specialty
            ? { specialty: catalogSnapshot.specialty }
            : {}),
          experienceYears: profile.experienceYears,
          ...(profile.bio !== undefined ? { bio: profile.bio } : {}),
          updatedAt: new Date(),
        },
        include: {
          facility: true,
          credentials: true,
          user: { select: { email: true, phone: true, avatarUrl: true } },
        },
      });

      await syncDoctorSpecialtiesInTx(
        tx,
        actualDoctorId,
        catalogSnapshot.resolvedSpecialtyIds,
        true,
      );

      const syncedSpecialties = await tx.doctorSpecialty?.findMany?.({
        where: { doctorId: actualDoctorId },
        include: { specialty: true },
        orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
      });

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'DOCTOR_CREDENTIALS_SUBMITTED',
          resourceName: 'Doctor',
          resourceId: actualDoctorId,
          clientIp: ip || '127.0.0.1',
          timestamp: new Date(),
        },
      });

      if (doctor.facility?.userId) {
        await tx.notification.create({
          data: {
            userId: doctor.facility.userId,
            title: 'Hồ sơ chứng chỉ bác sĩ mới cần thẩm định',
            content: `Bác sĩ ${profile.doctorName || doctor.doctorName} đã nộp đủ 3 tài liệu chứng chỉ hành nghề, đang chờ cơ sở y tế thẩm định Cấp 1.`,
            type: 'DOCTOR_CREDENTIALS_SUBMITTED',
            referenceId: actualDoctorId,
          },
        });
      }

      return syncedSpecialties
        ? { ...updated, doctorSpecialties: syncedSpecialties }
        : updated;
    });
    const updatedDoctor = await this.commitWithAvatar(
      submission,
      avatarKey,
      doctor.user?.avatarUrl,
    );

    return this.formatDoctor(updatedDoctor);
  }

  async getDoctorCredentialFile(
    actor: AuthenticatedUser,
    doctorId: string,
    credentialId: string,
    fileId?: string,
  ): Promise<{ bytes: Buffer; contentType: string }> {
    const doctor =
      doctorId === 'me'
        ? await this.prisma.doctor.findUnique({
            where: { userId: actor.id },
            include: { facility: true },
          })
        : await this.prisma.doctor.findUnique({
            where: { id: doctorId },
            include: { facility: true },
          });

    if (!doctor) {
      throw new NotFoundException('Không tìm thấy thông tin bác sĩ');
    }

    if (actor.role === 'DOCTOR' && doctor.userId !== actor.id) {
      throw new ForbiddenException(
        'Bạn không có quyền truy cập tài liệu của bác sĩ khác',
      );
    }
    if (
      actor.role === 'HEALTHCARE_FACILITY' &&
      doctor.facility?.userId !== actor.id
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền truy cập tài liệu bác sĩ của cơ sở y tế khác',
      );
    }

    const credential = await this.prisma.doctorCredential.findFirst({
      where: { id: credentialId, doctorId: doctor.id },
      select: { fileKey: true, files: true, credentialType: true },
    });

    const entries = readDoctorCredentialFiles(credential);
    const target = fileId
      ? entries.find((entry) => entry.id === fileId)
      : entries[0];
    if (!target?.fileKey) {
      throw new NotFoundException('Không tìm thấy tệp chứng chỉ trên hệ thống');
    }
    if (!this.storage) {
      throw new ServiceUnavailableException('Kho lưu trữ chưa sẵn sàng.');
    }

    return this.storage.downloadFile(target.fileKey);
  }

  private async assertFacilityOperationalB2bContract(
    facilityId: string,
  ): Promise<void> {
    if (!this.prisma.b2bStaffingContract?.findFirst) {
      return;
    }
    const contract = await this.prisma.b2bStaffingContract.findFirst({
      where: {
        facilityId,
        status: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED'] },
      },
      select: { id: true },
    });
    if (!contract) {
      throw new ForbiddenException(
        'Cơ sở y tế chưa có hợp đồng B2B hiệu lực để thực hiện thao tác này.',
      );
    }
  }

  /**
   * Chặn kích hoạt bác sĩ khi cơ sở y tế đã ngừng hoạt động hoặc hợp đồng B2B
   * không còn hiệu lực tại ngày hiện tại (B3).
   */
  private async assertFacilityEligibleForDoctorActivation(
    facilityId: string,
  ): Promise<void> {
    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { id: facilityId },
      select: {
        verificationStatus: true,
        user: { select: { status: true } },
      },
    });

    if (
      !facility ||
      facility.verificationStatus !== 'ACTIVE' ||
      facility.user?.status === 'SUSPENDED'
    ) {
      throw new ConflictException(
        'Cơ sở y tế của bác sĩ không còn ở trạng thái hoạt động. Không thể phê duyệt cấp 2.',
      );
    }

    const today = todayInVietnam();
    const activeContract = await this.prisma.b2bStaffingContract.findFirst({
      where: {
        facilityId,
        status: 'ACTIVE',
        startDate: { lte: today },
        endDate: { gte: today },
      },
      select: { id: true },
    });

    if (!activeContract) {
      throw new ConflictException(
        'Hợp đồng nhân lực B2B của cơ sở y tế không còn hiệu lực. Vui lòng gia hạn hợp đồng trước khi phê duyệt cấp 2.',
      );
    }
  }

  private async validateFacilityCredentialReview(
    actor: AuthenticatedUser,
    doctor: any,
    dto: FacilityVerifyCredentialsDto,
  ): Promise<void> {
    if (actor.role === 'HEALTHCARE_FACILITY') {
      if (doctor.facility.userId !== actor.id) {
        throw new ForbiddenException(
          'Chỉ cơ sở y tế quản lý trực tiếp bác sĩ này mới có quyền thẩm định cấp 1',
        );
      }
      if (doctor.facility.verificationStatus !== 'ACTIVE') {
        throw new ForbiddenException(
          'Cơ sở y tế chưa hoàn tất thẩm định pháp lý (ACTIVE).',
        );
      }
      await this.assertFacilityOperationalB2bContract(doctor.facility.id);
    } else if (actor.role !== 'ADMIN') {
      throw new ForbiddenException('Bạn không có quyền thẩm định hồ sơ bác sĩ');
    }

    if (doctor.onboardingStatus === 'ACTIVE') {
      throw new BadRequestException(
        'Bác sĩ đã ở trạng thái ACTIVE, không cần thẩm định lại',
      );
    }

    if (doctor.onboardingStatus !== 'PENDING_FACILITY_REVIEW') {
      throw new BadRequestException(
        'Hồ sơ bác sĩ chưa ở trạng thái chờ Cơ sở y tế thẩm định Cấp 1 (PENDING_FACILITY_REVIEW).',
      );
    }

    if (dto.approved) {
      const submittedTypes = new Set(
        (doctor.credentials ?? []).map((c: any) => c.credentialType),
      );
      const requiredTypes: DoctorCredentialType[] = [
        DoctorCredentialType.PRACTICE_LICENSE_CCHN,
        DoctorCredentialType.DEGREE,
        DoctorCredentialType.FAMILY_MEDICINE_CERT,
      ];
      const missingTypes = requiredTypes.filter((t) => !submittedTypes.has(t));
      if (missingTypes.length > 0) {
        throw new BadRequestException(
          `Bác sĩ chưa nộp đủ 3 loại văn bằng chứng chỉ bắt buộc để thẩm định (${missingTypes
            .map((t) => resolveCredentialLabel(t))
            .join(', ')}).`,
        );
      }
    }

    if (
      !dto.approved &&
      (!dto.rejectionReason || !dto.rejectionReason.trim())
    ) {
      throw new BadRequestException(
        'Vui lòng cung cấp lý do từ chối thẩm định (rejectionReason)',
      );
    }
  }

  private async applyFacilityCredentialDecisionInTx(
    tx: Prisma.TransactionClient,
    actorId: string,
    doctorId: string,
    doctor: any,
    dto: FacilityVerifyCredentialsDto,
    ip: string,
  ) {
    if (dto.approved) {
      await tx.doctorCredential.updateMany({
        where: { doctorId },
        data: {
          facilityVerified: true,
          facilityVerifiedBy: actorId,
          facilityVerifiedAt: new Date(),
          rejectionReason: null,
        },
      });

      const guarded = await tx.doctor.updateMany({
        where: { id: doctorId, onboardingStatus: 'PENDING_FACILITY_REVIEW' },
        data: {
          onboardingStatus: 'FACILITY_VERIFIED',
          rejectionReason: null,
          updatedAt: new Date(),
        },
      });
      if (guarded.count === 0) {
        throw new ConflictException(
          'Hồ sơ bác sĩ vừa được xử lý bởi người khác. Vui lòng tải lại trang để xem trạng thái mới nhất.',
        );
      }

      const doc = await tx.doctor.findUniqueOrThrow({
        where: { id: doctorId },
        include: {
          facility: true,
          credentials: true,
          user: { select: { email: true, phone: true, avatarUrl: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          actorUserId: actorId,
          action: 'DOCTOR_CREDENTIALS_FACILITY_VERIFIED',
          resourceName: 'Doctor',
          resourceId: doctorId,
          clientIp: ip || '127.0.0.1',
          timestamp: new Date(),
        },
      });

      const admins = await tx.user.findMany({
        where: { role: 'ADMIN', status: 'ACTIVE' },
      });

      for (const admin of admins) {
        await tx.notification.create({
          data: {
            userId: admin.id,
            title: 'Hồ sơ bác sĩ đã được CSYT thẩm định Cấp 1',
            content: `Hồ sơ bác sĩ ${doctor.doctorName} (${doctor.facility.facilityName}) đã qua thẩm định Cấp 1, chờ phê duyệt Cấp 2.`,
            type: 'DOCTOR_FACILITY_VERIFIED',
            referenceId: doctor.id,
          },
        });
      }

      return doc;
    }

    const rejectionReason =
      dto.rejectionReason?.trim() || 'Cơ sở y tế từ chối thẩm định';
    await tx.doctorCredential.updateMany({
      where: { doctorId },
      data: {
        facilityVerified: false,
        rejectionReason,
      },
    });

    const guarded = await tx.doctor.updateMany({
      where: { id: doctorId, onboardingStatus: 'PENDING_FACILITY_REVIEW' },
      data: {
        onboardingStatus: 'PENDING_SUBMISSION',
        rejectionReason,
        updatedAt: new Date(),
      },
    });
    if (guarded.count === 0) {
      throw new ConflictException(
        'Hồ sơ bác sĩ vừa được xử lý bởi người khác. Vui lòng tải lại trang để xem trạng thái mới nhất.',
      );
    }

    const doc = await tx.doctor.findUniqueOrThrow({
      where: { id: doctorId },
      include: {
        facility: true,
        credentials: true,
        user: { select: { email: true, phone: true, avatarUrl: true } },
      },
    });

    await tx.auditLog.create({
      data: {
        actorUserId: actorId,
        action: 'DOCTOR_CREDENTIALS_FACILITY_REJECTED',
        resourceName: 'Doctor',
        resourceId: doctorId,
        clientIp: ip || '127.0.0.1',
        timestamp: new Date(),
      },
    });

    await tx.notification.create({
      data: {
        userId: doctor.userId,
        title: 'Hồ sơ văn bằng chuyên môn bị Cơ sở y tế từ chối',
        content: `Cơ sở y tế đã từ chối hồ sơ chuyên môn của bạn. Lý do: ${dto.rejectionReason || 'Không đạt yêu cầu'}. Vui lòng cập nhật lại.`,
        type: 'DOCTOR_FACILITY_REJECTED',
        referenceId: doctor.id,
      },
    });

    return doc;
  }

  async approveDoctorCredentialsByFacility(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: FacilityVerifyCredentialsDto,
    ip: string,
  ): Promise<DoctorResponseDto> {
    const doctor = await this.prisma.doctor.findUnique({
      where: { id: doctorId },
      include: {
        facility: true,
        credentials: true,
        user: { select: { email: true, phone: true, avatarUrl: true } },
      },
    });

    if (!doctor) {
      throw new NotFoundException('Không tìm thấy thông tin bác sĩ');
    }

    await this.validateFacilityCredentialReview(actor, doctor, dto);

    const updated = await this.prisma.$transaction((tx) =>
      this.applyFacilityCredentialDecisionInTx(
        tx,
        actor.id,
        doctorId,
        doctor,
        dto,
        ip,
      ),
    );

    return this.formatDoctor(updated);
  }

  private async applyPlatformCredentialDecisionInTx(
    tx: Prisma.TransactionClient,
    actorId: string,
    doctorId: string,
    doctor: any,
    approved: boolean,
    rejectionReason: string | undefined,
    ip: string,
  ) {
    if (approved) {
      await tx.doctorCredential.updateMany({
        where: { doctorId },
        data: {
          platformApproved: true,
          platformApprovedBy: actorId,
          platformApprovedAt: new Date(),
          rejectionReason: null,
        },
      });

      await tx.user.update({
        where: { id: doctor.userId },
        data: { status: 'ACTIVE' },
      });

      const guarded = await tx.doctor.updateMany({
        where: { id: doctorId, onboardingStatus: 'FACILITY_VERIFIED' },
        data: {
          onboardingStatus: 'ACTIVE',
          rejectionReason: null,
          updatedAt: new Date(),
        },
      });
      if (guarded.count === 0) {
        throw new ConflictException(
          'Hồ sơ bác sĩ vừa được xử lý bởi người khác. Vui lòng tải lại trang để xem trạng thái mới nhất.',
        );
      }

      const doc = await tx.doctor.findUniqueOrThrow({
        where: { id: doctorId },
        include: {
          facility: true,
          credentials: true,
          user: { select: { email: true, phone: true, avatarUrl: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          actorUserId: actorId,
          action: 'DOCTOR_CREDENTIALS_PLATFORM_APPROVED',
          resourceName: 'Doctor',
          resourceId: doctorId,
          clientIp: ip || '127.0.0.1',
          timestamp: new Date(),
        },
      });

      await tx.notification.create({
        data: {
          userId: doctor.userId,
          title: 'Chúc mừng! Hồ sơ bác sĩ của bạn đã được phê duyệt',
          content:
            'Hồ sơ văn bằng và chứng chỉ hành nghề của bạn đã được Quản trị viên FamiDoc phê duyệt cấp 2. Tài khoản của bạn hiện đã được kích hoạt (ACTIVE) và sẵn sàng tiếp nhận hộ gia đình.',
          type: 'DOCTOR_PLATFORM_APPROVED',
          referenceId: doctor.id,
        },
      });

      if (doctor.facility?.userId) {
        await tx.notification.create({
          data: {
            userId: doctor.facility.userId,
            title: 'Hoàn tất onboarding bác sĩ trực thuộc',
            content: `Bác sĩ ${doctor.doctorName} đã được Quản trị viên Nền tảng phê duyệt Cấp 2 và chính thức kích hoạt hoạt động (ACTIVE).`,
            type: 'DOCTOR_ONBOARDING_COMPLETED',
            referenceId: doctor.id,
          },
        });
      }

      return doc;
    }

    await tx.doctorCredential.updateMany({
      where: { doctorId },
      data: {
        facilityVerified: false,
        platformApproved: false,
        rejectionReason,
      },
    });

    const guarded = await tx.doctor.updateMany({
      where: { id: doctorId, onboardingStatus: 'FACILITY_VERIFIED' },
      data: {
        onboardingStatus: 'PENDING_SUBMISSION',
        rejectionReason,
        updatedAt: new Date(),
      },
    });
    if (guarded.count === 0) {
      throw new ConflictException(
        'Hồ sơ bác sĩ vừa được xử lý bởi người khác. Vui lòng tải lại trang để xem trạng thái mới nhất.',
      );
    }

    const doc = await tx.doctor.findUniqueOrThrow({
      where: { id: doctorId },
      include: {
        facility: true,
        credentials: true,
        user: { select: { email: true, phone: true, avatarUrl: true } },
      },
    });

    await tx.auditLog.create({
      data: {
        actorUserId: actorId,
        action: 'DOCTOR_CREDENTIALS_PLATFORM_REJECTED',
        resourceName: 'Doctor',
        resourceId: doctorId,
        clientIp: ip || '127.0.0.1',
        timestamp: new Date(),
      },
    });

    await tx.notification.create({
      data: {
        userId: doctor.userId,
        title: 'Hồ sơ văn bằng chuyên môn bị Quản trị viên từ chối',
        content: `Quản trị viên đã từ chối phê duyệt hồ sơ chuyên môn của bạn. Lý do: ${rejectionReason}. Vui lòng kiểm tra và bổ sung lại.`,
        type: 'DOCTOR_PLATFORM_REJECTED',
        referenceId: doctor.id,
      },
    });

    if (doctor.facility?.userId) {
      await tx.notification.create({
        data: {
          userId: doctor.facility.userId,
          title: 'Hồ sơ bác sĩ bị Quản trị viên từ chối ở Cấp 2',
          content: `Hồ sơ bác sĩ ${doctor.doctorName} không đạt phê duyệt Cấp 2. Lý do: ${rejectionReason}. Bác sĩ cần bổ sung và gửi lại để CSYT thẩm định lại.`,
          type: 'DOCTOR_PLATFORM_REJECTED',
          referenceId: doctor.id,
        },
      });
    }

    return doc;
  }

  private async sendPlatformCredentialReviewEmails(
    doctor: any,
    approved: boolean,
    rejectionReason?: string,
  ): Promise<void> {
    if (!this.mailerService?.sendMail) return;

    const docUser = await this.prisma.user.findUnique({
      where: { id: doctor.userId },
    });
    const facUser = doctor.facility?.userId
      ? await this.prisma.user.findUnique({
          where: { id: doctor.facility.userId },
        })
      : null;

    const loginUrl = resolveAppPublicUrl('/login');

    if (approved) {
      if (docUser?.email) {
        try {
          await this.mailerService.sendMail({
            to: docUser.email,
            ...buildDoctorLevel2ApprovedEmail({
              doctorName: doctor.doctorName,
              loginUrl,
            }),
          });
        } catch (err) {
          this.logger.warn(
            `Gửi email duyệt Cấp 2 tới bác sĩ ${docUser.email} thất bại: ${(err as Error)?.message ?? err}`,
          );
        }
      }

      if (facUser?.email && facUser.email !== docUser?.email) {
        try {
          await this.mailerService.sendMail({
            to: facUser.email,
            ...buildDoctorLevel2ApprovedFacilityNoticeEmail({
              facilityName: doctor.facility.facilityName,
              doctorName: doctor.doctorName,
              loginUrl,
            }),
          });
        } catch (err) {
          this.logger.warn(
            `Gửi email duyệt Cấp 2 tới CSYT ${facUser.email} thất bại: ${(err as Error)?.message ?? err}`,
          );
        }
      }
      return;
    }

    if (docUser?.email) {
      try {
        await this.mailerService.sendMail({
          to: docUser.email,
          ...buildDoctorLevel2RejectedEmail({
            doctorName: doctor.doctorName,
            rejectionReason: rejectionReason ?? '',
            loginUrl,
          }),
        });
      } catch (err) {
        this.logger.warn(
          `Gửi email từ chối Cấp 2 tới bác sĩ ${docUser.email} thất bại: ${(err as Error)?.message ?? err}`,
        );
      }
    }

    if (facUser?.email && facUser.email !== docUser?.email) {
      try {
        await this.mailerService.sendMail({
          to: facUser.email,
          ...buildDoctorLevel2RejectedFacilityNoticeEmail({
            facilityName: doctor.facility.facilityName,
            doctorName: doctor.doctorName,
            rejectionReason: rejectionReason ?? '',
            loginUrl,
          }),
        });
      } catch (err) {
        this.logger.warn(
          `Gửi email từ chối Cấp 2 tới CSYT ${facUser.email} thất bại: ${(err as Error)?.message ?? err}`,
        );
      }
    }
  }

  async approveDoctorCredentialsByPlatform(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: PlatformApproveCredentialsDto,
    ip: string,
  ): Promise<DoctorResponseDto> {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên Nền tảng mới có quyền phê duyệt cấp 2',
      );
    }

    const doctor = await this.prisma.doctor.findUnique({
      where: { id: doctorId },
      include: {
        facility: true,
        credentials: true,
        user: { select: { email: true, phone: true, avatarUrl: true } },
      },
    });

    if (!doctor) {
      throw new NotFoundException('Không tìm thấy thông tin bác sĩ');
    }

    if (doctor.onboardingStatus !== 'FACILITY_VERIFIED') {
      throw new BadRequestException(
        'Hồ sơ bác sĩ phải được Cơ sở y tế thẩm định cấp 1 (FACILITY_VERIFIED) trước khi Quản trị viên duyệt kích hoạt',
      );
    }

    if (dto.approved) {
      const requiredDefs: Array<{ type: string; label: string }> = [
        { type: 'PRACTICE_LICENSE_CCHN', label: 'Chứng chỉ / Giấy phép hành nghề (CCHN/GPHN)' },
        { type: 'DEGREE', label: 'Bằng chuyên môn' },
        { type: 'FAMILY_MEDICINE_CERT', label: 'Chứng chỉ Y học gia đình' },
      ];
      const creds = Array.isArray(doctor.credentials) ? doctor.credentials : [];
      const missingLabels = requiredDefs
        .filter((def) => {
          const found = creds.find((c: any) => c.credentialType === def.type);
          return !found || !String(found.fileUrl ?? '').trim();
        })
        .map((def) => def.label);

      if (missingLabels.length > 0) {
        throw new BadRequestException(
          `Hồ sơ chưa đủ 3 loại văn bằng/chứng chỉ bắt buộc kèm bản scan để kích hoạt (thiếu: ${missingLabels.join(', ')}).`,
        );
      }

      await this.assertFacilityEligibleForDoctorActivation(doctor.facility.id);
    }

    if (
      !dto.approved &&
      (!dto.rejectionReason || !dto.rejectionReason.trim())
    ) {
      throw new BadRequestException(
        'Vui lòng cung cấp lý do từ chối phê duyệt (rejectionReason)',
      );
    }

    const rejectionReason = !dto.approved
      ? dto.rejectionReason?.trim() || 'Quản trị viên từ chối phê duyệt cấp 2'
      : undefined;

    const updated = await this.prisma.$transaction((tx) =>
      this.applyPlatformCredentialDecisionInTx(
        tx,
        actor.id,
        doctorId,
        doctor,
        dto.approved,
        rejectionReason,
        ip,
      ),
    );

    await this.sendPlatformCredentialReviewEmails(
      doctor,
      dto.approved,
      rejectionReason,
    );

    return this.formatDoctor(updated);
  }

  async getDoctorProfile(
    actor: AuthenticatedUser,
    doctorId: string,
  ): Promise<DoctorResponseDto> {
    if (doctorId === 'me') {
      const doc = await this.prisma.doctor.findUnique({
        where: { userId: actor.id },
        include: DOCTOR_DETAIL_INCLUDE,
      });
      if (!doc) {
        throw new NotFoundException(
          'Không tìm thấy thông tin bác sĩ liên kết với tài khoản này',
        );
      }
      return this.formatDoctor(doc);
    }

    const doctor = await this.prisma.doctor.findUnique({
      where: { id: doctorId },
      include: DOCTOR_DETAIL_INCLUDE,
    });

    if (!doctor) {
      throw new NotFoundException('Không tìm thấy thông tin bác sĩ');
    }

    if (actor.role === 'HEALTHCARE_FACILITY') {
      if (doctor.facility?.userId !== actor.id) {
        throw new ForbiddenException(
          'Bạn không có quyền xem thông tin bác sĩ của cơ sở y tế khác',
        );
      }
    }

    return this.formatDoctor(doctor);
  }

  async listDoctors(
    actor: AuthenticatedUser,
    query: ListDoctorsQueryDto,
  ): Promise<{
    items: DoctorResponseDto[];
    total: number;
    page: number;
    limit: number;
    statusCounts: DoctorStatusCounts;
  }> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(50, Math.max(1, query.limit || 10));
    const skip = (page - 1) * limit;

    const baseWhere: any = {};

    if (actor.role === 'HEALTHCARE_FACILITY') {
      const facility = await this.prisma.healthcareFacility.findUnique({
        where: { userId: actor.id },
      });
      if (!facility || facility.verificationStatus !== 'ACTIVE') {
        throw new ForbiddenException(
          'Cơ sở y tế chưa hoàn tất thẩm định pháp lý (ACTIVE).',
        );
      }
      await this.assertFacilityOperationalB2bContract(facility.id);
      baseWhere.facilityId = facility.id;
    } else if (actor.role === 'ADMIN') {
      if (query.facilityId) {
        baseWhere.facilityId = query.facilityId;
      }
    } else {
      throw new ForbiddenException(
        'Bạn không có quyền xem danh sách nhân sự bác sĩ',
      );
    }

    const trimmedSearch = query.search?.trim();
    if (trimmedSearch) {
      baseWhere.OR = [
        { doctorName: { contains: trimmedSearch, mode: 'insensitive' } },
        { specialty: { contains: trimmedSearch, mode: 'insensitive' } },
        {
          credentials: {
            some: {
              certificateNumber: { contains: trimmedSearch, mode: 'insensitive' },
            },
          },
        },
      ];
    }

    const where: any = { ...baseWhere };
    if (query.onboardingStatus) {
      where.onboardingStatus = query.onboardingStatus;
    }
    if (typeof query.acceptingNewContracts === 'boolean') {
      where.acceptingNewContracts = query.acceptingNewContracts;
    }
    if (query.clinicalTierId) {
      where.clinicalTierId = query.clinicalTierId;
    }
    if (query.specialtyId) {
      where.doctorSpecialties = { some: { specialtyId: query.specialtyId } };
    } else if (query.specialty?.trim()) {
      const spFilter = query.specialty.trim();
      const spOr = [
        { specialty: { contains: spFilter, mode: 'insensitive' } },
        {
          doctorSpecialties: {
            some: {
              specialty: {
                nameVi: { contains: spFilter, mode: 'insensitive' },
              },
            },
          },
        },
      ];
      if (where.OR) {
        where.AND = [...(where.AND ?? []), { OR: spOr }];
      } else {
        where.OR = spOr;
      }
    }

    const orderBy =
      query.onboardingStatus === 'FACILITY_VERIFIED'
        ? [{ credentialsSubmittedAt: 'asc' as const }, { createdAt: 'asc' as const }]
        : [{ createdAt: 'desc' as const }];

    const [total, items, groupedCounts] = await Promise.all([
      this.prisma.doctor.count({ where }),
      this.prisma.doctor.findMany({
        where,
        skip,
        take: limit,
        include: {
          facility: true,
          credentials: true,
          user: { select: { email: true, phone: true, avatarUrl: true } },
        },
        orderBy,
      }),
      typeof this.prisma.doctor.groupBy === 'function'
        ? this.prisma.doctor.groupBy({
            by: ['onboardingStatus'],
            where: baseWhere,
            _count: { _all: true },
          })
        : Promise.resolve([]),
    ]);

    const statusCounts: DoctorStatusCounts = {
      ALL: 0,
      FACILITY_VERIFIED: 0,
      PENDING_FACILITY_REVIEW: 0,
      ACTIVE: 0,
      PENDING_SUBMISSION: 0,
      SUSPENDED: 0,
    };

    if (Array.isArray(groupedCounts) && groupedCounts.length > 0) {
      for (const row of groupedCounts as Array<{
        onboardingStatus: keyof Omit<DoctorStatusCounts, 'ALL'>;
        _count: { _all: number };
      }>) {
        const count = row._count?._all ?? 0;
        if (row.onboardingStatus in statusCounts) {
          statusCounts[row.onboardingStatus] = count;
        }
        statusCounts.ALL += count;
      }
    } else if (!query.onboardingStatus) {
      statusCounts.ALL = total;
    }

    const doctorIds = items.map((doc) => doc.id);
    const activeHeldMap =
      typeof this.prisma.medicalContract?.findMany === 'function'
        ? await countActiveAndHeldMap(this.prisma, doctorIds)
        : new Map<string, number>();

    const pendingContractMap = new Map<string, number>();
    if (
      doctorIds.length > 0 &&
      typeof this.prisma.medicalContract?.groupBy === 'function'
    ) {
      const pendingGroups = await this.prisma.medicalContract.groupBy({
        by: ['doctorId'],
        where: {
          doctorId: { in: doctorIds },
          contractStatus: {
            in: [
              'PENDING_DOCTOR_REVIEW',
              'PENDING_APPROVAL',
              'PENDING_PAYMENT',
              'PAID_PENDING_APPROVAL',
              'PENDING_ACTIVATION',
            ],
          },
        },
        _count: { _all: true },
      });
      for (const row of pendingGroups as Array<{
        doctorId: string | null;
        _count: { _all: number };
      }>) {
        if (row.doctorId) {
          pendingContractMap.set(row.doctorId, row._count?._all ?? 0);
        }
      }
    }

    return {
      items: items.map((doc) => ({
        ...this.formatDoctor(
          doc,
          activeHeldMap.get(doc.id) ?? doc.activePanelCount ?? 0,
        ),
        pendingContractCount: pendingContractMap.get(doc.id) ?? 0,
      })),
      total,
      page,
      limit,
      statusCounts,
    };
  }

  async listFacilityDoctors(
    actor: AuthenticatedUser,
    query: ListDoctorsQueryDto,
  ): Promise<{
    items: DoctorResponseDto[];
    total: number;
    page: number;
    limit: number;
  }> {
    if (actor.role !== 'HEALTHCARE_FACILITY') {
      throw new ForbiddenException(
        'Chỉ Cơ sở y tế mới có quyền xem danh sách bác sĩ trực thuộc',
      );
    }
    return this.listDoctors(actor, query);
  }

  private formatDoctor(
    doctor: any,
    activeAndHeldCountOverride?: number,
    mailResult?: { mailSent: boolean; mailWarning?: string },
  ): DoctorResponseDto {
    const activeAndHeld =
      activeAndHeldCountOverride ?? doctor.activePanelCount ?? 0;
    const quota = computeQuotaMetrics(doctor.maxPanelCapacity, activeAndHeld);
    const clinicalTier: DoctorClinicalTier =
      doctor.clinicalTier ??
      inferDoctorClinicalTier(
        doctor.experienceYears ?? 0,
        doctor.academicTitle,
      );

    const specialties = Array.isArray(doctor.doctorSpecialties)
      ? doctor.doctorSpecialties
          .filter((ds: any) => ds?.specialty)
          .map((ds: any) => ({
            id: ds.specialty.id,
            code: ds.specialty.code,
            nameVi: ds.specialty.nameVi,
            isPrimary: Boolean(ds.isPrimary),
          }))
      : undefined;
    const flatSpecialty =
      doctor.specialty ||
      (specialties && specialties.length > 0
        ? specialties.map((s: any) => s.nameVi).join(' & ')
        : '');

    return {
      id: doctor.id,
      userId: doctor.userId,
      facilityId: doctor.facilityId,
      avatarUrl: resolveAvatarUrl(doctor.user?.avatarUrl),
      ...(doctor.user?.email ? { email: doctor.user.email } : {}),
      ...(doctor.user?.phone ? { phone: doctor.user.phone } : {}),
      doctorName: doctor.doctorName,
      specialty: flatSpecialty,
      ...(specialties ? { specialties } : {}),
      academicTitle: doctor.academicTitle,
      doctorDegree: doctor.doctorDegree ?? null,
      ...(doctor.clinicalTierId !== undefined
        ? { clinicalTierId: doctor.clinicalTierId }
        : {}),
      ...(doctor.degreeId !== undefined ? { degreeId: doctor.degreeId } : {}),
      ...(doctor.academicTitleId !== undefined
        ? { academicTitleId: doctor.academicTitleId }
        : {}),
      ...(doctor.clinicalTierCatalog
        ? {
            clinicalTierObj: {
              id: doctor.clinicalTierCatalog.id,
              code: doctor.clinicalTierCatalog.code,
              nameVi: doctor.clinicalTierCatalog.nameVi,
              shortName: doctor.clinicalTierCatalog.shortName ?? null,
            },
          }
        : {}),
      ...(doctor.degreeCatalog
        ? {
            degreeObj: {
              id: doctor.degreeCatalog.id,
              code: doctor.degreeCatalog.code,
              nameVi: doctor.degreeCatalog.nameVi,
              shortName: doctor.degreeCatalog.shortName ?? null,
            },
          }
        : {}),
      ...(doctor.academicTitleCatalog
        ? {
            academicTitleObj: {
              id: doctor.academicTitleCatalog.id,
              code: doctor.academicTitleCatalog.code,
              nameVi: doctor.academicTitleCatalog.nameVi,
              shortName: doctor.academicTitleCatalog.shortName ?? null,
            },
          }
        : {}),
      ...(Array.isArray(doctor.credentials)
        ? {
            doctorPriceGroup: effectiveDoctorGroup({
              doctorDegree: doctor.doctorDegree ?? null,
              degreeVerified: doctor.credentials.some(
                (c: any) => c.credentialType === 'DEGREE' && c.platformApproved,
              ),
            }),
          }
        : {}),
      ...(doctor.facility?.facilityTier
        ? { facilityTier: effectiveFacilityTier(doctor.facility) }
        : {}),
      experienceYears: doctor.experienceYears,
      clinicalTier,
      bio: doctor.bio,
      activePanelCount: doctor.activePanelCount,
      maxPanelCapacity: doctor.maxPanelCapacity,
      activeAndHeldCount: quota.activeAndHeldCount,
      remainingSlots: quota.remainingSlots,
      isQuotaFull: quota.isQuotaFull,
      ratingAvg: Number(doctor.ratingAvg),
      totalReviews: doctor.totalReviews,
      onboardingStatus: doctor.onboardingStatus,
      acceptingNewContracts:
        (doctor as { acceptingNewContracts?: boolean }).acceptingNewContracts ??
        true,
      unavailableReason:
        (doctor as { unavailableReason?: string | null }).unavailableReason ??
        null,
      unavailableSince:
        (doctor as { unavailableSince?: Date | null }).unavailableSince ?? null,
      rejectionReason: doctor.rejectionReason ?? null,
      credentialsSubmittedAt: doctor.credentialsSubmittedAt ?? null,
      createdAt: doctor.createdAt,
      updatedAt: doctor.updatedAt,
      ...(doctor.facility
        ? {
            facility: {
              id: doctor.facility.id,
              facilityName: doctor.facility.facilityName,
              address: doctor.facility.address,
              hotline: doctor.facility.hotline,
            },
          }
        : {}),
      ...(doctor.credentials
        ? {
            credentials: doctor.credentials.map((c: any) => ({
              id: c.id,
              credentialType: c.credentialType,
              certificateNumber: c.certificateNumber,
              issueDate: c.issueDate,
              issuingAuthority: c.issuingAuthority,
              fileUrl: c.fileUrl,
              files: readDoctorCredentialFiles(c).map((entry) => ({
                id: entry.id,
                fileName: entry.fileName,
                mimeType: entry.mimeType,
                size: entry.size,
                uploadedAt: entry.uploadedAt,
                fileUrl:
                  entry.id === 'legacy'
                    ? `/api/v1/doctors/${doctor.id}/credentials/${c.id}/file`
                    : `/api/v1/doctors/${doctor.id}/credentials/${c.id}/files/${entry.id}`,
              })),
              facilityVerified: c.facilityVerified,
              facilityVerifiedAt: c.facilityVerifiedAt,
              platformApproved: c.platformApproved,
              platformApprovedAt: c.platformApprovedAt,
              rejectionReason: c.rejectionReason,
            })),
          }
        : {}),
      ...(mailResult
        ? {
            mailSent: mailResult.mailSent,
            ...(mailResult.mailWarning
              ? { mailWarning: mailResult.mailWarning }
              : {}),
          }
        : {}),
    };
  }

  // ==========================================
  // FACILITY ONBOARDING METHODS (ADMIN-LED)
  // ==========================================

  private generateRandomInitialPassword(): string {
    return `Fd!${randomBytes(12).toString('base64url')}9`;
  }

  private async createFacilityRecordsInTx(
    tx: Prisma.TransactionClient,
    params: {
      actorId: string;
      email: string;
      phone: string;
      facilityName: string;
      representativeName: string;
      address: string;
      provinceName: string;
      wardName: string;
      facilityTierId: string;
      facilityTier: 'STANDARD_CLINIC' | 'PREMIUM_PRIVATE' | 'PROVINCIAL' | 'CENTRAL';
      technicalLevel: 'INITIAL' | 'BASIC' | 'SPECIALIZED';
      passwordHash: string;
      randomSuffix: string;
      ip: string;
    },
  ) {
    const newUser = await tx.user.create({
      data: {
        email: params.email,
        phone: params.phone,
        fullName: params.representativeName,
        passwordHash: params.passwordHash,
        role: 'HEALTHCARE_FACILITY',
        status: 'ACTIVE',
        mustChangePassword: true,
      },
    });

    const facility = await tx.healthcareFacility.create({
      data: {
        userId: newUser.id,
        facilityName: params.facilityName,
        address: params.address,
        provinceName: params.provinceName,
        wardName: params.wardName,
        hotline: params.phone,
        facilityTierId: params.facilityTierId,
        facilityTier: params.facilityTier,
        // BE-P11: Admin tạo CSYT và chọn hạng → coi như đã xác nhận hạng.
        facilityTierVerifiedAt: new Date(),
        facilityTierVerifiedBy: params.actorId,
        technicalLevel: params.technicalLevel,
        licenseNumber: `PENDING_LICENSE_${params.randomSuffix}`,
        taxCode: `PENDING_TAX_${params.randomSuffix}`,
        bankName: 'CHƯA_CẬP_NHẬT',
        bankAccountNumber: 'CHƯA_CẬP_NHẬT',
        bankAccountHolder: 'CHƯA_CẬP_NHẬT',
        verificationStatus: 'PENDING',
      },
      include: { user: true, facilityTierCatalog: true },
    });

    await tx.auditLog.create({
      data: {
        actorUserId: params.actorId,
        action: 'FACILITY_ACCOUNT_CREATED_BY_ADMIN',
        resourceName: 'HealthcareFacility',
        resourceId: facility.id,
        clientIp: params.ip || '127.0.0.1',
        timestamp: new Date(),
      },
    });

    await tx.notification.create({
      data: {
        userId: newUser.id,
        title: 'Tài khoản Cơ sở Y tế đã được khởi tạo',
        content:
          'Quản trị viên đã tạo tài khoản cổng đối tác cho cơ sở y tế của bạn. Vui lòng hoàn thiện và nộp hồ sơ pháp lý để được thẩm định kích hoạt.',
        type: 'FACILITY_ACCOUNT_CREATED',
        referenceId: facility.id,
      },
    });

    return facility;
  }

  async createFacilityByAdmin(
    actor: AuthenticatedUser,
    dto: CreateFacilityDto,
    ip: string,
    idempotencyKey?: string,
  ): Promise<FacilityResponseDto> {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên mới có quyền khởi tạo tài khoản Cơ sở y tế',
      );
    }

    // BR-CREATE-04 / ERR-CREATE-BE-01: Idempotency-Key chống double-submit
    // (cache trong bộ nhớ, TTL 10 phút, khóa theo `${actor.id}:${idempotencyKey}`).
    if (idempotencyKey) {
      const cacheKey = `${actor.id}:${idempotencyKey}`;
      const cached = this.facilityIdempotencyCache.get(cacheKey);
      if (cached && Date.now() - cached.createdAt.getTime() < 10 * 60 * 1000) {
        return cached.response;
      }
    }

    const email = normalizeEmailValue(dto.email);
    const phone = normalizeVietnameseMobilePhone(dto.phone);
    if (!VN_MOBILE_PHONE_REGEX.test(phone)) {
      throw new ValidationException(
        [
          {
            field: 'phone',
            message:
              'Số điện thoại phải là số di động Việt Nam 10 chữ số (đầu 03, 05, 07, 08, 09)',
            issue: ValidationIssue.INVALID_FORMAT,
          },
        ],
        'Số điện thoại không đúng định dạng di động Việt Nam',
      );
    }
    const facilityName = dto.facilityName.trim();
    const representativeName = dto.representativeName.trim();
    const provinceName = (dto.provinceName ?? '').trim();
    const wardName = (dto.wardName ?? '').trim();
    const streetAddress = dto.address.trim();

    const addressHelper =
      this.vietnamAddressService ?? this.defaultVietnamAddressService;
    const isValidArea = await addressHelper.validateProvinceWard(
      provinceName,
      wardName,
    );
    if (!isValidArea) {
      throw new BadRequestException({
        message:
          'Tỉnh/Thành phố hoặc Phường/Xã không hợp lệ theo danh mục hành chính',
        invalidParams: [
          {
            field: 'provinceName',
            message:
              'Tỉnh/Thành phố hoặc Phường/Xã không hợp lệ theo danh mục hành chính',
          },
        ],
      });
    }

    const address = composeFacilityFullAddress(
      streetAddress,
      wardName,
      provinceName,
    );

    // VAL-FACTIER-BE-02 / DEC-01: kiểm tra hạng CSYT tồn tại và đang hoạt động trong facility_tiers.
    const tierCatalog = await this.prisma.facilityTierCatalog.findFirst({
      where: {
        id: dto.facilityTierId,
        isActive: true,
      },
    });
    if (!tierCatalog) {
      throw new ValidationException(
        [
          {
            field: 'facilityTierId',
            message: 'Hạng cơ sở y tế không tồn tại hoặc đã ngừng áp dụng',
            issue: ValidationIssue.INVALID_FORMAT,
          },
        ],
        'Hạng cơ sở y tế không tồn tại hoặc đã ngừng áp dụng',
      );
    }

    // ERR-EMAIL-BE-02 / ERR-PHONE-BE-02: kiểm tra trùng theo thứ tự email → phone
    // và tách biệt rõ từng field để FE gắn lỗi inline đúng ô.
    const existingUser = await this.prisma.user.findFirst({
      where: {
        OR: [
          { email: { equals: email, mode: 'insensitive' } },
          { phone: { in: getVietnamesePhoneVariants(phone) } },
        ],
      },
    });

    if (existingUser) {
      const emailTaken =
        typeof existingUser.email === 'string' &&
        existingUser.email.toLowerCase() === email.toLowerCase();
      const field = emailTaken ? 'email' : 'phone';
      const message = emailTaken
        ? 'Email của người đại diện đã tồn tại trên hệ thống'
        : 'Số điện thoại của người đại diện đã tồn tại trên hệ thống';
      throw new BusinessConflictException(
        emailTaken
          ? DoctorErrorCode.EMAIL_ALREADY_EXISTS
          : DoctorErrorCode.PHONE_ALREADY_EXISTS,
        message,
        message,
        {
          invalidParams: [
            {
              field,
              message,
              issue: ValidationIssue.DUPLICATE,
            },
          ],
        },
      );
    }

    // ERR-FACNAME-BE-02: trùng tên CSYT không phân biệt hoa/thường (VAL-FACNAME-BE-02)
    const existingFacility = await this.prisma.healthcareFacility.findFirst({
      where: { facilityName: { equals: facilityName, mode: 'insensitive' } },
    });

    if (existingFacility) {
      throw new BusinessConflictException(
        DoctorErrorCode.FACILITY_NAME_ALREADY_EXISTS,
        'Tên cơ sở y tế này đã được đăng ký trên hệ thống',
        'Tên cơ sở y tế này đã được đăng ký trên hệ thống',
        {
          invalidParams: [
            {
              field: 'facilityName',
              message: 'Tên cơ sở y tế này đã được đăng ký trên hệ thống',
              issue: ValidationIssue.DUPLICATE,
            },
          ],
        },
      );
    }

    const initialPassword = this.generateRandomInitialPassword();
    const passwordHash = hashSync(initialPassword, 10);
    const randomSuffix = randomUUID().substring(0, 8).toUpperCase();

    let created: any;
    try {
      created = await this.prisma.$transaction((tx) =>
        this.createFacilityRecordsInTx(tx, {
          actorId: actor.id,
          email,
          phone,
          facilityName,
          representativeName,
          address,
          provinceName,
          wardName,
          facilityTierId: tierCatalog.id,
          facilityTier: tierCatalog.pricingTier,
          technicalLevel: tierCatalog.technicalLevel,
          passwordHash,
          randomSuffix,
          ip,
        }),
      );
    } catch (err: any) {
      // Chặn race-condition trùng unique ở mức DB (rule VAL-FACNAME-BE-02, P2002)
      if (err?.code === 'P2002') {
        const target = Array.isArray(err?.meta?.target)
          ? err.meta.target.join(',')
          : String(err?.meta?.target ?? '');
        const conflictField = target.includes('facility_name')
          ? 'facilityName'
          : target.includes('phone')
            ? 'phone'
            : 'email';
        throw new BusinessConflictException(
          target.includes('facility_name')
            ? DoctorErrorCode.FACILITY_NAME_LOWER_UNIQUE_VIOLATION
            : target.includes('phone')
              ? DoctorErrorCode.PHONE_ALREADY_EXISTS
              : DoctorErrorCode.EMAIL_ALREADY_EXISTS,
          'Dữ liệu đã tồn tại trên hệ thống',
          'Dữ liệu đã tồn tại trên hệ thống',
          {
            invalidParams: [
              {
                field: conflictField,
                message: 'Giá trị này đã được đăng ký trên hệ thống',
                issue: ValidationIssue.DUPLICATE,
              },
            ],
          },
        );
      }
      throw err;
    }

    let emailDeliveryStatus: 'SENT' | 'FAILED' = 'SENT';
    if (this.mailerService?.sendMail) {
      try {
        // SEC-EMAIL-BE-01 / DEC-08: timeout 10s, không rollback DB khi mail lỗi
        await Promise.race([
          this.mailerService.sendMail({
            to: email,
            ...buildFacilityProvisioningEmail({
              recipientName: representativeName,
              facilityName,
              email,
              initialPassword,
              loginUrl: resolveAppPublicUrl('/login'),
            }),
          }),
          new Promise<never>((_, reject) =>
            setTimeout(
              () =>
                reject(
                  new Error('Gửi email quá thời gian chờ 10 giây'),
                ),
              10000,
            ),
          ),
        ]);
      } catch (mailErr: any) {
        emailDeliveryStatus = 'FAILED';
        // SEC-EMAIL-BE-01: log đã che PII (email/SĐT), không log mật khẩu
        this.logger.warn(
          `Gửi email khởi tạo CSYT thất bại (${maskEmailForLog(email)}, ${maskPhoneForLog(phone)}): ${
            mailErr?.message || mailErr
          }`,
        );
      }
    } else {
      emailDeliveryStatus = 'FAILED';
    }

    const result = this.formatFacility(created);
    result.emailDeliveryStatus = emailDeliveryStatus;

    if (idempotencyKey) {
      const cacheKey = `${actor.id}:${idempotencyKey}`;
      this.facilityIdempotencyCache.set(cacheKey, {
        createdAt: new Date(),
        response: result,
      });
    }

    return result;
  }

  /** BR-RESEND-01..02 / DEC-02: sinh mật khẩu tạm mới & gửi lại email đăng nhập cho CSYT chưa đổi mật khẩu. */
  async resendFacilityCredentials(
    actor: AuthenticatedUser,
    facilityId: string,
    ip: string,
  ): Promise<{ emailDeliveryStatus: 'SENT' | 'FAILED' }> {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên mới có quyền gửi lại thông tin đăng nhập Cơ sở y tế',
      );
    }

    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { id: facilityId },
      include: { user: true },
    });

    if (!facility || !facility.user) {
      throw new NotFoundException('Không tìm thấy thông tin cơ sở y tế');
    }

    if (
      facility.verificationStatus !== 'PENDING' ||
      !facility.user.mustChangePassword
    ) {
      throw new BusinessConflictException(
        DoctorErrorCode.FACILITY_CREDENTIALS_ALREADY_ACTIVATED,
        'Tài khoản cơ sở y tế đã được kích hoạt hoặc đã đổi mật khẩu, không thể gửi lại mật khẩu khởi tạo',
        'Tài khoản cơ sở y tế đã được kích hoạt hoặc đã đổi mật khẩu, không thể gửi lại mật khẩu khởi tạo',
      );
    }

    const initialPassword = this.generateRandomInitialPassword();
    const passwordHash = hashSync(initialPassword, 10);

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: facility.userId },
        data: {
          passwordHash,
          mustChangePassword: true,
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'FACILITY_CREDENTIALS_RESENT_BY_ADMIN',
          resourceName: 'HealthcareFacility',
          resourceId: facility.id,
          clientIp: ip || '127.0.0.1',
          timestamp: new Date(),
        },
      });
    });

    let emailDeliveryStatus: 'SENT' | 'FAILED' = 'SENT';
    if (this.mailerService?.sendMail) {
      try {
        await Promise.race([
          this.mailerService.sendMail({
            to: facility.user.email,
            ...buildFacilityProvisioningEmail({
              recipientName:
                facility.user.fullName || facility.facilityName,
              facilityName: facility.facilityName,
              email: facility.user.email,
              initialPassword,
              loginUrl: resolveAppPublicUrl('/login'),
            }),
          }),
          new Promise<never>((_, reject) =>
            setTimeout(
              () =>
                reject(
                  new Error('Gửi email quá thời gian chờ 10 giây'),
                ),
              10000,
            ),
          ),
        ]);
      } catch (mailErr: any) {
        emailDeliveryStatus = 'FAILED';
        this.logger.warn(
          `Gửi lại email khởi tạo CSYT thất bại (${maskEmailForLog(facility.user.email)}, ${maskPhoneForLog(facility.user.phone ?? '')}): ${
            mailErr?.message || mailErr
          }`,
        );
      }
    } else {
      emailDeliveryStatus = 'FAILED';
    }

    return { emailDeliveryStatus };
  }

  /**
   * Hủy / xóa vĩnh viễn CSYT tạo nhầm ở trạng thái PENDING_LEGAL hoặc REJECTED
   * khi chưa phát sinh bác sĩ, hợp đồng hay lịch khám; giữ lại audit log hệ thống.
   */
  async deleteFacilityByAdmin(
    actor: AuthenticatedUser,
    facilityId: string,
    dto: DeleteFacilityDto,
    ip: string,
  ): Promise<{ id: string; deleted: boolean }> {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên mới có quyền hủy Cơ sở y tế',
      );
    }

    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { id: facilityId },
      include: {
        user: true,
        _count: {
          select: {
            doctors: true,
            staffingContracts: true,
            medicalContracts: true,
            facilitySettlements: true,
            quotaProposals: true,
            matchingSessions: true,
            assignedQueueItems: true,
            continuityIncidents: true,
          },
        },
      },
    });

    if (!facility || !facility.user) {
      throw new NotFoundException('Không tìm thấy thông tin cơ sở y tế');
    }

    const onboardingStatus = this.resolveFacilityOnboardingStatus(facility);
    if (onboardingStatus !== 'PENDING_LEGAL' && onboardingStatus !== 'REJECTED') {
      throw new BusinessConflictException(
        DoctorErrorCode.FACILITY_DELETE_BLOCKED,
        'Chỉ được hủy cơ sở y tế ở trạng thái Chờ nộp hồ sơ hoặc Hồ sơ bị từ chối',
        'Chỉ được hủy cơ sở y tế ở trạng thái Chờ nộp hồ sơ hoặc Hồ sơ bị từ chối',
      );
    }

    const c = facility._count ?? {};
    const totalLinked =
      (c.doctors ?? 0) +
      (c.staffingContracts ?? 0) +
      (c.medicalContracts ?? 0) +
      (c.facilitySettlements ?? 0) +
      (c.quotaProposals ?? 0) +
      (c.matchingSessions ?? 0) +
      (c.assignedQueueItems ?? 0) +
      (c.continuityIncidents ?? 0);

    if (totalLinked > 0) {
      throw new BusinessConflictException(
        DoctorErrorCode.FACILITY_DELETE_BLOCKED,
        'Không thể hủy cơ sở y tế đã phát sinh bác sĩ, hợp đồng hoặc dữ liệu vận hành',
        'Không thể hủy cơ sở y tế đã phát sinh bác sĩ, hợp đồng hoặc dữ liệu vận hành',
      );
    }

    const reason = dto.reason.trim();
    await this.prisma.$transaction(async (tx) => {
      if ((tx as any).notification?.deleteMany) {
        await (tx as any).notification.deleteMany({
          where: { userId: facility.userId },
        });
      }
      if ((tx as any).authSession?.deleteMany) {
        await (tx as any).authSession.deleteMany({
          where: { userId: facility.userId },
        });
      }
      await tx.healthcareFacility.delete({ where: { id: facility.id } });
      await tx.user.delete({ where: { id: facility.userId } });
      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'FACILITY_CANCELLED_AND_DELETED_BY_ADMIN',
          resourceName: 'HealthcareFacility',
          resourceId: facility.id,
          clientIp: ip || '127.0.0.1',
          details: {
            facilityName: facility.facilityName,
            reason,
          },
          timestamp: new Date(),
        },
      });
    });

    return { id: facility.id, deleted: true };
  }

  async deleteFacilityDoctor(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: DeleteFacilityDoctorDto,
    ip: string,
  ): Promise<{ id: string; deleted: boolean }> {
    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { userId: actor.id },
      select: { id: true },
    });
    if (!facility) {
      throw new NotFoundException(
        'Không tìm thấy thông tin cơ sở y tế liên kết với tài khoản này',
      );
    }

    const doctor = await this.prisma.doctor.findUnique({
      where: { id: doctorId },
      include: {
        credentials: true,
        user: { select: { id: true, avatarUrl: true } },
        _count: {
          select: {
            medicalContracts: true,
            encounters: true,
            slotBookings: true,
            reviews: true,
            treatedCases: true,
            quotaProposals: true,
            profileRevisions: true,
            originalIncidents: true,
            proposedIncidents: true,
            replacementIncidents: true,
            matchingSessions: true,
            assignedQueueItems: true,
          },
        },
      },
    });

    if (!doctor) {
      throw new NotFoundException('Không tìm thấy thông tin bác sĩ');
    }
    if (doctor.facilityId !== facility.id) {
      throw new ForbiddenException(
        'Bạn không có quyền xóa bác sĩ thuộc cơ sở y tế khác',
      );
    }
    if (!['PENDING_SUBMISSION', 'REJECTED'].includes(doctor.onboardingStatus)) {
      throw new BusinessConflictException(
        DoctorErrorCode.DOCTOR_DELETE_BLOCKED,
        'Chỉ được xóa bác sĩ ở trạng thái Chờ nộp hồ sơ hoặc Hồ sơ bị từ chối',
        'Chỉ được xóa bác sĩ ở trạng thái Chờ nộp hồ sơ hoặc Hồ sơ bị từ chối',
      );
    }

    const c = (doctor as any)._count ?? {};
    const totalLinked =
      (c.medicalContracts ?? 0) +
      (c.encounters ?? 0) +
      (c.slotBookings ?? 0) +
      (c.reviews ?? 0) +
      (c.treatedCases ?? 0) +
      (c.quotaProposals ?? 0) +
      (c.profileRevisions ?? 0) +
      (c.originalIncidents ?? 0) +
      (c.proposedIncidents ?? 0) +
      (c.replacementIncidents ?? 0) +
      (c.matchingSessions ?? 0) +
      (c.assignedQueueItems ?? 0);

    if (totalLinked > 0) {
      throw new BusinessConflictException(
        DoctorErrorCode.DOCTOR_DELETE_BLOCKED,
        'Không thể xóa bác sĩ đã phát sinh hợp đồng, lịch khám hoặc dữ liệu vận hành',
        'Không thể xóa bác sĩ đã phát sinh hợp đồng, lịch khám hoặc dữ liệu vận hành',
      );
    }

    const fileKeys = new Set<string>();
    for (const cred of doctor.credentials ?? []) {
      for (const entry of readDoctorCredentialFiles(cred)) {
        if (entry.fileKey) fileKeys.add(entry.fileKey);
      }
    }
    if (
      doctor.user?.avatarUrl &&
      !doctor.user.avatarUrl.startsWith('http://') &&
      !doctor.user.avatarUrl.startsWith('https://')
    ) {
      fileKeys.add(doctor.user.avatarUrl);
    }

    const reason = dto.reason.trim();
    await this.prisma.$transaction(async (tx) => {
      if ((tx as any).notification?.deleteMany) {
        await (tx as any).notification.deleteMany({
          where: { userId: doctor.userId },
        });
      }
      if ((tx as any).authSession?.deleteMany) {
        await (tx as any).authSession.deleteMany({
          where: { userId: doctor.userId },
        });
      }
      if ((tx as any).doctorCredential?.deleteMany) {
        await (tx as any).doctorCredential.deleteMany({
          where: { doctorId: doctor.id },
        });
      }
      if ((tx as any).doctorSpecialty?.deleteMany) {
        await (tx as any).doctorSpecialty.deleteMany({
          where: { doctorId: doctor.id },
        });
      }
      await tx.doctor.delete({ where: { id: doctor.id } });
      await tx.user.delete({ where: { id: doctor.userId } });
      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'DOCTOR_DELETED_BY_FACILITY',
          resourceName: 'Doctor',
          resourceId: doctor.id,
          clientIp: ip || '127.0.0.1',
          details: {
            doctorName: doctor.doctorName,
            reason,
          },
          timestamp: new Date(),
        },
      });
    });

    const storage = this.storage;
    if (fileKeys.size > 0 && typeof storage?.deleteFile === 'function') {
      await Promise.allSettled(
        Array.from(fileKeys).map(async (key) => {
          try {
            await storage.deleteFile(key);
          } catch (err) {
            this.logger.warn(
              `Không thể xóa tệp lưu trữ ${key} sau khi xóa bác sĩ ${doctor.id}: ${(err as Error)?.message ?? err}`,
            );
          }
        }),
      );
    }

    return { id: doctor.id, deleted: true };
  }

  async suspendFacilityDoctor(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: SuspendFacilityDoctorDto,
    ip: string,
  ): Promise<{ id: string; onboardingStatus: 'SUSPENDED' }> {
    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { userId: actor.id },
      select: { id: true },
    });
    if (!facility) {
      throw new NotFoundException(
        'Không tìm thấy thông tin cơ sở y tế liên kết với tài khoản này',
      );
    }

    const doctor = await this.prisma.doctor.findUnique({
      where: { id: doctorId },
      select: {
        id: true,
        userId: true,
        facilityId: true,
        doctorName: true,
        onboardingStatus: true,
        activePanelCount: true,
      },
    });
    if (!doctor) {
      throw new NotFoundException('Không tìm thấy thông tin bác sĩ');
    }
    if (doctor.facilityId !== facility.id) {
      throw new ForbiddenException(
        'Bạn không có quyền ngừng công tác bác sĩ thuộc cơ sở y tế khác',
      );
    }
    if (doctor.onboardingStatus !== 'ACTIVE') {
      throw new BusinessConflictException(
        DoctorErrorCode.DOCTOR_SUSPEND_BLOCKED,
        'Chỉ có thể ngừng công tác bác sĩ đang ở trạng thái hoạt động (ACTIVE)',
        'Chỉ có thể ngừng công tác bác sĩ đang ở trạng thái hoạt động (ACTIVE)',
      );
    }

    const nonTerminalContracts =
      typeof this.prisma.medicalContract?.count === 'function'
        ? await this.prisma.medicalContract.count({
            where: {
              doctorId: doctor.id,
              status: {
                notIn: [
                  'APPROVAL_REJECTED',
                  'APPROVAL_EXPIRED',
                  'EXPIRED',
                  'TERMINATED',
                  'CANCELLED',
                ],
              },
            },
          })
        : 0;

    if (doctor.activePanelCount > 0 || nonTerminalContracts > 0) {
      throw new BusinessConflictException(
        DoctorErrorCode.DOCTOR_SUSPEND_BLOCKED,
        'Bác sĩ vẫn còn hợp đồng đang phụ trách hoặc đang xử lý. Vui lòng điều phối thay thế bác sĩ trước khi ngừng công tác.',
        'Bác sĩ vẫn còn hợp đồng đang phụ trách hoặc đang xử lý. Vui lòng điều phối thay thế bác sĩ trước khi ngừng công tác.',
      );
    }

    const reason = dto.reason.trim();
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.doctor.update({
        where: { id: doctor.id },
        data: {
          onboardingStatus: 'SUSPENDED',
          acceptingNewContracts: false,
          unavailableReason: reason,
          unavailableSince: now,
          updatedAt: now,
        },
      });
      await tx.user.update({
        where: { id: doctor.userId },
        data: {
          status: 'SUSPENDED',
          updatedAt: now,
        },
      });
      if ((tx as any).authSession?.deleteMany) {
        await (tx as any).authSession.deleteMany({
          where: { userId: doctor.userId },
        });
      }
      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'DOCTOR_SUSPENDED_BY_FACILITY',
          resourceName: 'Doctor',
          resourceId: doctor.id,
          clientIp: ip || '127.0.0.1',
          details: {
            doctorName: doctor.doctorName,
            reason,
          },
          timestamp: now,
        },
      });
    });

    return { id: doctor.id, onboardingStatus: 'SUSPENDED' };
  }

  private readonly facilityIdempotencyCache = new Map<
    string,
    { createdAt: Date; response: FacilityResponseDto }
  >();

  /** Ảnh bắt buộc khi nộp onboarding nếu tài khoản chưa có ảnh tự tải lên. */
  private collectAvatarErrors(
    file: Express.Multer.File | undefined,
    currentAvatar: string | null | undefined,
    required: boolean,
  ): Array<{ field: string; issue: string; message: string }> {
    if (file) {
      try {
        validateUploadedImageFile(file);
        return [];
      } catch (error) {
        if (error instanceof ValidationException) {
          return (error.invalidParams ?? []) as Array<{
            field: string;
            issue: string;
            message: string;
          }>;
        }
        throw error;
      }
    }
    if (!required || isUploadedAvatarKey(currentAvatar)) return [];
    return [
      {
        field: 'avatar',
        issue: ValidationIssue.REQUIRED,
        message: 'Vui lòng tải lên ảnh đại diện.',
      },
    ];
  }

  private pickFacilityAvatar(
    files?: Express.Multer.File | UploadedFacilityLegalFiles,
  ): Express.Multer.File | undefined {
    if (!files || 'buffer' in files) return undefined;
    return (files as UploadedFacilityLegalFiles).avatar?.[0];
  }

  /** Ghi DB lỗi thì xóa ảnh vừa tải; thành công thì dọn ảnh cũ. */
  private async commitWithAvatar<T>(
    write: Promise<T>,
    newKey: string | null,
    previousKey: string | null | undefined,
  ): Promise<T> {
    let result: T;
    try {
      result = await write;
    } catch (error) {
      await deleteAvatarQuietly(this.storage, newKey);
      throw error;
    }
    if (newKey) await deleteAvatarQuietly(this.storage, previousKey);
    return result;
  }

  private resolveFacilityLegalFiles(
    filesOrSingle?: Express.Multer.File | UploadedFacilityLegalFiles,
  ): {
    operatingLicenseFiles: Express.Multer.File[];
    businessLicenseFiles: Express.Multer.File[];
  } {
    if (!filesOrSingle) {
      return { operatingLicenseFiles: [], businessLicenseFiles: [] };
    }
    if ('buffer' in filesOrSingle && 'originalname' in filesOrSingle) {
      return {
        operatingLicenseFiles: [filesOrSingle],
        businessLicenseFiles: [],
      };
    }
    const grouped = filesOrSingle as UploadedFacilityLegalFiles;
    return {
      operatingLicenseFiles: [
        ...(grouped.operatingLicenseFiles ?? []),
        ...(grouped.operatingLicenseFile ?? []),
        ...(grouped.file ?? []),
      ],
      businessLicenseFiles: [
        ...(grouped.businessLicenseFiles ?? []),
        ...(grouped.businessLicenseFile ?? []),
      ],
    };
  }

  private toFacilityLegalDocumentDtos(
    entries: FacilityLegalStoredEntry[],
    baseUrl: string,
    type: FacilityLegalDocumentType,
  ): FacilityLegalDocumentDto[] {
    return entries.map((entry) => ({
      id: entry.id,
      fileName: entry.fileName,
      mimeType: entry.mimeType,
      size: entry.size,
      uploadedAt: entry.uploadedAt,
      fileUrl: entry.id.startsWith('legacy-')
        ? `${baseUrl}/legal-document?type=${type}`
        : `${baseUrl}/legal-documents/${entry.id}/file`,
    }));
  }

  private async loadFacilityForLegalDocuments(
    actor: AuthenticatedUser,
    facilityId?: string,
  ) {
    const select = {
      id: true,
      userId: true,
      facilityName: true,
      verificationStatus: true,
      legalRejectionReason: true,
      legalSubmittedAt: true,
      licenseNumber: true,
      taxCode: true,
      bankName: true,
      legalDocumentKey: true,
      businessLicenseKey: true,
      legalDocumentFiles: true,
      businessLicenseFiles: true,
    } as const;

    if (actor.role === 'HEALTHCARE_FACILITY') {
      const facility = await this.prisma.healthcareFacility.findUnique({
        where: { userId: actor.id },
        select,
      });
      if (!facility) {
        throw new NotFoundException(
          'Không tìm thấy thông tin cơ sở y tế liên kết với tài khoản này',
        );
      }
      return facility;
    }

    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Bạn không có quyền truy cập hồ sơ pháp lý cơ sở y tế.',
      );
    }
    if (!facilityId) {
      throw new BadRequestException('Thiếu mã cơ sở y tế cần tra cứu');
    }
    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { id: facilityId },
      select,
    });
    if (!facility) {
      throw new NotFoundException('Không tìm thấy cơ sở y tế');
    }
    return facility;
  }

  private isFacilityWaitingLegalReview(facility: {
    verificationStatus: string;
    legalRejectionReason?: string | null;
    licenseNumber: string;
    taxCode: string;
    bankName: string;
    legalDocumentKey?: string | null;
    businessLicenseKey?: string | null;
  }): boolean {
    return (
      facility.verificationStatus === 'PENDING' &&
      !facility.legalRejectionReason &&
      !facility.licenseNumber.startsWith('PENDING_') &&
      !facility.taxCode.startsWith('PENDING_') &&
      facility.bankName !== 'CHƯA_CẬP_NHẬT' &&
      Boolean(facility.legalDocumentKey) &&
      Boolean(facility.businessLicenseKey)
    );
  }

  private async persistFacilityLegalProfileInTx(
    tx: Prisma.TransactionClient,
    actorId: string,
    facility: any,
    dto: SubmitFacilityLegalProfileDto,
    parsedLicenseDate: Date,
    operatingEntries: FacilityLegalStoredEntry[],
    businessEntries: FacilityLegalStoredEntry[],
    ip: string,
    location: ResolvedFacilityAddress | null,
  ) {
    const facilityName = dto.facilityName.trim();
    const address = dto.address.trim();
    const representativeName = dto.representativeName?.trim();

    const fac = await tx.healthcareFacility.update({
      where: { id: facility.id, verificationStatus: { not: 'ACTIVE' } },
      data: {
        licenseNumber: dto.licenseNumber.trim(),
        taxCode: dto.taxCode.trim(),
        hotline: dto.hotline.trim(),
        bankName: dto.bankName.trim(),
        bankBin: dto.bankBin?.trim() || null,
        bankCode: dto.bankCode?.trim().toUpperCase() || null,
        bankAccountNumber: dto.bankAccountNumber.trim(),
        bankAccountHolder: dto.bankAccountHolder.trim(),
        facilityName,
        address,
        ...location,
        ...(representativeName
          ? { representativeName }
          : {}),
        legalDocumentsUrl: null,
        legalDocumentFiles: operatingEntries as unknown as Prisma.InputJsonValue,
        businessLicenseFiles: businessEntries as unknown as Prisma.InputJsonValue,
        legalDocumentKey:
          operatingEntries[0]?.fileKey ?? facility.legalDocumentKey,
        businessLicenseKey:
          businessEntries[0]?.fileKey ?? facility.businessLicenseKey,
        licenseIssuer: dto.licenseIssuer.trim(),
        licenseDate: parsedLicenseDate,
        legalRejectionReason: null,
        legalRejectedSnapshot: Prisma.DbNull,
        verificationStatus: 'PENDING',
        legalSubmittedAt: new Date(),
        updatedAt: new Date(),
      },
      include: { user: true },
    });

    if (representativeName) {
      await tx.user.update({
        where: { id: facility.userId },
        data: { fullName: representativeName },
      });
    }

    await tx.auditLog.create({
      data: {
        actorUserId: actorId,
        action: 'FACILITY_LEGAL_PROFILE_SUBMITTED',
        resourceName: 'HealthcareFacility',
        resourceId: facility.id,
        clientIp: ip || '127.0.0.1',
        timestamp: new Date(),
      },
    });

    const admins = await tx.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE' },
    });

    for (const admin of admins) {
      await tx.notification.create({
        data: {
          userId: admin.id,
          title: 'Hồ sơ pháp lý cơ sở y tế chờ thẩm định',
          content: `Cơ sở y tế ${fac.facilityName} (GPHĐ: ${dto.licenseNumber}) đã nộp hồ sơ pháp lý và tài khoản ngân hàng. Vui lòng thẩm định.`,
          type: 'FACILITY_LEGAL_PROFILE_SUBMITTED',
          referenceId: fac.id,
        },
      });
    }

    return fac;
  }

  async submitFacilityLegalProfile(
    actor: AuthenticatedUser,
    dto: SubmitFacilityLegalProfileDto,
    ip: string,
    filesOrSingle?: Express.Multer.File | UploadedFacilityLegalFiles,
  ): Promise<FacilityResponseDto> {
    if (actor.role !== 'HEALTHCARE_FACILITY') {
      throw new ForbiddenException(
        'Chỉ Cơ sở y tế mới có quyền cập nhật hồ sơ pháp lý',
      );
    }

    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { userId: actor.id },
      include: { user: true },
    });

    if (!facility) {
      throw new NotFoundException(
        'Không tìm thấy thông tin cơ sở y tế liên kết với tài khoản này',
      );
    }

    if (facility.verificationStatus === 'ACTIVE') {
      throw new BadRequestException(
        'Cơ sở y tế đã hoàn tất thẩm định pháp lý (ACTIVE), không cần nộp lại hồ sơ',
      );
    }

    if (this.isFacilityWaitingLegalReview(facility)) {
      throw new ConflictException(
        'Hồ sơ pháp lý của cơ sở y tế đã được nộp và đang chờ Quản trị viên thẩm định, không thể nộp đè.',
      );
    }

    const parsedLicenseDate = assertFacilityLicenseDate(dto.licenseDate);
    const location = await resolveFacilityAddress(
      this.vietnamAddressService ?? this.defaultVietnamAddressService,
      dto,
      facility,
    );
    assertNoFacilityLegalPlaceholder([
      dto.licenseNumber,
      dto.taxCode,
      dto.bankName,
      dto.bankAccountNumber,
      dto.bankAccountHolder,
    ]);

    const { operatingLicenseFiles, businessLicenseFiles } =
      this.resolveFacilityLegalFiles(filesOrSingle);

    const existingOperating = readFacilityLegalEntries(
      facility,
      'operating',
    );
    const existingBusiness = readFacilityLegalEntries(
      facility,
      'business',
    );

    if (existingOperating.length + operatingLicenseFiles.length > 5) {
      throw new BadRequestException(
        'Chỉ được tải lên tối đa 5 tệp cho Giấy phép hoạt động KBCB.',
      );
    }
    if (existingBusiness.length + businessLicenseFiles.length > 5) {
      throw new BadRequestException(
        'Chỉ được tải lên tối đa 5 tệp cho Giấy phép kinh doanh.',
      );
    }

    if (existingOperating.length === 0 && operatingLicenseFiles.length === 0) {
      throw new BadRequestException(
        'Vui lòng tải lên bản scan Giấy phép hoạt động KBCB (PDF, PNG hoặc JPEG).',
      );
    }

    if (existingBusiness.length === 0 && businessLicenseFiles.length === 0) {
      throw new BadRequestException(
        'Vui lòng tải lên bản scan Giấy phép kinh doanh (PDF, PNG hoặc JPEG).',
      );
    }

    await assertFacilityLegalIdentityAvailable(this.prisma, facility.id, {
      licenseNumber: dto.licenseNumber,
      taxCode: dto.taxCode,
      facilityName: dto.facilityName,
    });

    const avatarFile = this.pickFacilityAvatar(filesOrSingle);
    const avatarErrors = this.collectAvatarErrors(
      avatarFile,
      facility.user?.avatarUrl,
      true,
    );
    if (avatarErrors.length > 0) {
      throw new ValidationException(avatarErrors, avatarErrors[0].message);
    }

    if (
      facility.legalRejectionReason &&
      facility.legalRejectedSnapshot &&
      operatingLicenseFiles.length === 0 &&
      businessLicenseFiles.length === 0 &&
      !avatarFile
    ) {
      const candidateSnapshot = buildFacilityLegalSnapshot({
        facilityName: dto.facilityName,
        representativeName:
          dto.representativeName?.trim() ||
          facility.representativeName ||
          facility.user?.fullName ||
          '',
        licenseNumber: dto.licenseNumber,
        licenseIssuer: dto.licenseIssuer,
        licenseDate: parsedLicenseDate,
        taxCode: dto.taxCode,
        hotline: dto.hotline,
        address: location?.address ?? dto.address,
        provinceName: location?.provinceName ?? facility.provinceName ?? null,
        wardName: location?.wardName ?? facility.wardName ?? null,
        bankName: dto.bankName,
        bankBin: dto.bankBin ?? null,
        bankCode: dto.bankCode ?? null,
        bankAccountNumber: dto.bankAccountNumber,
        bankAccountHolder: dto.bankAccountHolder,
        avatarKey: facility.user?.avatarUrl ?? null,
        operatingEntries: existingOperating,
        businessEntries: existingBusiness,
      });
      if (
        isFacilityLegalSnapshotEqual(
          facility.legalRejectedSnapshot,
          candidateSnapshot,
        )
      ) {
        throw new BadRequestException(
          'Hồ sơ pháp lý chưa có thay đổi nào so với lần bị từ chối trước. Vui lòng cập nhật ít nhất một thông tin, tệp đính kèm hoặc ảnh đại diện trước khi nộp lại.',
        );
      }
    }

    const [newOperatingEntries, newBusinessEntries] = await Promise.all([
      uploadFacilityLegalFiles(this.storage, this.logger, 
        facility.id,
        operatingLicenseFiles,
        'operating',
      ),
      uploadFacilityLegalFiles(this.storage, this.logger, 
        facility.id,
        businessLicenseFiles,
        'business',
      ),
    ]);

    const operatingEntries = [...newOperatingEntries, ...existingOperating];
    const businessEntries = [...newBusinessEntries, ...existingBusiness];

    const avatarKey = avatarFile
      ? await uploadAvatarFile(this.storage, facility.userId, avatarFile)
      : null;

    const updated = await this.commitWithAvatar(
      this.prisma.$transaction(async (tx) => {
        if (avatarKey) {
          await tx.user.update({
            where: { id: facility.userId },
            data: { avatarUrl: avatarKey },
          });
        }
        const persisted = await this.persistFacilityLegalProfileInTx(
          tx,
          actor.id,
          facility,
          dto,
          parsedLicenseDate,
          operatingEntries,
          businessEntries,
          ip,
          location,
        );
        return avatarKey && persisted.user
          ? { ...persisted, user: { ...persisted.user, avatarUrl: avatarKey } }
          : persisted;
      }),
      avatarKey,
      facility.user?.avatarUrl,
    );

    return this.formatFacility(updated);
  }

  /**
   * Cập nhật hồ sơ pháp lý với optimistic lock. Nếu request khác đã xử lý trước
   * (Prisma P2025) thì trả 409 thay vì để filter map thành 404 (B6).
   */
  private async updateFacilityWithLegalLock(
    tx: Prisma.TransactionClient,
    facilityId: string,
    facility: any,
    data: Prisma.HealthcareFacilityUpdateInput,
  ) {
    try {
      return await tx.healthcareFacility.update({
        where: { id: facilityId, updatedAt: facility.updatedAt },
        data,
        include: { user: true },
      });
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2025') {
        throw new ConflictException(
          'Hồ sơ pháp lý vừa được xử lý bởi người khác. Vui lòng tải lại trang để xem trạng thái mới nhất.',
        );
      }
      throw error;
    }
  }

  private async applyFacilityLegalDecisionInTx(
    tx: Prisma.TransactionClient,
    actorId: string,
    facilityId: string,
    facility: any,
    dto: VerifyFacilityLegalDto,
    ip: string,
  ) {
    if (dto.approved) {
      return this.updateFacilityWithLegalLock(tx, facilityId, facility, {
        verificationStatus: 'ACTIVE',
        legalRejectionReason: null,
        legalRejectedSnapshot: Prisma.DbNull,
        updatedAt: new Date(),
      });
    }

    const reason = dto.rejectionReason!.trim();
    const rejectedSnapshot = buildFacilityLegalSnapshot({
      facilityName: facility.facilityName,
      representativeName:
        facility.representativeName ?? facility.user?.fullName ?? '',
      licenseNumber: facility.licenseNumber,
      licenseIssuer: facility.licenseIssuer,
      licenseDate: facility.licenseDate,
      taxCode: facility.taxCode,
      hotline: facility.hotline,
      address: facility.address,
      provinceName: facility.provinceName,
      wardName: facility.wardName,
      bankName: facility.bankName,
      bankBin: facility.bankBin,
      bankCode: facility.bankCode,
      bankAccountNumber: facility.bankAccountNumber,
      bankAccountHolder: facility.bankAccountHolder,
      avatarKey: facility.user?.avatarUrl ?? null,
      operatingEntries: readFacilityLegalEntries(facility, 'operating'),
      businessEntries: readFacilityLegalEntries(facility, 'business'),
    });
    const fac = await this.updateFacilityWithLegalLock(
      tx,
      facilityId,
      facility,
      {
        legalRejectionReason: reason,
        legalRejectedSnapshot:
          rejectedSnapshot as unknown as Prisma.InputJsonValue,
        updatedAt: new Date(),
      },
    );
    await tx.auditLog.create({
      data: {
        actorUserId: actorId,
        action: 'FACILITY_LEGAL_REJECTED',
        resourceName: 'HealthcareFacility',
        resourceId: facilityId,
        clientIp: ip || '127.0.0.1',
        timestamp: new Date(),
        details: { reason },
      },
    });

    await tx.notification.create({
      data: {
        userId: facility.userId,
        title: 'Hồ sơ pháp lý cơ sở y tế cần bổ sung / chỉnh sửa',
        content: `Quản trị viên đã từ chối hồ sơ pháp lý của bạn. Lý do: ${reason}. Vui lòng cập nhật và nộp lại.`,
        type: 'FACILITY_LEGAL_REJECTED',
        referenceId: facility.id,
      },
    });

    if (this.mailerService?.sendMail && facility.user?.email) {
      try {
        await this.mailerService.sendMail({
          to: facility.user.email,
          ...buildFacilityLegalRejectedEmail({
            recipientName: facility.user.fullName,
            facilityName: facility.facilityName,
            reason,
            loginUrl: resolveAppPublicUrl('/login'),
          }),
        });
      } catch {
        // Silently ignore mail errors in dev
      }
    }

    return fac;
  }

  async verifyFacilityLegal(
    actor: AuthenticatedUser,
    facilityId: string,
    dto: VerifyFacilityLegalDto,
    ip: string,
  ): Promise<FacilityResponseDto> {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên mới có quyền thẩm định pháp lý cơ sở y tế',
      );
    }

    if (
      !dto.approved &&
      (!dto.rejectionReason || !dto.rejectionReason.trim())
    ) {
      throw new BadRequestException(
        'Vui lòng cung cấp lý do từ chối hồ sơ pháp lý (rejectionReason)',
      );
    }

    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { id: facilityId },
      include: { user: true },
    });

    if (!facility) {
      throw new NotFoundException('Không tìm thấy thông tin cơ sở y tế');
    }

    if (
      facility.licenseNumber.startsWith('PENDING_') ||
      facility.taxCode.startsWith('PENDING_') ||
      facility.bankName === 'CHƯA_CẬP_NHẬT'
    ) {
      throw new BadRequestException(
        'Cơ sở y tế chưa nộp hồ sơ pháp lý chuyên sâu (GPHĐ, MST, Ngân hàng) để thẩm định',
      );
    }

    if (
      dto.approved &&
      (!facility.legalDocumentKey || !facility.businessLicenseKey)
    ) {
      throw new BadRequestException(
        'Cơ sở y tế chưa nộp đủ 2 tài liệu scan bắt buộc (GPHĐ KBCB và Giấy phép kinh doanh) để phê duyệt ACTIVE',
      );
    }

    if (facility.verificationStatus === 'ACTIVE') {
      throw new BadRequestException(
        'Cơ sở y tế đã ở trạng thái ACTIVE, không cần thẩm định lại',
      );
    }
    if (facility.user?.status !== 'ACTIVE' || facility.legalRejectionReason) {
      throw new ConflictException(
        'CSYT cần có tài khoản đang hoạt động và hồ sơ mới chờ hậu kiểm.',
      );
    }

    // Duyệt: sinh & gửi Hợp đồng B2B qua Documenso TRƯỚC, chỉ khi thành công mới
    // chuyển CSYT sang ACTIVE. Nếu bước gửi hợp đồng lỗi/bị ngắt giữa chừng, CSYT vẫn
    // ở trạng thái chờ duyệt để Admin bấm "Xác nhận duyệt và gửi hợp đồng" lại.
    const autoB2bOutcome = dto.approved
      ? await this.autoSendB2bContractBeforeLegalActivation(actor, facilityId, ip)
      : undefined;

    const updated = await this.prisma.$transaction((tx) =>
      this.applyFacilityLegalDecisionInTx(
        tx,
        actor.id,
        facilityId,
        facility,
        dto,
        ip,
      ),
    );

    const formatted = this.formatFacility(updated!);
    if (!dto.approved) {
      return formatted;
    }

    await this.emitFacilityLegalApprovedSideEffects(
      actor.id,
      updated!,
      ip,
    );
    return {
      ...formatted,
      ...autoB2bOutcome,
    };
  }

  private async emitFacilityLegalApprovedSideEffects(
    actorId: string,
    fac: any,
    ip: string,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorUserId: actorId,
        action: 'FACILITY_LEGAL_VERIFIED',
        resourceName: 'HealthcareFacility',
        resourceId: fac.id,
        clientIp: ip || '127.0.0.1',
        timestamp: new Date(),
      },
    });

    await this.prisma.notification.create({
      data: {
        userId: fac.userId,
        title: 'Hồ sơ pháp lý cơ sở y tế đã được Quản trị viên phê duyệt',
        content: `Chúc mừng! Cơ sở y tế ${fac.facilityName} đã hoàn tất thẩm định pháp lý (ACTIVE). Quý cơ sở hiện đã đủ điều kiện ký hợp đồng cung ứng nhân lực và tiếp nhận bác sĩ gia đình.`,
        type: 'FACILITY_LEGAL_VERIFIED',
        referenceId: fac.id,
      },
    });

    if (this.mailerService?.sendMail && fac.user?.email) {
      try {
        await this.mailerService.sendMail({
          to: fac.user.email,
          ...buildFacilityLegalApprovedEmail({
            recipientName: fac.user.fullName,
            facilityName: fac.facilityName,
            loginUrl: resolveAppPublicUrl('/login'),
          }),
        });
      } catch {
        // Silently ignore mail errors in dev
      }
    }
  }

  private async resolveDefaultB2bRevenueRates(): Promise<{
    facilityRevenueRate: number;
    platformCommissionRate: number;
  }> {
    try {
      const rows = await this.prisma.systemConfiguration?.findMany?.({
        where: {
          configKey: { in: ['FACILITY_REVENUE_RATE', 'PLATFORM_COMMISSION_RATE'] },
        },
      });
      if (Array.isArray(rows) && rows.length > 0) {
        const fac = Number(
          rows.find((r) => r.configKey === 'FACILITY_REVENUE_RATE')?.configValue,
        );
        const plat = Number(
          rows.find((r) => r.configKey === 'PLATFORM_COMMISSION_RATE')
            ?.configValue,
        );
        if (
          Number.isInteger(fac) &&
          Number.isInteger(plat) &&
          fac + plat === 100
        ) {
          return { facilityRevenueRate: fac, platformCommissionRate: plat };
        }
      }
    } catch {
      // Fallback to 85/15 if systemConfig read fails
    }
    return { facilityRevenueRate: 85, platformCommissionRate: 15 };
  }

  private async autoSendB2bContractBeforeLegalActivation(
    actor: AuthenticatedUser,
    facilityId: string,
    ip: string,
  ): Promise<{
    autoB2bContractSent?: boolean;
    autoB2bContractWarning?: string;
  }> {
    if (!this.contractsService) {
      return {};
    }

    const start = todayInVietnam();
    const end = new Date(
      Date.UTC(
        start.getUTCFullYear() + 2,
        start.getUTCMonth(),
        start.getUTCDate(),
      ),
    );
    const startDate = start.toISOString().slice(0, 10);
    const endDate = end.toISOString().slice(0, 10);
    const { facilityRevenueRate, platformCommissionRate } =
      await this.resolveDefaultB2bRevenueRates();

    try {
      await this.contractsService.createStaffingContract(
        actor,
        {
          facilityId,
          startDate,
          endDate,
          facilityRevenueRate,
          platformCommissionRate,
        },
        ip,
        { allowPendingLegalApproval: true },
      );
      return { autoB2bContractSent: true };
    } catch (err) {
      if (err instanceof ConflictException) {
        return { autoB2bContractSent: false };
      }
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Tạm dừng duyệt pháp lý cho CSYT ${facilityId} do tự động gửi hợp đồng B2B thất bại: ${message}`,
      );
      throw new ServiceUnavailableException(
        'Không thể khởi tạo/gửi hợp đồng B2B qua Documenso. Quá trình duyệt pháp lý đã được tạm dừng để bạn thử lại sau.',
      );
    }
  }

  async getMyFacility(actor: AuthenticatedUser): Promise<FacilityResponseDto> {
    if (actor.role !== 'HEALTHCARE_FACILITY') {
      throw new ForbiddenException(
        'Chỉ tài khoản Cơ sở y tế mới có quyền xem thông tin cơ sở của mình',
      );
    }

    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { userId: actor.id },
      include: { user: true },
    });

    if (!facility) {
      throw new NotFoundException(
        'Không tìm thấy thông tin cơ sở y tế liên kết với tài khoản này',
      );
    }

    const today = todayInVietnam();
    const [activeStaffing, historicalStaffing] = await Promise.all([
      this.prisma.b2bStaffingContract?.findFirst({
        where: {
          facilityId: facility.id,
          status: 'ACTIVE',
          startDate: { lte: today },
          endDate: { gte: today },
        },
        select: { id: true },
      }) ?? Promise.resolve(null),
      this.prisma.b2bStaffingContract?.findFirst({
        where: {
          facilityId: facility.id,
          status: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED'] },
        },
        select: { id: true },
      }) ?? Promise.resolve(null),
    ]);

    return this.formatFacility(facility, {
      hasActiveStaffingContract: Boolean(activeStaffing),
      hasHistoricalStaffingContract: Boolean(
        activeStaffing || historicalStaffing,
      ),
    });
  }

  private aggregateFacilityDoctorStats(
    doctors: Array<{
      id: string;
      onboardingStatus: string;
      activePanelCount: number | null;
      maxPanelCapacity: number | null;
    }>,
    activeHeldMap: Map<string, number> | null,
  ) {
    let activeDoctors = 0;
    let pendingDoctors = 0;
    let activePanelCount = 0;
    let maxPanelCapacity = 0;

    for (const doc of doctors) {
      if (doc.onboardingStatus === 'ACTIVE') {
        activeDoctors += 1;
        maxPanelCapacity += Number(doc.maxPanelCapacity ?? 0);
      } else if (
        doc.onboardingStatus === 'PENDING_SUBMISSION' ||
        doc.onboardingStatus === 'PENDING_FACILITY_REVIEW' ||
        doc.onboardingStatus === 'FACILITY_VERIFIED'
      ) {
        pendingDoctors += 1;
      }
      activePanelCount += activeHeldMap
        ? (activeHeldMap.get(doc.id) ?? 0)
        : Number(doc.activePanelCount ?? 0);
    }

    const panelUtilizationPercent =
      maxPanelCapacity > 0
        ? Math.min(100, Math.round((activePanelCount / maxPanelCapacity) * 100))
        : 0;

    return {
      total: doctors.length,
      active: activeDoctors,
      pending: pendingDoctors,
      activePanelCount,
      maxPanelCapacity,
      panelUtilizationPercent,
    };
  }

  private aggregateFacilityEncounterStats(
    encounterGroups: Array<{
      encounterType: string;
      encounterStatus: string;
      _count: { _all: number };
    }>,
    month: number,
    year: number,
  ) {
    const byChannel = {
      HOME_VISIT: 0,
      TELEHEALTH: 0,
      FACILITY_VISIT: 0,
    };
    let encTotal = 0;
    let completed = 0;
    let inProgress = 0;
    let confirmed = 0;
    let requested = 0;
    let cancelled = 0;

    for (const row of encounterGroups) {
      const count = row._count._all;
      encTotal += count;
      if (row.encounterType in byChannel) {
        byChannel[row.encounterType as keyof typeof byChannel] += count;
      }
      if (row.encounterStatus === 'COMPLETED') completed += count;
      else if (
        row.encounterStatus === 'IN_PROGRESS' ||
        row.encounterStatus === 'PENDING_RECORD'
      )
        inProgress += count;
      else if (row.encounterStatus === 'CONFIRMED') confirmed += count;
      else if (row.encounterStatus === 'REQUESTED') requested += count;
      else if (row.encounterStatus === 'CANCELLED') cancelled += count;
    }

    return {
      month,
      year,
      total: encTotal,
      completed,
      inProgress,
      confirmed,
      requested,
      cancelled,
      completionRatePercent:
        encTotal > 0 ? Math.round((completed / encTotal) * 100) : 0,
      byChannel,
    };
  }

  private formatRecentFacilityEncounters(recentEncountersRaw: any[]) {
    return recentEncountersRaw.map((enc: any) => ({
      id: enc.id,
      encounterType: enc.encounterType,
      encounterStatus: enc.encounterStatus,
      scheduledDate:
        enc.scheduledDate instanceof Date
          ? enc.scheduledDate.toISOString().slice(0, 10)
          : String(enc.scheduledDate ?? '').slice(0, 10),
      scheduledTime:
        enc.scheduledTime instanceof Date
          ? enc.scheduledTime.toISOString().slice(11, 16)
          : String(enc.scheduledTime ?? '').slice(0, 5),
      doctorName: enc.doctor?.doctorName ?? 'Bác sĩ phụ trách',
      specialty: enc.doctor?.specialty ?? '',
      patientNames: Array.isArray(enc.participants)
        ? enc.participants
            .map((p: any) => p?.patient?.fullName)
            .filter((name: unknown): name is string => Boolean(name))
        : [],
      contractNumber: enc.contract?.contractNumber ?? null,
    }));
  }

  async getMyFacilityOverview(
    actor: AuthenticatedUser,
  ): Promise<FacilityOverviewResponseDto> {
    if (actor.role !== 'HEALTHCARE_FACILITY') {
      throw new ForbiddenException(
        'Chỉ tài khoản Cơ sở y tế mới có quyền xem tổng quan vận hành của mình',
      );
    }

    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { userId: actor.id },
      select: { id: true },
    });

    if (!facility) {
      throw new NotFoundException(
        'Không tìm thấy thông tin cơ sở y tế liên kết với tài khoản này',
      );
    }

    const vnNow = new Date(Date.now() + 7 * 3_600_000);
    const year = vnNow.getUTCFullYear();
    const month = vnNow.getUTCMonth() + 1;
    const monthDateStart = new Date(Date.UTC(year, month - 1, 1));
    const monthDateEnd = new Date(Date.UTC(year, month, 1));
    const monthWindow = getVietnamMonthWindow(year, month);
    const today = todayInVietnam();

    const [
      doctors,
      activeB2bContract,
      encounterGroups,
      paidInvoices,
      recentEncountersRaw,
      pendingRescheduleCount,
    ] = await Promise.all([
      this.prisma.doctor?.findMany({
        where: { facilityId: facility.id },
        select: {
          id: true,
          onboardingStatus: true,
          activePanelCount: true,
          maxPanelCapacity: true,
        },
      }) ?? Promise.resolve([]),
      this.prisma.b2bStaffingContract?.findFirst({
        where: {
          facilityId: facility.id,
          status: 'ACTIVE',
          startDate: { lte: today },
          endDate: { gte: today },
        },
        orderBy: { endDate: 'desc' },
        select: {
          contractCode: true,
          facilityRevenueRate: true,
          platformCommissionRate: true,
          endDate: true,
        },
      }) ?? Promise.resolve(null),
      this.prisma.encounter?.groupBy({
        by: ['encounterType', 'encounterStatus'],
        where: {
          doctor: { facilityId: facility.id },
          scheduledDate: { gte: monthDateStart, lt: monthDateEnd },
        },
        _count: { _all: true },
      }) ?? Promise.resolve([]),
      this.prisma.invoice?.aggregate({
        where: {
          environment: 'LIVE',
          paymentStatus: 'PAID',
          paidAt: { gte: monthWindow.start, lt: monthWindow.end },
          contract: { facilityId: facility.id, isDemo: false },
        },
        _sum: { totalPayable: true },
        _count: { _all: true },
      }) ??
        Promise.resolve({ _sum: { totalPayable: null }, _count: { _all: 0 } }),
      this.prisma.encounter?.findMany({
        where: { doctor: { facilityId: facility.id } },
        orderBy: [
          { scheduledDate: 'desc' },
          { scheduledTime: 'desc' },
          { createdAt: 'desc' },
        ],
        take: 5,
        include: {
          doctor: { select: { doctorName: true, specialty: true } },
          contract: { select: { contractNumber: true } },
          participants: {
            include: { patient: { select: { fullName: true } } },
          },
        },
      }) ?? Promise.resolve([]),
      this.prisma.encounterRescheduleRequest?.count({
        where: {
          status: 'PENDING',
          facilityDecision: 'PENDING',
          encounter: { doctor: { facilityId: facility.id } },
        },
      }) ?? Promise.resolve(0),
    ]);

    const doctorIds = doctors.map((d) => d.id);
    const activeHeldMap =
      doctorIds.length > 0 &&
      typeof this.prisma.medicalContract?.findMany === 'function'
        ? await countActiveAndHeldMap(this.prisma, doctorIds)
        : null;

    const facilitySharePercent = activeB2bContract
      ? Number(activeB2bContract.facilityRevenueRate)
      : 85;
    const platformSharePercent = activeB2bContract
      ? Number(activeB2bContract.platformCommissionRate)
      : 15;
    const grossVnd = Math.round(Number(paidInvoices._sum?.totalPayable ?? 0));
    const platformFeeVnd = Math.floor((grossVnd * platformSharePercent) / 100);
    const facilityShareVnd = grossVnd - platformFeeVnd;
    const invoiceCount = Number(paidInvoices._count?._all ?? 0);

    return {
      doctors: this.aggregateFacilityDoctorStats(doctors, activeHeldMap),
      encounters: this.aggregateFacilityEncounterStats(
        encounterGroups,
        month,
        year,
      ),
      revenue: {
        month,
        year,
        grossVnd,
        facilityShareVnd,
        platformFeeVnd,
        invoiceCount,
        facilitySharePercent,
        platformSharePercent,
        activeB2bContractCode: activeB2bContract?.contractCode ?? null,
        activeB2bValidTo:
          activeB2bContract?.endDate instanceof Date
            ? activeB2bContract.endDate.toISOString().slice(0, 10)
            : activeB2bContract?.endDate
              ? String(activeB2bContract.endDate).slice(0, 10)
              : null,
      },
      recentEncounters:
        this.formatRecentFacilityEncounters(recentEncountersRaw),
      pendingRescheduleCount: Number(pendingRescheduleCount ?? 0),
    };
  }

  async getFacilityLegalDocument(
    facilityId: string,
    actor?: AuthenticatedUser,
    docType: FacilityLegalDocumentType = 'operating',
  ) {
    const facility =
      facilityId === 'me' && actor
        ? await this.prisma.healthcareFacility.findUnique({
            where: { userId: actor.id },
          })
        : await this.prisma.healthcareFacility.findUnique({
            where: { id: facilityId },
          });

    if (actor) {
      if (actor.role === 'HEALTHCARE_FACILITY') {
        if (!facility || facility.userId !== actor.id) {
          throw new ForbiddenException(
            'Bạn không có quyền truy cập bản scan hồ sơ pháp lý của cơ sở y tế khác.',
          );
        }
      } else if (actor.role !== 'ADMIN') {
        throw new ForbiddenException(
          'Bạn không có quyền truy cập hồ sơ pháp lý cơ sở y tế.',
        );
      }
    }

    const firstEntry = facility
      ? readFacilityLegalEntries(facility, docType)[0]
      : undefined;

    if (!firstEntry) {
      throw new NotFoundException(
        docType === 'business'
          ? 'CSYT chưa có bản scan Giấy phép kinh doanh.'
          : 'CSYT chưa có bản scan Giấy phép hoạt động KBCB.',
      );
    }
    if (!this.storage) {
      throw new ServiceUnavailableException('Kho lưu trữ chưa sẵn sàng.');
    }
    return this.storage.downloadFile(firstEntry.fileKey);
  }

  async listFacilityLegalDocuments(
    actor: AuthenticatedUser,
    facilityId?: string,
  ): Promise<FacilityLegalDocumentsResponse> {
    const facility = await this.loadFacilityForLegalDocuments(actor, facilityId);
    const baseUrl =
      actor.role === 'HEALTHCARE_FACILITY'
        ? '/api/v1/facilities/me'
        : `/api/v1/admin/facilities/${facility.id}`;

    return {
      operating: this.toFacilityLegalDocumentDtos(
        readFacilityLegalEntries(facility, 'operating'),
        baseUrl,
        'operating',
      ),
      business: this.toFacilityLegalDocumentDtos(
        readFacilityLegalEntries(facility, 'business'),
        baseUrl,
        'business',
      ),
    };
  }

  async getFacilityLegalDocumentById(
    actor: AuthenticatedUser,
    documentId: string,
    facilityId?: string,
  ): Promise<{ bytes: Buffer; contentType: string; fileName: string }> {
    const facility = await this.loadFacilityForLegalDocuments(actor, facilityId);
    const entries = [
      ...readFacilityLegalEntries(facility, 'operating'),
      ...readFacilityLegalEntries(facility, 'business'),
    ];
    const entry = entries.find((item) => item.id === documentId);
    if (!entry) {
      throw new NotFoundException(
        'Không tìm thấy tệp scan hồ sơ pháp lý yêu cầu',
      );
    }
    if (!this.storage) {
      throw new ServiceUnavailableException('Kho lưu trữ chưa sẵn sàng.');
    }
    const { bytes, contentType } = await this.storage.downloadFile(
      entry.fileKey,
    );
    return {
      bytes,
      contentType: contentType || entry.mimeType,
      fileName: entry.fileName,
    };
  }

  async deleteFacilityLegalDocument(
    actor: AuthenticatedUser,
    documentId: string,
    ip: string,
  ): Promise<{ id: string; deleted: boolean }> {
    if (actor.role !== 'HEALTHCARE_FACILITY') {
      throw new ForbiddenException(
        'Chỉ Cơ sở y tế mới có quyền xoá tệp hồ sơ pháp lý của mình.',
      );
    }

    const facility = await this.loadFacilityForLegalDocuments(actor);
    if (facility.verificationStatus === 'ACTIVE') {
      throw new BadRequestException(
        'Cơ sở y tế đã hoàn tất thẩm định pháp lý (ACTIVE), không thể xoá tệp.',
      );
    }
    if (this.isFacilityWaitingLegalReview(facility)) {
      throw new ConflictException(
        'Hồ sơ pháp lý đang chờ Quản trị viên thẩm định, không thể xoá tệp.',
      );
    }

    const operatingEntries = readFacilityLegalEntries(
      facility,
      'operating',
    );
    const businessEntries = readFacilityLegalEntries(
      facility,
      'business',
    );
    const operatingTarget = operatingEntries.find(
      (entry) => entry.id === documentId,
    );
    const businessTarget = businessEntries.find(
      (entry) => entry.id === documentId,
    );
    const target = operatingTarget ?? businessTarget;
    if (!target) {
      throw new NotFoundException(
        'Không tìm thấy tệp scan hồ sơ pháp lý yêu cầu',
      );
    }

    const remainingOperating = operatingTarget
      ? operatingEntries.filter((entry) => entry.id !== documentId)
      : operatingEntries;
    const remainingBusiness = businessTarget
      ? businessEntries.filter((entry) => entry.id !== documentId)
      : businessEntries;

    await this.prisma.$transaction(async (tx) => {
      await tx.healthcareFacility.update({
        where: { id: facility.id },
        data: {
          legalDocumentFiles:
            remainingOperating as unknown as Prisma.InputJsonValue,
          businessLicenseFiles:
            remainingBusiness as unknown as Prisma.InputJsonValue,
          legalDocumentKey: remainingOperating[0]?.fileKey ?? null,
          businessLicenseKey: remainingBusiness[0]?.fileKey ?? null,
          updatedAt: new Date(),
        },
      });

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'FACILITY_LEGAL_DOCUMENT_DELETED',
          resourceName: 'HealthcareFacility',
          resourceId: facility.id,
          clientIp: ip || '127.0.0.1',
          details: {
            documentId,
            fileName: target.fileName,
            documentType: operatingTarget ? 'operating' : 'business',
          },
          timestamp: new Date(),
        },
      });
    });

    if (this.storage && !target.id.startsWith('legacy-')) {
      try {
        await this.storage.deleteFile(target.fileKey);
      } catch (err: any) {
        this.logger.warn(
          `Xoá tệp pháp lý ${target.fileKey} thất bại: ${err?.message || err}`,
        );
      }
    }

    return { id: documentId, deleted: true };
  }

  async listFacilitiesForAdmin(
    actor: AuthenticatedUser,
    query?: ListAdminFacilitiesQueryDto,
  ): Promise<AdminFacilityListResponseDto> {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên mới có quyền xem danh sách CSYT',
      );
    }

    // VAL-PAGE-BE-01 / VAL-LIMIT-BE-01: validate strict page/limit (không ép kiểu âm thầm)
    const rawPage = query?.page;
    const rawLimit = query?.limit;
    const page =
      rawPage === undefined || rawPage === null || rawPage === ''
        ? 1
        : Number(rawPage);
    const limit =
      rawLimit === undefined || rawLimit === null || rawLimit === ''
        ? 10
        : Number(rawLimit);

    if (!Number.isInteger(page) || page < 1) {
      throw new ValidationException(
        [
          {
            field: 'page',
            message: 'Trang phải là số nguyên dương (>= 1)',
            issue: ValidationIssue.MIN_VALUE,
          },
        ],
        'Tham số phân trang không hợp lệ',
      );
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new ValidationException(
        [
          {
            field: 'limit',
            message: 'Số bản ghi mỗi trang phải trong khoảng 1..50',
            issue: ValidationIssue.MAX_VALUE,
          },
        ],
        'Tham số phân trang không hợp lệ',
      );
    }

    // VAL-STATUSFILTER-BE-01: onboardingStatus nằm trong whitelist,
    // phân biệt hoa/thường (sai hoa/thường như "active" → 422).
    const onboardingStatusRaw = query?.onboardingStatus;
    let onboardingStatus: AdminFacilityOnboardingStatusFilter | undefined;
    if (
      onboardingStatusRaw !== undefined &&
      onboardingStatusRaw !== null &&
      String(onboardingStatusRaw) !== ''
    ) {
      if (
        !(ADMIN_FACILITY_ONBOARDING_STATUSES as readonly string[]).includes(
          onboardingStatusRaw,
        )
      ) {
        throw new ValidationException(
          [
            {
              field: 'onboardingStatus',
              message:
                'Trạng thái lọc không hợp lệ (chỉ nhận ALL, LEGAL_SUBMITTED, PENDING_LEGAL, ACTIVE, REJECTED, SUSPENDED)',
              issue: ValidationIssue.INVALID_FORMAT,
            },
          ],
          'Tham số lọc trạng thái/sắp xếp không hợp lệ',
        );
      }
      onboardingStatus =
        onboardingStatusRaw as AdminFacilityOnboardingStatusFilter;
    }

    // VAL-SORT-BE-01: sort whitelist, mặc định theo trạng thái lọc
    const sortRaw = query?.sort;
    let sort: AdminFacilitySortOption;
    if (sortRaw !== undefined && sortRaw !== null && String(sortRaw) !== '') {
      if (
        !(ADMIN_FACILITY_SORT_OPTIONS as readonly string[]).includes(sortRaw)
      ) {
        throw new ValidationException(
          [
            {
              field: 'sort',
              message:
                'Tiêu chí sắp xếp không hợp lệ (chỉ nhận WAIT_LONGEST, NEWEST, NAME_ASC)',
              issue: ValidationIssue.INVALID_FORMAT,
            },
          ],
          'Tham số lọc trạng thái/sắp xếp không hợp lệ',
        );
      }
      sort = sortRaw as AdminFacilitySortOption;
    } else {
      sort =
        onboardingStatus === 'LEGAL_SUBMITTED' ? 'WAIT_LONGEST' : 'NEWEST';
    }

    // VAL-SEARCH-BE-01: escape %, _, \ trước khi đưa vào filter contains
    const rawSearch = query?.search;
    const search =
      typeof rawSearch === 'string' && rawSearch.trim().length > 0
        ? rawSearch.trim()
        : undefined;
    const escapedSearch = search
      ? search.replace(/[\\%_]/g, (ch) => `\\${ch}`)
      : undefined;

    const where: Prisma.HealthcareFacilityWhereInput = {};
    if (escapedSearch) {
      where.OR = [
        {
          facilityName: {
            contains: escapedSearch,
            mode: 'insensitive',
          },
        },
        { representativeName: { contains: escapedSearch, mode: 'insensitive' } },
        { hotline: { contains: escapedSearch, mode: 'insensitive' } },
        {
          user: {
            is: {
              OR: [
                { fullName: { contains: escapedSearch, mode: 'insensitive' } },
                { email: { contains: escapedSearch, mode: 'insensitive' } },
                { phone: { contains: escapedSearch, mode: 'insensitive' } },
              ],
            },
          },
        },
      ];
    }
    if (onboardingStatus && onboardingStatus !== 'ALL') {
      Object.assign(
        where,
        this.buildOnboardingStatusWhere(onboardingStatus),
      );
    }

    const skip = (page - 1) * limit;

    // BR-FILTER-01: summaryCounts đếm trên TOÀN BỘ bảng (không theo where của trang)
    const summaryStatuses: AdminFacilityOnboardingStatusFilter[] = [
      'ALL',
      'LEGAL_SUBMITTED',
      'PENDING_LEGAL',
      'ACTIVE',
      'REJECTED',
      'SUSPENDED',
    ];
    const [items, total, ...summaryResults] = await Promise.all([
      this.prisma.healthcareFacility.findMany({
        where,
        skip,
        take: limit,
        orderBy: this.buildFacilityOrderBy(sort),
        include: { user: true },
      }),
      this.prisma.healthcareFacility.count({ where }),
      ...summaryStatuses.map((status) =>
        this.prisma.healthcareFacility.count({
          where: this.buildOnboardingStatusWhere(status),
        }),
      ),
    ]);

    const [allCount, legalSubmittedCount, pendingLegalCount, activeCount, rejectedCount, suspendedCount] =
      summaryResults;

    const summaryCounts = {
      all: allCount,
      legalSubmitted: legalSubmittedCount,
      pendingLegal: pendingLegalCount,
      active: activeCount,
      rejected: rejectedCount,
      suspended: suspendedCount,
    };

    const staffingFlagsMap = await this.getStaffingFlagsMap(
      items.map((f) => f.id),
    );

    return {
      items: items.map((f) =>
        this.formatFacility(
          f,
          staffingFlagsMap.get(f.id) ?? {
            hasActiveStaffingContract: false,
            hasHistoricalStaffingContract: false,
          },
        ),
      ),
      total,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      summaryCounts,
      fetchedAt: new Date().toISOString(),
    };
  }

  /** Sắp xếp whitelist 3 mức kèm tie-breaker id (rule VAL-SORT-BE-01). */
  private buildFacilityOrderBy(sort: AdminFacilitySortOption): Prisma.HealthcareFacilityOrderByWithRelationInput[] {
    switch (sort) {
      case 'WAIT_LONGEST':
        return [
          { legalSubmittedAt: { sort: 'asc', nulls: 'last' } },
          { createdAt: 'asc' },
          { id: 'asc' },
        ] as Prisma.HealthcareFacilityOrderByWithRelationInput[];
      case 'NAME_ASC':
        return [{ facilityName: 'asc' }, { id: 'asc' }];
      case 'NEWEST':
      default:
        return [{ createdAt: 'desc' }, { id: 'desc' }];
    }
  }

  /** where builder cho 5 trạng thái vòng đời + ALL (rule VAL-STATUSFILTER-BE-02). */
  private buildOnboardingStatusWhere(
    status: AdminFacilityOnboardingStatusFilter,
  ): Prisma.HealthcareFacilityWhereInput {
    if (status === 'ALL') {
      return {};
    }
    if (status === 'SUSPENDED') {
      return { user: { is: { status: 'SUSPENDED' } } };
    }
    if (status === 'ACTIVE') {
      return { verificationStatus: 'ACTIVE', user: { is: { status: { not: 'SUSPENDED' } } } };
    }
    if (status === 'REJECTED') {
      return {
        AND: [
          { legalRejectionReason: { not: null } },
          { user: { is: { status: { not: 'SUSPENDED' } } } },
          { verificationStatus: { not: 'ACTIVE' } },
        ],
      };
    }
    if (status === 'LEGAL_SUBMITTED') {
      return {
        AND: [
          {
            verificationStatus: 'PENDING',
            legalRejectionReason: null,
            licenseNumber: { not: { startsWith: 'PENDING_' } },
            taxCode: { not: { startsWith: 'PENDING_' } },
            bankName: { not: 'CHƯA_CẬP_NHẬT' },
          },
          { user: { is: { status: { not: 'SUSPENDED' } } } },
        ],
      };
    }
    // PENDING_LEGAL: chưa nộp hồ sơ pháp lý (loại trừ hồ sơ đã bị từ chối)
    return {
      AND: [
        {
          verificationStatus: 'PENDING',
          legalRejectionReason: null,
          OR: [
            { licenseNumber: { startsWith: 'PENDING_' } },
            { taxCode: { startsWith: 'PENDING_' } },
            { bankName: 'CHƯA_CẬP_NHẬT' },
          ],
        },
        { user: { is: { status: { not: 'SUSPENDED' } } } },
      ],
    };
  }

  /**
   * Phân loại 5 trạng thái vòng lifecycle CSYT (VAL-STATUSFILTER-BE-02, BR-FILTER-02).
   * Thứ tự ưu tiên bất biến:
   * 1. user SUSPENDED → 'SUSPENDED' (tách độc lập khỏi REJECTED)
   * 2. verificationStatus ACTIVE → 'ACTIVE'
   * 3. verificationStatus REJECTED hoặc legalRejectionReason → 'REJECTED'
   * 4. đã nộp hồ sơ pháp lý đầy đủ → 'LEGAL_SUBMITTED'
   * 5. còn lại → 'PENDING_LEGAL'
   */
  private resolveFacilityOnboardingStatus(facility: {
    verificationStatus: string;
    legalRejectionReason?: string | null;
    licenseNumber: string;
    taxCode: string;
    bankName: string;
    user?: { status?: string | null } | null;
  }): 'PENDING_LEGAL' | 'LEGAL_SUBMITTED' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED' {
    if (facility.user?.status === 'SUSPENDED') return 'SUSPENDED';
    if (facility.verificationStatus === 'ACTIVE') return 'ACTIVE';
    if (
      facility.verificationStatus === 'REJECTED' ||
      Boolean(facility.legalRejectionReason)
    ) {
      return 'REJECTED';
    }
    if (
      !facility.licenseNumber.startsWith('PENDING_') &&
      !facility.taxCode.startsWith('PENDING_') &&
      facility.bankName !== 'CHƯA_CẬP_NHẬT'
    ) {
      return 'LEGAL_SUBMITTED';
    }
    return 'PENDING_LEGAL';
  }

  async getFacilityDetailForAdmin(
    actor: AuthenticatedUser,
    facilityId: string,
  ): Promise<FacilityResponseDto> {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên mới có quyền xem chi tiết CSYT',
      );
    }

    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { id: facilityId },
      include: { user: true },
    });

    if (!facility) {
      throw new NotFoundException('Không tìm thấy thông tin cơ sở y tế');
    }

    let suspensionInfo: { reason: string | null; suspendedAt: string | null } | undefined;
    if (facility.user?.status === 'SUSPENDED' && this.prisma.auditLog?.findFirst) {
      const lastSuspendLog = await this.prisma.auditLog.findFirst({
        where: {
          resourceName: 'users',
          resourceId: facility.userId,
          action: 'ADMIN_SUSPEND_USER',
        },
        orderBy: { id: 'desc' },
      });
      const details = lastSuspendLog?.details as Record<string, unknown> | null | undefined;
      suspensionInfo = {
        reason: typeof details?.reason === 'string' ? details.reason : null,
        suspendedAt: lastSuspendLog?.timestamp ? lastSuspendLog.timestamp.toISOString() : null,
      };
    }

    const staffingFlagsMap = await this.getStaffingFlagsMap([facility.id]);
    return this.formatFacility(
      facility,
      staffingFlagsMap.get(facility.id) ?? {
        hasActiveStaffingContract: false,
        hasHistoricalStaffingContract: false,
      },
      suspensionInfo,
    );
  }

  private async getStaffingFlagsMap(facilityIds: string[]): Promise<
    Map<
      string,
      {
        hasActiveStaffingContract: boolean;
        hasHistoricalStaffingContract: boolean;
      }
    >
  > {
    const map = new Map<
      string,
      {
        hasActiveStaffingContract: boolean;
        hasHistoricalStaffingContract: boolean;
      }
    >();
    if (!facilityIds.length || !this.prisma.b2bStaffingContract?.findMany) {
      return map;
    }
    const today = todayInVietnam();
    const contracts = await this.prisma.b2bStaffingContract.findMany({
      where: {
        facilityId: { in: facilityIds },
        status: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED'] },
      },
      select: {
        facilityId: true,
        status: true,
        startDate: true,
        endDate: true,
      },
    });
    for (const row of contracts) {
      const prev = map.get(row.facilityId) ?? {
        hasActiveStaffingContract: false,
        hasHistoricalStaffingContract: false,
      };
      const isActiveToday =
        row.status === 'ACTIVE' &&
        row.startDate <= today &&
        row.endDate >= today;
      map.set(row.facilityId, {
        hasActiveStaffingContract:
          prev.hasActiveStaffingContract || isActiveToday,
        hasHistoricalStaffingContract: true,
      });
    }
    return map;
  }

  private formatFacility(
    facility: any,
    staffingFlags?: {
      hasActiveStaffingContract: boolean;
      hasHistoricalStaffingContract: boolean;
    },
    suspensionInfo?: {
      reason: string | null;
      suspendedAt: string | null;
    },
  ): FacilityResponseDto {
    return {
      id: facility.id,
      userId: facility.userId,
      avatarUrl: resolveAvatarUrl(facility.user?.avatarUrl),
      facilityName: facility.facilityName,
      licenseNumber: facility.licenseNumber,
      taxCode: facility.taxCode,
      address: facility.address,
      provinceName: facility.provinceName ?? null,
      wardName: facility.wardName ?? null,
      hotline: facility.hotline,
      contactEmail: facility.contactEmail ?? null,
      bankName: facility.bankName,
      bankBin: facility.bankBin ?? null,
      bankCode: facility.bankCode ?? null,
      bankAccountNumber: facility.bankAccountNumber,
      bankAccountHolder: facility.bankAccountHolder,
      verificationStatus: facility.verificationStatus,
      facilityTierId: facility.facilityTierId ?? null,
      technicalLevel: facility.technicalLevel ?? null,
      facilityTierCatalog: facility.facilityTierCatalog
        ? {
            id: facility.facilityTierCatalog.id,
            code: facility.facilityTierCatalog.code,
            nameVi: facility.facilityTierCatalog.nameVi,
            hospitalGrade: facility.facilityTierCatalog.hospitalGrade,
            technicalLevel: facility.facilityTierCatalog.technicalLevel,
            pricingTier: facility.facilityTierCatalog.pricingTier,
          }
        : null,
      legalDocumentsUrl: facility.legalDocumentsUrl ?? null,
      hasLegalDocument: Boolean(facility.legalDocumentKey),
      hasOperatingLicense: Boolean(facility.legalDocumentKey),
      hasBusinessLicense: Boolean(facility.businessLicenseKey),
      licenseIssuer: facility.licenseIssuer ?? null,
      licenseDate: facility.licenseDate ?? null,
      legalRejectionReason: facility.legalRejectionReason ?? null,
      legalRejectedSnapshot:
        (facility.legalRejectedSnapshot as FacilityLegalSnapshot | null) ??
        null,
      suspensionReason: suspensionInfo?.reason ?? null,
      suspendedAt: suspensionInfo?.suspendedAt ?? null,
      onboardingStatus: this.resolveFacilityOnboardingStatus(facility),
      legalSubmittedAt: facility.legalSubmittedAt
        ? facility.legalSubmittedAt.toISOString()
        : null,
      ...(staffingFlags
        ? {
            hasActiveStaffingContract: staffingFlags.hasActiveStaffingContract,
            hasHistoricalStaffingContract:
              staffingFlags.hasHistoricalStaffingContract,
          }
        : {}),
      createdAt: facility.createdAt,
      updatedAt: facility.updatedAt,
      ...(facility.user
        ? {
            user: {
              id: facility.user.id,
              email: facility.user.email,
              phone: facility.user.phone,
              fullName: facility.user.fullName,
              role: facility.user.role,
              status: facility.user.status,
            },
          }
        : {}),
    };
  }
}

/** Che PII email cho log (SEC-EMAIL-BE-01): co***@domain.com */
export function maskEmailForLog(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return '***';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  return `${local.slice(0, 2)}***@${domain}`;
}

/** Che PII SĐT cho log (SEC-PHONE-BE-01): 091***5678 */
export function maskPhoneForLog(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 7) return '***';
  return `${digits.slice(0, 3)}***${digits.slice(-4)}`;
}
