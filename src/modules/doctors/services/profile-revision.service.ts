import {
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { Prisma, ProfileRevisionStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { toVietnamCalendarDate } from '../../../core/business/business-helpers';
import {
  DoctorErrorCode,
  ValidationIssue,
} from '../../../core/constants/error-codes.constant';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import { PrismaService } from '../../../core/database/prisma.service';
import {
  BaseApiException,
  ValidationException,
} from '../../../core/exceptions/api.exception';
import { StorageService } from '../../../core/services/storage.service';
import { VietnamAddressService } from '../../../core/services/vietnam-address.service';
import type {
  ListProfileRevisionsQueryDto,
  ReviewProfileRevisionDto,
  SubmitDoctorRevisionDto,
  SubmitFacilityRevisionDto,
} from '../dtos/profile-revision.dto';
import type { SubmitDoctorCredentialsDto } from '../dtos/submit-credentials.dto';
import {
  planDoctorCredentialFiles,
  readDoctorCredentialFiles,
  uploadAndPrepareDoctorCredentials,
  type DoctorCredentialFileEntry,
} from '../utils/doctor-credential-files.util';
import { resolveFacilityAddress } from '../utils/facility-address.util';
import { validateDoctorCredentialItems } from '../utils/doctor-credential-validation.util';
import {
  assertPracticeLicenseNumberAvailable,
  resolveDoctorCatalogSnapshots,
  resolveSubmittedDoctorProfile,
  syncDoctorSpecialtiesInTx,
} from '../utils/doctor-profile-submission.util';
import {
  cleanSingleLine,
  validateDoctorName,
} from '../utils/doctor-provision-validation.util';
import {
  readFacilityLegalEntries,
  uploadFacilityLegalFiles,
  type FacilityLegalStoredEntry,
} from '../utils/facility-legal-files.util';
import {
  assertFacilityLegalIdentityAvailable,
  assertFacilityLicenseDate,
  assertNoFacilityLegalPlaceholder,
} from '../utils/facility-legal-validation.util';
import { deleteStoredFilesQuietly } from '../utils/profile-revision-cancel.util';
import {
  FACILITY_REVISION_TEXT_FIELDS,
  PENDING_REVISION_STATUSES,
  readRevisionUploads,
  type DoctorRevisionChanges,
  type FacilityRevisionChanges,
  type RevisionCredential,
  type RevisionUploadedFile,
} from '../utils/profile-revision.types';
import type {
  UploadedDoctorCredentialFiles,
  UploadedFacilityLegalFiles,
} from './interfaces/doctors.service.interface';
import {
  toRevisionView,
  type ProfileRevisionView,
} from './profile-revision.presenter';
import { assertProfileIsActive, profileRuleError } from './profile-state';

const DOCTOR_INCLUDE = {
  facility: true,
  credentials: true,
  doctorSpecialties: { include: { specialty: { select: { nameVi: true } } } },
} as const;

const REVISION_INCLUDE = {
  doctor: { include: DOCTOR_INCLUDE },
  facility: { include: { user: true } },
} as const;

const dateOnly = (value: Date | null | undefined) =>
  value ? value.toISOString().slice(0, 10) : null;

/** Giá trị hiện hành của bác sĩ, cùng hình dạng với `previousValues`. */
function doctorSnapshot(doctor: any) {
  return {
    doctorName: doctor?.doctorName ?? null,
    specialty: doctor?.specialty ?? null,
    specialtyNames: [...(doctor?.doctorSpecialties ?? [])]
      .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
      .map((row) => row.specialty?.nameVi)
      .filter(Boolean) as string[],
    academicTitle: doctor?.academicTitle ?? null,
    experienceYears: doctor?.experienceYears ?? null,
    credentials: (doctor?.credentials ?? []).map(
      (c: any): RevisionCredential => ({
        credentialType: c.credentialType,
        certificateNumber: c.certificateNumber,
        issueDate: dateOnly(c.issueDate) ?? '',
        issuingAuthority: c.issuingAuthority,
        files: readDoctorCredentialFiles(c),
      }),
    ) as RevisionCredential[],
  };
}

function facilitySnapshot(facility: any): Record<string, unknown> {
  return {
    facilityName: facility?.facilityName ?? null,
    address: facility?.address ?? null,
    provinceName: facility?.provinceName ?? null,
    wardName: facility?.wardName ?? null,
    representativeName:
      facility?.user?.fullName ?? facility?.representativeName ?? null,
    licenseNumber: facility?.licenseNumber ?? null,
    licenseIssuer: facility?.licenseIssuer ?? null,
    licenseDate: dateOnly(facility?.licenseDate),
    taxCode: facility?.taxCode ?? null,
    bankName: facility?.bankName ?? null,
    bankBin: facility?.bankBin ?? null,
    bankCode: facility?.bankCode ?? null,
    bankAccountNumber: facility?.bankAccountNumber ?? null,
    bankAccountHolder: facility?.bankAccountHolder ?? null,
    operatingFiles: readFacilityLegalEntries(facility ?? {}, 'operating'),
    businessFiles: readFacilityLegalEntries(facility ?? {}, 'business'),
  };
}

/** Gửi, duyệt, rút lại bản chỉnh sửa thông tin quan trọng của bác sĩ và CSYT. */
@Injectable()
export class ProfileRevisionService {
  private readonly logger = new Logger(ProfileRevisionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    @Optional()
    private readonly addressService: VietnamAddressService = new VietnamAddressService(),
  ) {}

  // ---------------------------------------------------------------- Gửi

  async submitDoctor(
    actor: AuthenticatedUser,
    dto: SubmitDoctorRevisionDto,
    files?: UploadedDoctorCredentialFiles,
    ip = 'unknown',
  ): Promise<ProfileRevisionView> {
    const doctor = await this.findOwnDoctor(actor);
    assertProfileIsActive(doctor.onboardingStatus, 'doctor');
    await this.assertNoPending({ doctorId: doctor.id });

    const specialtySent = Boolean(dto.specialty || dto.specialtyIds?.length);
    const titleSent = Boolean(
      dto.academicTitle || dto.degreeId || dto.academicTitleId,
    );
    const changes: DoctorRevisionChanges = {};
    const errors: Array<{ field: string; issue: string; message: string }> = [];

    if (dto.doctorName !== undefined) {
      const cleanedName = cleanSingleLine(dto.doctorName);
      const nameError = validateDoctorName(cleanedName);
      if (nameError) {
        errors.push({
          field: 'doctorName',
          issue: cleanedName
            ? ValidationIssue.INVALID_FORMAT
            : ValidationIssue.REQUIRED,
          message: nameError,
        });
      } else if (cleanedName !== cleanSingleLine(doctor.doctorName ?? '')) {
        changes.doctorName = cleanedName;
      }
    }

    if (specialtySent || titleSent) {
      const resolved = await resolveSubmittedDoctorProfile(
        this.prisma,
        actor,
        doctor,
        dto as unknown as SubmitDoctorCredentialsDto,
      );
      errors.push(
        ...resolved.errors.filter(
          (e) =>
            (specialtySent && e.field.startsWith('specialty')) ||
            (titleSent && e.field.startsWith('academicTitle')),
        ),
      );
      const profile = resolved.profile;
      if (specialtySent && this.isSpecialtyChanged(doctor, profile)) {
        changes.specialty = profile.specialty;
        changes.specialtyIds = profile.specialtyIds;
        changes.specialtyNames = await this.specialtyNamesOf(profile.specialtyIds);
      }
      if (
        titleSent &&
        profile.academicTitle &&
        profile.academicTitle !== cleanSingleLine(doctor.academicTitle ?? '')
      ) {
        changes.academicTitle = profile.academicTitle;
        changes.degreeId = profile.degreeId ?? null;
        changes.academicTitleId = profile.academicTitleId ?? null;
        changes.doctorDegree = profile.doctorDegree;
      }
    }

    if (
      dto.experienceYears !== undefined &&
      dto.experienceYears !== doctor.experienceYears
    ) {
      changes.experienceYears = dto.experienceYears;
    }

    const changedItems: NonNullable<SubmitDoctorRevisionDto['credentials']> = [];
    const changedPlans: ReturnType<typeof planDoctorCredentialFiles>['plans'] =
      [];
    if (dto.credentials?.length) {
      const { plans, errors: fileErrors } = planDoctorCredentialFiles(
        dto as unknown as SubmitDoctorCredentialsDto,
        doctor.credentials,
        files,
      );
      errors.push(
        ...validateDoctorCredentialItems(dto.credentials),
        ...fileErrors,
      );
      const current = doctorSnapshot(doctor).credentials;
      dto.credentials.forEach((item, index) => {
        const before = current.find(
          (c) => c.credentialType === item.credentialType,
        );
        const plan = plans[index];
        const unchanged =
          before &&
          plan.newFiles.length === 0 &&
          plan.kept.length === before.files.length &&
          cleanSingleLine(item.certificateNumber) ===
            before.certificateNumber &&
          String(item.issueDate).slice(0, 10) === before.issueDate &&
          cleanSingleLine(item.issuingAuthority) === before.issuingAuthority;
        if (unchanged) return;
        changedItems.push(item);
        changedPlans.push(plan);
      });
    }

    if (errors.length > 0) {
      throw new ValidationException(errors, errors[0].message);
    }
    if (Object.keys(changes).length === 0 && changedItems.length === 0) {
      this.throwNoChanges();
    }
    await assertPracticeLicenseNumberAvailable(
      this.prisma,
      doctor.id,
      changedItems,
    );

    const revisionId = randomUUID();
    const uploads: RevisionUploadedFile[] = [];
    if (changedItems.length > 0) {
      const prepared = await uploadAndPrepareDoctorCredentials(
        this.storage,
        this.logger,
        doctor.id,
        { credentials: changedItems } as SubmitDoctorCredentialsDto,
        changedPlans,
        `doctor-credentials/${doctor.id}/revisions/${revisionId}`,
      );
      changes.credentials = prepared.map((item, index) => {
        const entries = item.files as unknown as DoctorCredentialFileEntry[];
        const keptIds = new Set(changedPlans[index].kept.map((f) => f.id));
        for (const entry of entries.filter((f) => !keptIds.has(f.id))) {
          uploads.push({ slot: item.credentialType, ...entry });
        }
        return {
          credentialType: item.credentialType,
          certificateNumber: item.certificateNumber,
          issueDate: dateOnly(item.issueDate)!,
          issuingAuthority: item.issuingAuthority,
          files: entries,
        };
      });
    }

    return this.persistSubmission({
      actorId: actor.id,
      ip,
      uploads,
      data: {
        id: revisionId,
        subjectType: 'DOCTOR',
        doctorId: doctor.id,
        status: 'PENDING_FACILITY_REVIEW',
        proposedChanges: changes as unknown as Prisma.InputJsonValue,
        previousValues: doctorSnapshot(
          doctor,
        ) as unknown as Prisma.InputJsonValue,
        proposedFiles: uploads as unknown as Prisma.InputJsonValue,
        submittedBy: actor.id,
      },
      notify: (tx) =>
        tx.notification.create({
          data: {
            userId: doctor.facility.userId,
            title: 'Bản chỉnh sửa hồ sơ bác sĩ chờ duyệt',
            content: `Bác sĩ ${doctor.doctorName} đã gửi bản chỉnh sửa thông tin chuyên môn, đang chờ cơ sở y tế duyệt cấp 1.`,
            type: 'DOCTOR_REVISION_SUBMITTED',
            referenceId: revisionId,
          },
        }),
    });
  }

  async submitFacility(
    actor: AuthenticatedUser,
    dto: SubmitFacilityRevisionDto,
    files?: UploadedFacilityLegalFiles,
    ip = 'unknown',
  ): Promise<ProfileRevisionView> {
    const facility = await this.findOwnFacility(actor);
    assertProfileIsActive(facility.verificationStatus, 'facility');
    await this.assertNoPending({ facilityId: facility.id });

    const current = facilitySnapshot(facility);
    const changes: FacilityRevisionChanges = {};
    for (const field of FACILITY_REVISION_TEXT_FIELDS) {
      const value = dto[field]?.trim();
      if (value && value !== (current[field] ?? '')) changes[field] = value;
    }
    // Địa chỉ, Tỉnh/Thành, Phường/Xã được kiểm tra và ghép cùng nhau.
    delete changes.address;
    delete changes.provinceName;
    delete changes.wardName;
    const location = await resolveFacilityAddress(
      this.addressService,
      dto,
      facility,
    );
    for (const field of ['address', 'provinceName', 'wardName'] as const) {
      if (location && location[field] !== (current[field] ?? '')) {
        changes[field] = location[field];
      }
    }
    // Đổi ngân hàng thì BIN/mã cũ không còn đúng, kể cả khi client không gửi.
    if (changes.bankName) {
      changes.bankBin = dto.bankBin?.trim() || null;
      changes.bankCode = dto.bankCode?.trim().toUpperCase() || null;
    }

    const operating = [
      ...(files?.operatingLicenseFiles ?? []),
      ...(files?.operatingLicenseFile ?? []),
    ];
    const business = [
      ...(files?.businessLicenseFiles ?? []),
      ...(files?.businessLicenseFile ?? []),
    ];
    if (operating.length > 5 || business.length > 5) {
      const message = 'Mỗi loại giấy phép chỉ được tải tối đa 5 tệp.';
      throw new ValidationException(
        [
          {
            field:
              operating.length > 5
                ? 'operatingLicenseFiles'
                : 'businessLicenseFiles',
            issue: 'too_many_files',
            message,
          },
        ],
        message,
      );
    }
    if (
      Object.keys(changes).length === 0 &&
      operating.length === 0 &&
      business.length === 0
    ) {
      this.throwNoChanges();
    }
    if (changes.licenseDate) assertFacilityLicenseDate(changes.licenseDate);
    assertNoFacilityLegalPlaceholder(
      [
        changes.licenseNumber,
        changes.taxCode,
        changes.bankName,
        changes.bankAccountNumber,
        changes.bankAccountHolder,
      ].filter(Boolean),
    );
    await assertFacilityLegalIdentityAvailable(this.prisma, facility.id, {
      licenseNumber: changes.licenseNumber ?? undefined,
      taxCode: changes.taxCode ?? undefined,
      facilityName: changes.facilityName ?? undefined,
    });

    const revisionId = randomUUID();
    const folder = `facility-legal/${facility.id}/revisions/${revisionId}`;
    const uploads: RevisionUploadedFile[] = [];
    for (const [slot, list, key] of [
      ['operating', operating, 'operatingFiles'],
      ['business', business, 'businessFiles'],
    ] as const) {
      if (!list.length) continue;
      const entries = await uploadFacilityLegalFiles(
        this.storage,
        this.logger,
        facility.id,
        list,
        slot,
        folder,
      );
      changes[key] = entries;
      uploads.push(...entries.map((entry) => ({ slot, ...entry })));
    }

    return this.persistSubmission({
      actorId: actor.id,
      ip,
      uploads,
      data: {
        id: revisionId,
        subjectType: 'FACILITY',
        facilityId: facility.id,
        status: 'PENDING_ADMIN_REVIEW',
        proposedChanges: changes as unknown as Prisma.InputJsonValue,
        previousValues: current as unknown as Prisma.InputJsonValue,
        proposedFiles: uploads as unknown as Prisma.InputJsonValue,
        submittedBy: actor.id,
      },
      notify: (tx) =>
        this.notifyAdmins(tx, {
          title: 'Bản chỉnh sửa hồ sơ pháp lý chờ duyệt',
          content: `Cơ sở y tế ${facility.facilityName} đã gửi bản chỉnh sửa hồ sơ pháp lý, vui lòng thẩm định.`,
          type: 'FACILITY_REVISION_SUBMITTED',
          referenceId: revisionId,
        }),
    });
  }

  // ---------------------------------------------------- Người gửi xem / rút

  async getCurrent(
    actor: AuthenticatedUser,
  ): Promise<ProfileRevisionView | null> {
    const where =
      actor.role === 'DOCTOR'
        ? { doctorId: (await this.findOwnDoctor(actor)).id }
        : { facilityId: (await this.findOwnFacility(actor)).id };
    const revision = await this.prisma.profileRevisionRequest.findFirst({
      where,
      orderBy: { createdAt: 'desc' },
      include: REVISION_INCLUDE,
    });
    return revision ? this.present(revision) : null;
  }

  async cancel(actor: AuthenticatedUser, id: string, ip = 'unknown') {
    const revision = await this.findRevision(id);
    const isDoctor = actor.role === 'DOCTOR';
    const ownerId = isDoctor
      ? revision.doctor?.userId
      : revision.facility?.userId;
    if (ownerId !== actor.id) this.throwNotFound();

    const expected: ProfileRevisionStatus = isDoctor
      ? 'PENDING_FACILITY_REVIEW'
      : 'PENDING_ADMIN_REVIEW';
    if (revision.status !== expected) {
      this.throwInvalidState(
        'Bản chỉnh sửa đã được xử lý ở cấp đầu tiên, không thể rút lại.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await this.claim(tx, id, expected, {
        status: 'CANCELLED',
        cancelReason: 'Người gửi rút lại bản chỉnh sửa.',
      });
      await this.audit(tx, actor.id, 'PROFILE_REVISION_CANCELLED', id, ip);
    });
    await this.discardUploads(revision);
    return this.present(await this.findRevision(id));
  }

  // ---------------------------------------------------------------- Duyệt

  async listForFacility(
    actor: AuthenticatedUser,
    query: ListProfileRevisionsQueryDto,
  ) {
    const facility = await this.findOwnFacility(actor);
    return this.list(
      {
        subjectType: 'DOCTOR',
        status: query.status ?? 'PENDING_FACILITY_REVIEW',
        doctor: { facilityId: facility.id },
      },
      query,
    );
  }

  listForAdmin(query: ListProfileRevisionsQueryDto) {
    return this.list(
      {
        ...(query.subjectType ? { subjectType: query.subjectType } : {}),
        status: query.status ?? 'PENDING_ADMIN_REVIEW',
      },
      query,
    );
  }

  async getForAdmin(id: string) {
    return this.present(await this.findRevision(id));
  }

  async reviewByFacility(
    actor: AuthenticatedUser,
    id: string,
    dto: ReviewProfileRevisionDto,
    ip = 'unknown',
  ) {
    const revision = await this.findRevision(id);
    const doctor = revision.doctor;
    if (revision.subjectType !== 'DOCTOR' || !doctor) this.throwNotFound();
    if (doctor!.facility.userId !== actor.id) {
      throw new BaseApiException({
        status: HttpStatus.FORBIDDEN,
        errorCode: DoctorErrorCode.PROFILE_REVISION_FORBIDDEN,
        message:
          'Bạn không có quyền duyệt bản chỉnh sửa của bác sĩ thuộc cơ sở y tế khác.',
      });
    }
    this.assertReason(dto);
    this.assertAwaiting(revision.status, 'PENDING_FACILITY_REVIEW');
    if (!dto.approved) {
      return this.reject(actor, revision, 'PENDING_FACILITY_REVIEW', dto, ip);
    }

    await this.prisma.$transaction(async (tx) => {
      await this.claim(tx, id, 'PENDING_FACILITY_REVIEW', {
        status: 'PENDING_ADMIN_REVIEW',
        facilityReviewedBy: actor.id,
        facilityReviewedAt: new Date(),
      });
      await this.audit(
        tx,
        actor.id,
        'PROFILE_REVISION_FACILITY_APPROVED',
        id,
        ip,
      );
      await this.notifyAdmins(tx, {
        title: 'Bản chỉnh sửa hồ sơ bác sĩ chờ duyệt cấp 2',
        content: `Bản chỉnh sửa của bác sĩ ${doctor!.doctorName} đã được cơ sở y tế duyệt cấp 1.`,
        type: 'DOCTOR_REVISION_SUBMITTED',
        referenceId: id,
      });
    });
    return this.present(await this.findRevision(id));
  }

  async reviewByAdmin(
    actor: AuthenticatedUser,
    id: string,
    dto: ReviewProfileRevisionDto,
    ip = 'unknown',
  ) {
    const revision = await this.findRevision(id);
    this.assertReason(dto);
    this.assertAwaiting(revision.status, 'PENDING_ADMIN_REVIEW');
    if (!dto.approved) {
      return this.reject(actor, revision, 'PENDING_ADMIN_REVIEW', dto, ip);
    }
    const replaced =
      revision.subjectType === 'DOCTOR'
        ? await this.applyDoctor(actor, revision, ip)
        : await this.applyFacility(actor, revision, ip);
    // Tệp cũ chỉ được xóa sau khi transaction áp dụng đã commit.
    await deleteStoredFilesQuietly(this.storage, replaced);
    return this.present(await this.findRevision(id));
  }

  // ------------------------------------------------------------- Tệp scan

  async getFile(actor: AuthenticatedUser, id: string, fileId: string) {
    const revision = await this.findRevision(id);
    const allowed =
      actor.role === 'ADMIN' ||
      revision.doctor?.userId === actor.id ||
      revision.doctor?.facility?.userId === actor.id ||
      revision.facility?.userId === actor.id;
    if (!allowed) this.throwNotFound();

    const changes =
      revision.proposedChanges as unknown as DoctorRevisionChanges &
        FacilityRevisionChanges;
    const file = [
      ...(changes.credentials ?? []).flatMap((c) => c.files),
      ...(changes.operatingFiles ?? []),
      ...(changes.businessFiles ?? []),
    ].find((entry) => entry.id === fileId);
    if (!file) {
      throw new NotFoundException('Không tìm thấy tệp trong bản chỉnh sửa');
    }
    const { bytes, contentType } = await this.storage.downloadFile(
      file.fileKey,
    );
    return { bytes, contentType, fileName: file.fileName };
  }

  // -------------------------------------------------------------- Nội bộ

  private async applyDoctor(
    actor: AuthenticatedUser,
    revision: any,
    ip: string,
  ): Promise<string[]> {
    const doctor = revision.doctor;
    const changes = revision.proposedChanges as DoctorRevisionChanges;
    const credentials = changes.credentials ?? [];
    // Kiểm tra trùng lại lúc duyệt cuối: số có thể đã bị chiếm trong lúc chờ.
    await assertPracticeLicenseNumberAvailable(
      this.prisma,
      doctor.id,
      credentials,
    );

    const replacedTypes = credentials.map((c) => c.credentialType);
    const nextKeys = new Set(
      credentials.flatMap((c) => c.files.map((f) => f.fileKey)),
    );
    const obsolete: string[] = doctor.credentials
      .filter((c: any) => replacedTypes.includes(c.credentialType))
      .flatMap((c: any) => readDoctorCredentialFiles(c).map((f) => f.fileKey))
      .filter((key: string) => !nextKeys.has(key));
    const identityChanged =
      changes.doctorName !== undefined ||
      changes.specialty !== undefined ||
      changes.academicTitle !== undefined;

    await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      await this.claim(tx, revision.id, 'PENDING_ADMIN_REVIEW', {
        status: 'APPROVED',
        adminReviewedBy: actor.id,
        adminReviewedAt: now,
      });

      const snapshot =
        changes.academicTitle !== undefined
          ? await resolveDoctorCatalogSnapshots(tx, {
              degreeId: changes.degreeId ?? undefined,
              academicTitleId: changes.academicTitleId ?? undefined,
              academicTitle: changes.academicTitle,
              doctorDegree: changes.doctorDegree,
            })
          : null;
      // Không đụng onboardingStatus: bác sĩ vẫn ACTIVE suốt quá trình.
      await tx.doctor.update({
        where: { id: doctor.id },
        data: {
          ...(changes.doctorName !== undefined
            ? { doctorName: changes.doctorName }
            : {}),
          ...(changes.specialty !== undefined
            ? { specialty: changes.specialty }
            : {}),
          ...(changes.academicTitle !== undefined
            ? {
                academicTitle: changes.academicTitle,
                degreeId: changes.degreeId ?? null,
                academicTitleId: changes.academicTitleId ?? null,
                ...(snapshot?.doctorDegree !== undefined
                  ? { doctorDegree: snapshot.doctorDegree }
                  : {}),
              }
            : {}),
          ...(changes.experienceYears !== undefined
            ? { experienceYears: changes.experienceYears }
            : {}),
          updatedAt: now,
        },
      });
      if (changes.doctorName !== undefined) {
        await tx.user.update({
          where: { id: doctor.userId },
          data: { fullName: changes.doctorName },
        });
      }
      if (changes.specialtyIds?.length) {
        await syncDoctorSpecialtiesInTx(
          tx,
          doctor.id,
          changes.specialtyIds,
          true,
        );
      }

      if (credentials.length > 0) {
        await tx.doctorCredential.deleteMany({
          where: { doctorId: doctor.id, credentialType: { in: replacedTypes } },
        });
        await tx.doctorCredential.createMany({
          data: credentials.map((item) => {
            const credentialId = randomUUID();
            return {
              id: credentialId,
              doctorId: doctor.id,
              credentialType: item.credentialType,
              certificateNumber: item.certificateNumber,
              issueDate:
                toVietnamCalendarDate(item.issueDate) ??
                new Date(item.issueDate),
              issuingAuthority: item.issuingAuthority,
              fileKey: item.files[0].fileKey,
              fileUrl: `/api/v1/doctors/${doctor.id}/credentials/${credentialId}/file`,
              files: item.files as unknown as Prisma.InputJsonValue,
              facilityVerified: true,
              facilityVerifiedBy: revision.facilityReviewedBy,
              facilityVerifiedAt: revision.facilityReviewedAt,
              platformApproved: true,
              platformApprovedBy: actor.id,
              platformApprovedAt: now,
            };
          }),
        });
      }

      await this.audit(
        tx,
        actor.id,
        'PROFILE_REVISION_APPROVED',
        revision.id,
        ip,
      );
      await this.notifySubmitterApproved(tx, revision);
      if (identityChanged) await this.notifyFamilies(tx, doctor);
    });
    return obsolete;
  }

  private async applyFacility(
    actor: AuthenticatedUser,
    revision: any,
    ip: string,
  ): Promise<string[]> {
    const facility = revision.facility;
    const changes = revision.proposedChanges as FacilityRevisionChanges;
    await assertFacilityLegalIdentityAvailable(this.prisma, facility.id, {
      licenseNumber: changes.licenseNumber ?? undefined,
      taxCode: changes.taxCode ?? undefined,
      facilityName: changes.facilityName ?? undefined,
    });

    const data: Record<string, unknown> = { updatedAt: new Date() };
    for (const field of FACILITY_REVISION_TEXT_FIELDS) {
      if (changes[field] === undefined) continue;
      data[field] =
        field === 'licenseDate'
          ? toVietnamCalendarDate(changes[field]!)
          : changes[field];
    }
    const obsolete: string[] = [];
    const replaceFiles = (
      entries: FacilityLegalStoredEntry[] | undefined,
      type: 'operating' | 'business',
    ) => {
      if (!entries?.length) return false;
      obsolete.push(
        ...readFacilityLegalEntries(facility, type).map((f) => f.fileKey),
      );
      return true;
    };
    if (replaceFiles(changes.operatingFiles, 'operating')) {
      data.legalDocumentFiles = changes.operatingFiles;
      data.legalDocumentKey = changes.operatingFiles![0].fileKey;
      data.legalDocumentsUrl = null;
    }
    if (replaceFiles(changes.businessFiles, 'business')) {
      data.businessLicenseFiles = changes.businessFiles;
      data.businessLicenseKey = changes.businessFiles![0].fileKey;
    }

    await this.prisma.$transaction(async (tx) => {
      await this.claim(tx, revision.id, 'PENDING_ADMIN_REVIEW', {
        status: 'APPROVED',
        adminReviewedBy: actor.id,
        adminReviewedAt: new Date(),
      });
      // Chỉ ghi thông tin pháp lý/ngân hàng: không đổi verificationStatus, không
      // gửi lại hợp đồng B2B, không sửa kỳ quyết toán hay PDF đã ký.
      await tx.healthcareFacility.update({
        where: { id: facility.id },
        data: data as Prisma.HealthcareFacilityUpdateInput,
      });
      if (changes.representativeName) {
        await tx.user.update({
          where: { id: facility.userId },
          data: { fullName: changes.representativeName },
        });
      }
      await this.audit(
        tx,
        actor.id,
        'PROFILE_REVISION_APPROVED',
        revision.id,
        ip,
      );
      await this.notifySubmitterApproved(tx, revision);
    });
    return obsolete;
  }

  private async reject(
    actor: AuthenticatedUser,
    revision: any,
    expected: ProfileRevisionStatus,
    dto: ReviewProfileRevisionDto,
    ip: string,
  ) {
    const reason = dto.rejectionReason!.trim();
    const byFacility = expected === 'PENDING_FACILITY_REVIEW';
    await this.prisma.$transaction(async (tx) => {
      await this.claim(tx, revision.id, expected, {
        status: 'REJECTED',
        rejectionReason: reason,
        ...(byFacility
          ? { facilityReviewedBy: actor.id, facilityReviewedAt: new Date() }
          : { adminReviewedBy: actor.id, adminReviewedAt: new Date() }),
      });
      await this.audit(
        tx,
        actor.id,
        'PROFILE_REVISION_REJECTED',
        revision.id,
        ip,
      );
      await tx.notification.create({
        data: {
          userId: revision.submittedBy,
          title: 'Bản chỉnh sửa hồ sơ bị từ chối',
          content: `${byFacility ? 'Cơ sở y tế' : 'Quản trị viên'} đã từ chối bản chỉnh sửa hồ sơ của bạn. Lý do: ${reason}. Hồ sơ hiện hành không thay đổi.`,
          type: 'PROFILE_REVISION_REJECTED',
          referenceId: revision.id,
        },
      });
    });
    await this.discardUploads(revision);
    return this.present(await this.findRevision(revision.id));
  }

  private async persistSubmission(input: {
    actorId: string;
    ip: string;
    uploads: RevisionUploadedFile[];
    data: Prisma.ProfileRevisionRequestUncheckedCreateInput;
    notify: (tx: Prisma.TransactionClient) => Promise<unknown>;
  }): Promise<ProfileRevisionView> {
    const id = input.data.id!;
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.profileRevisionRequest.create({ data: input.data });
        await this.audit(
          tx,
          input.actorId,
          'PROFILE_REVISION_SUBMITTED',
          id,
          input.ip,
        );
        await input.notify(tx);
      });
    } catch (error) {
      await deleteStoredFilesQuietly(
        this.storage,
        input.uploads.map((file) => file.fileKey),
      );
      // Partial unique index chặn hai lần gửi đồng thời.
      if ((error as { code?: string })?.code === 'P2002') this.throwPending();
      throw error;
    }
    return this.present(await this.findRevision(id));
  }

  private present(revision: any): ProfileRevisionView {
    const pending = (PENDING_REVISION_STATUSES as readonly string[]).includes(
      revision.status,
    );
    const current = !pending
      ? revision.previousValues
      : revision.subjectType === 'DOCTOR'
        ? doctorSnapshot(revision.doctor)
        : facilitySnapshot(revision.facility);
    return toRevisionView(revision, current as Record<string, unknown>);
  }

  private async list(
    where: Prisma.ProfileRevisionRequestWhereInput,
    query: ListProfileRevisionsQueryDto,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.profileRevisionRequest.findMany({
        where,
        orderBy: { createdAt: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
        include: REVISION_INCLUDE,
      }),
      this.prisma.profileRevisionRequest.count({ where }),
    ]);
    return {
      items: rows.map((row) => this.present(row)),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 1 },
    };
  }

  private async findRevision(id: string) {
    const revision = await this.prisma.profileRevisionRequest.findUnique({
      where: { id },
      include: REVISION_INCLUDE,
    });
    if (!revision) this.throwNotFound();
    return revision!;
  }

  private async findOwnDoctor(actor: AuthenticatedUser) {
    const doctor = await this.prisma.doctor.findUnique({
      where: { userId: actor.id },
      include: DOCTOR_INCLUDE,
    });
    if (!doctor) throw new NotFoundException('Không tìm thấy thông tin bác sĩ');
    return doctor;
  }

  private async findOwnFacility(actor: AuthenticatedUser) {
    const facility = await this.prisma.healthcareFacility.findUnique({
      where: { userId: actor.id },
      include: { user: true },
    });
    if (!facility) {
      throw new NotFoundException(
        'Không tìm thấy thông tin cơ sở y tế liên kết với tài khoản này',
      );
    }
    return facility;
  }

  private async specialtyNamesOf(ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const rows =
      (await this.prisma.medicalSpecialty?.findMany({
        where: { id: { in: ids } },
        select: { id: true, nameVi: true },
      })) ?? [];
    const names = new Map(rows.map((row) => [row.id, row.nameVi]));
    return ids.map((id) => names.get(id)).filter(Boolean) as string[];
  }

  private isSpecialtyChanged(
    doctor: any,
    profile: { specialty: string; specialtyIds: string[] },
  ): boolean {
    const currentIds: string[] = [...(doctor.doctorSpecialties ?? [])]
      .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
      .map((row) => row.specialtyId);
    if (currentIds.length && profile.specialtyIds.length) {
      return (
        currentIds[0] !== profile.specialtyIds[0] ||
        [...currentIds].sort().join() !== [...profile.specialtyIds].sort().join()
      );
    }
    return (
      Boolean(profile.specialty) &&
      profile.specialty !== cleanSingleLine(doctor.specialty ?? '')
    );
  }

  private async assertNoPending(
    subject: { doctorId: string } | { facilityId: string },
  ) {
    const pending = await this.prisma.profileRevisionRequest.findFirst({
      where: { ...subject, status: { in: [...PENDING_REVISION_STATUSES] } },
      select: { id: true },
    });
    if (pending) this.throwPending();
  }

  /** Chuyển trạng thái có điều kiện để hai người duyệt không xử lý trùng. */
  private async claim(
    tx: Prisma.TransactionClient,
    id: string,
    expected: ProfileRevisionStatus,
    data: Prisma.ProfileRevisionRequestUncheckedUpdateManyInput,
  ) {
    const result = await tx.profileRevisionRequest.updateMany({
      where: { id, status: expected },
      data: { ...data, updatedAt: new Date() },
    });
    if (result.count !== 1) {
      this.throwInvalidState(
        'Bản chỉnh sửa vừa được xử lý. Vui lòng tải lại trang.',
      );
    }
  }

  private discardUploads(revision: { proposedFiles: unknown }) {
    return deleteStoredFilesQuietly(
      this.storage,
      readRevisionUploads(revision.proposedFiles).map((file) => file.fileKey),
    );
  }

  private audit(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    action: string,
    resourceId: string,
    ip: string,
  ) {
    return tx.auditLog.create({
      data: {
        actorUserId,
        action,
        resourceName: 'ProfileRevisionRequest',
        resourceId,
        clientIp: ip.slice(0, 45),
      },
    });
  }

  private async notifyAdmins(
    tx: Prisma.TransactionClient,
    message: {
      title: string;
      content: string;
      type: string;
      referenceId: string;
    },
  ) {
    const admins = await tx.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE' },
      select: { id: true },
    });
    if (!admins.length) return;
    await tx.notification.createMany({
      data: admins.map((admin) => ({ userId: admin.id, ...message })),
    });
  }

  private notifySubmitterApproved(
    tx: Prisma.TransactionClient,
    revision: any,
  ) {
    return tx.notification.create({
      data: {
        userId: revision.submittedBy,
        title: 'Bản chỉnh sửa hồ sơ đã được duyệt',
        content:
          'Thông tin mới đã được cập nhật vào hồ sơ. Hợp đồng đã ký và kỳ quyết toán đã tạo giữ nguyên.',
        type: 'PROFILE_REVISION_APPROVED',
        referenceId: revision.id,
      },
    });
  }

  /** Mỗi hợp đồng đang hiệu lực một thông báo cho chủ hộ. */
  private async notifyFamilies(
    tx: Prisma.TransactionClient,
    doctor: { id: string; doctorName: string },
  ) {
    const contracts = await tx.medicalContract.findMany({
      where: { doctorId: doctor.id, status: 'ACTIVE' },
      select: {
        id: true,
        familyUnit: { select: { representativeUserId: true } },
      },
    });
    if (!contracts.length) return;
    await tx.notification.createMany({
      data: contracts.map((contract) => ({
        userId: contract.familyUnit.representativeUserId,
        title: 'Thông tin bác sĩ phụ trách đã được cập nhật',
        content: `Chuyên khoa hoặc học hàm/học vị của bác sĩ ${doctor.doctorName} vừa được cập nhật sau khi thẩm định. Hợp đồng của bạn không thay đổi.`,
        type: 'CARE_DOCTOR_PROFILE_UPDATED',
        referenceId: contract.id,
      })),
    });
  }

  private assertReason(dto: ReviewProfileRevisionDto) {
    if (dto.approved || dto.rejectionReason?.trim()) return;
    const message = 'Vui lòng nhập lý do từ chối.';
    throw new ValidationException(
      [{ field: 'rejectionReason', issue: ValidationIssue.REQUIRED, message }],
      message,
    );
  }

  private assertAwaiting(status: string, expected: ProfileRevisionStatus) {
    if (status !== expected) {
      this.throwInvalidState(
        'Bản chỉnh sửa không còn ở bước chờ bạn duyệt. Vui lòng tải lại trang.',
      );
    }
  }

  private throwNotFound(): never {
    throw new BaseApiException({
      status: HttpStatus.NOT_FOUND,
      errorCode: DoctorErrorCode.PROFILE_REVISION_NOT_FOUND,
      message: 'Không tìm thấy bản chỉnh sửa hồ sơ.',
    });
  }

  private throwNoChanges(): never {
    throw profileRuleError(
      DoctorErrorCode.PROFILE_REVISION_NO_CHANGES,
      'HAS_CHANGES',
      'Không có thay đổi nào so với hồ sơ hiện tại để gửi duyệt.',
    );
  }

  private throwPending(): never {
    throw profileRuleError(
      DoctorErrorCode.PROFILE_REVISION_ALREADY_PENDING,
      'NO_PENDING_REVISION',
      'Bạn đang có một bản chỉnh sửa chờ duyệt. Vui lòng rút lại bản đó (nếu còn được phép) hoặc chờ xử lý xong.',
      HttpStatus.CONFLICT,
    );
  }

  private throwInvalidState(message: string): never {
    throw profileRuleError(
      DoctorErrorCode.PROFILE_REVISION_INVALID_STATE,
      'REVISION_AWAITING_ACTION',
      message,
      HttpStatus.CONFLICT,
    );
  }
}
