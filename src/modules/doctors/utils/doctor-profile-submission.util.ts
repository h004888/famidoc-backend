import {
  DOCTOR_DEGREE_LABELS,
  parseDoctorDegree,
} from '../../pricing-policy/pricing-tiers';
import {
  PrismaService,
} from '../../../core/database/prisma.service';
import type {
  AuthenticatedUser,
} from '../../../core/auth/authenticated-request';
import {
  DoctorCredentialType,
  DoctorDegree,
} from '@prisma/client';
import type {
  SubmitDoctorCredentialsDto,
} from '../dtos/submit-credentials.dto';
import {
  BusinessConflictException,
} from '../../../core/exceptions/api.exception';
import {
  DoctorErrorCode,
} from '../../../core/constants/error-codes.constant';
import {
  DoctorClinicalTier,
} from '@prisma/client';
import {
  buildSpecialtyNotInCatalogMessage,
  cleanSingleLine,
  DOCTOR_EXPERIENCE_MAX,
  DOCTOR_TITLE_HINT,
  matchSpecialtyInCatalog,
  parseDoctorTitle,
  validateDoctorName,
  validateSpecialtyText,
  type ParsedDoctorTitle,
  type SpecialtyCatalogRow,
} from './doctor-provision-validation.util';
import {
  DOCTOR_CREDENTIAL_LABELS,
  type CredentialInvalidParam,
} from './doctor-credential-validation.util';

export interface DoctorProvisionCatalogs {
  specialties: SpecialtyCatalogRow[];
  degrees: Array<{ id: string; code: string }>;
  academicTitles: Array<{ id: string; code: string }>;
}

export async function resolveDoctorCatalogSnapshots(
  tx: any,
  input: {
    clinicalTierId?: string;
    degreeId?: string;
    academicTitleId?: string;
    specialtyIds?: string[];
    specialty?: string;
    academicTitle?: string;
    doctorDegree?: DoctorDegree;
    experienceYears?: number;
  },
): Promise<{
  clinicalTierId?: string;
  clinicalTier?: DoctorClinicalTier;
  degreeId?: string;
  doctorDegree?: DoctorDegree | null;
  academicTitleId?: string;
  academicTitle?: string | null;
  specialty?: string;
  resolvedSpecialtyIds: string[];
}> {
  let clinicalTierId = input.clinicalTierId;
  let clinicalTier: DoctorClinicalTier | undefined;

  if (
    clinicalTierId &&
    typeof tx.doctorClinicalTierCatalog?.findUnique === 'function'
  ) {
    const tierRow = await tx.doctorClinicalTierCatalog.findUnique({
      where: { id: clinicalTierId },
    });
    if (tierRow) {
      clinicalTier = tierRow.clinicalTier ?? (tierRow.code as DoctorClinicalTier);
    }
  }

  let degreeId = input.degreeId;
  let degreeRow: any = null;
  if (degreeId && typeof tx.doctorDegreeCatalog?.findUnique === 'function') {
    degreeRow = await tx.doctorDegreeCatalog.findUnique({
      where: { id: degreeId },
    });
  }

  let academicTitleId = input.academicTitleId;
  let titleRow: any = null;
  if (
    academicTitleId &&
    typeof tx.doctorAcademicTitleCatalog?.findUnique === 'function'
  ) {
    titleRow = await tx.doctorAcademicTitleCatalog.findUnique({
      where: { id: academicTitleId },
    });
  }

  let doctorDegree: DoctorDegree | null | undefined = input.doctorDegree;
  // Học hàm (PGS/GS) là bậc cao nhất để tính giá → ưu tiên trước học vị
  if (!doctorDegree && titleRow?.code && titleRow.code in DoctorDegree) {
    doctorDegree = titleRow.code as DoctorDegree;
  } else if (
    !doctorDegree &&
    degreeRow?.code &&
    degreeRow.code in DoctorDegree
  ) {
    doctorDegree = degreeRow.code as DoctorDegree;
  } else if (!doctorDegree && input.academicTitle) {
    doctorDegree = parseDoctorDegree(input.academicTitle);
  }

  let academicTitle: string | null | undefined = input.academicTitle?.trim();
  if (!academicTitle && (titleRow || degreeRow)) {
    const parts = [
      titleRow?.shortName ?? titleRow?.nameVi,
      degreeRow?.shortName ?? degreeRow?.nameVi,
    ].filter(Boolean);
    academicTitle = parts.length > 0 ? parts.join(' ') : null;
  } else if (!academicTitle && doctorDegree) {
    academicTitle = DOCTOR_DEGREE_LABELS[doctorDegree];
  }

  const resolvedSpecialtyIds: string[] = [];
  let specialty = input.specialty?.trim();
  if (
    Array.isArray(input.specialtyIds) &&
    input.specialtyIds.length > 0 &&
    typeof tx.medicalSpecialty?.findMany === 'function'
  ) {
    const uniqueIds = Array.from(new Set(input.specialtyIds));
    const rows = await tx.medicalSpecialty.findMany({
      where: { id: { in: uniqueIds } },
    });
    const byId = new Map<string, any>(rows.map((r: any) => [r.id, r]));
    const orderedRows = uniqueIds
      .map((id) => byId.get(id))
      .filter(Boolean);
    for (const r of orderedRows) {
      resolvedSpecialtyIds.push(r.id);
    }
    if (!specialty && orderedRows.length > 0) {
      specialty = orderedRows.map((r: any) => r.nameVi).join(' & ');
    }
  }

  return {
    ...(clinicalTierId ? { clinicalTierId } : {}),
    ...(clinicalTier ? { clinicalTier } : {}),
    ...(degreeId ? { degreeId } : {}),
    ...(doctorDegree !== undefined ? { doctorDegree } : {}),
    ...(academicTitleId ? { academicTitleId } : {}),
    ...(academicTitle !== undefined ? { academicTitle } : {}),
    ...(specialty ? { specialty } : {}),
    resolvedSpecialtyIds,
  };
}

export async function syncDoctorSpecialtiesInTx(
  tx: any,
  doctorId: string,
  specialtyIds: string[],
  replaceExisting = false,
) {
  if (
    specialtyIds.length === 0 ||
    typeof tx.doctorSpecialty?.createMany !== 'function'
  ) {
    return;
  }
  if (
    replaceExisting &&
    typeof tx.doctorSpecialty?.deleteMany === 'function'
  ) {
    await tx.doctorSpecialty.deleteMany({ where: { doctorId } });
  }
  await tx.doctorSpecialty.createMany({
    data: specialtyIds.map((specialtyId, index) => ({
      doctorId,
      specialtyId,
      isPrimary: index === 0,
    })),
    skipDuplicates: true,
  });
}

/** Đọc danh mục chuyên khoa / học vị / học hàm đang hoạt động trong CSDL. */
export async function loadDoctorProvisionCatalogs(
  prisma: PrismaService,): Promise<DoctorProvisionCatalogs> {
  const safeFindMany = async <T>(
    delegate: any,
    args: Record<string, unknown>,
  ): Promise<T[]> => {
    if (typeof delegate?.findMany !== 'function') return [];
    try {
      const rows = await delegate.findMany(args);
      return Array.isArray(rows) ? (rows as T[]) : [];
    } catch {
      return [];
    }
  };
  const orderBy = [{ sortOrder: 'asc' }, { nameVi: 'asc' }];
  const [specialties, degrees, academicTitles] = await Promise.all([
    safeFindMany<SpecialtyCatalogRow>(prisma.medicalSpecialty, {
      where: { isActive: true },
      orderBy,
      select: { id: true, code: true, nameVi: true, shortName: true },
    }),
    safeFindMany<{ id: string; code: string }>(prisma.doctorDegreeCatalog, {
      where: { isActive: true },
      orderBy,
      select: { id: true, code: true },
    }),
    safeFindMany<{ id: string; code: string }>(
      prisma.doctorAcademicTitleCatalog,
      {
        where: { isActive: true },
        orderBy,
        select: { id: true, code: true },
      },
    ),
  ]);
  return {
    specialties: specialties.filter(
      (r) => r && typeof r.nameVi === 'string' && typeof r.code === 'string',
    ),
    degrees: degrees.filter((r) => r && typeof r.code === 'string'),
    academicTitles: academicTitles.filter(
      (r) => r && typeof r.code === 'string',
    ),
  };
}

/**
 * Chuẩn hoá phần hồ sơ cá nhân khi bác sĩ nộp / nộp lại hồ sơ chuyên môn.
 * - Trường không gửi lên → dùng giá trị hiện có (do CSYT khởi tạo), nhưng giá trị
 *   cuối cùng vẫn phải hợp lệ theo danh mục CSDL (chặn dữ liệu cũ sai chuẩn).
 * - Học hàm/học vị luôn được chuẩn hoá về nhãn chuẩn; mã học vị/học hàm và bậc
 *   tính giá (doctorDegree) do máy chủ tự suy ra, bác sĩ không tự đặt được.
 */
export async function resolveSubmittedDoctorProfile(
  prisma: PrismaService,
  actor: AuthenticatedUser,
  doctor: any,
  dto: SubmitDoctorCredentialsDto,
): Promise<{
  errors: CredentialInvalidParam[];
  profile: {
    doctorName?: string;
    specialty: string;
    specialtyIds: string[];
    academicTitle?: string;
    degreeId?: string;
    academicTitleId?: string;
    doctorDegree?: DoctorDegree;
    clinicalTierId?: string;
    experienceYears: number;
    bio?: string | null;
  };
}> {
  const catalogs = await loadDoctorProvisionCatalogs(prisma);
  const errors: CredentialInvalidParam[] = [];
  const isAdmin = actor.role === 'ADMIN';

  // ---- Họ và tên bác sĩ (tùy chọn khi gửi, hợp lệ nếu có) ----
  let doctorName: string | undefined;
  if (dto.doctorName !== undefined) {
    const cleanedName = cleanSingleLine(dto.doctorName);
    const nameError = validateDoctorName(cleanedName);
    if (nameError) {
      errors.push({
        field: 'doctorName',
        issue: cleanedName ? 'invalid_format' : 'required',
        message: nameError,
      });
    } else {
      doctorName = cleanedName;
    }
  }

  // ---- Chuyên khoa (bắt buộc, theo danh mục) ----
  let specialty = '';
  let specialtyIds: string[] = [];
  const requestedIds = Array.from(new Set(dto.specialtyIds ?? []));
  if (requestedIds.length > 0) {
    if (catalogs.specialties.length > 0) {
      const byId = new Map(catalogs.specialties.map((row) => [row.id, row]));
      const rows = requestedIds.map((id) => byId.get(id));
      if (rows.some((row) => !row)) {
        errors.push({
          field: 'specialtyIds',
          issue: 'not_in_catalog',
          message:
            'Chuyên khoa đã chọn không tồn tại hoặc đã ngừng sử dụng. Vui lòng tải lại trang và chọn lại.',
        });
      } else {
        specialtyIds = requestedIds;
        specialty = rows[0]!.nameVi;
      }
    } else {
      specialtyIds = requestedIds;
      specialty = dto.specialty || cleanSingleLine(doctor.specialty ?? '');
    }
  } else {
    const fromRequest = Boolean(dto.specialty);
    const input = dto.specialty || cleanSingleLine(doctor.specialty ?? '');
    if (!input) {
      errors.push({
        field: 'specialtyIds',
        issue: 'required',
        message: 'Vui lòng chọn chuyên khoa hành nghề',
      });
    } else if (catalogs.specialties.length > 0) {
      const matched = matchSpecialtyInCatalog(input, catalogs.specialties);
      if (matched) {
        specialty = matched.nameVi;
        specialtyIds = [matched.id];
      } else {
        errors.push({
          field: 'specialtyIds',
          issue: 'not_in_catalog',
          message: fromRequest
            ? buildSpecialtyNotInCatalogMessage(input, catalogs.specialties)
            : `Chuyên khoa hiện tại "${input}" không có trong danh mục chuẩn. Vui lòng chọn lại chuyên khoa hành nghề.`,
        });
      }
    } else {
      const textError = validateSpecialtyText(input);
      if (textError) {
        errors.push({ field: 'specialtyIds', issue: 'invalid_format', message: textError });
      } else {
        specialty = input;
      }
    }
  }

  // ---- Học hàm / học vị (bắt buộc, chuẩn hoá) ----
  let parsed: ParsedDoctorTitle | null = null;
  let titleHandled = false;
  if (dto.academicTitle) {
    titleHandled = true;
    parsed = parseDoctorTitle(dto.academicTitle);
    if (!parsed) {
      errors.push({ field: 'academicTitle', issue: 'invalid_format', message: DOCTOR_TITLE_HINT });
    }
  } else if (
    (dto.degreeId && catalogs.degrees.length > 0) ||
    (dto.academicTitleId && catalogs.academicTitles.length > 0)
  ) {
    titleHandled = true;
    const degreeRow = dto.degreeId
      ? catalogs.degrees.find((row) => row.id === dto.degreeId)
      : undefined;
    const titleRow = dto.academicTitleId
      ? catalogs.academicTitles.find((row) => row.id === dto.academicTitleId)
      : undefined;
    if ((dto.degreeId && !degreeRow) || (dto.academicTitleId && !titleRow)) {
      errors.push({
        field: 'academicTitle',
        issue: 'not_in_catalog',
        message:
          'Học hàm / học vị đã chọn không tồn tại hoặc đã ngừng sử dụng. Vui lòng tải lại trang và chọn lại.',
      });
    } else {
      parsed = parseDoctorTitle(
        [titleRow?.code, degreeRow?.code].filter(Boolean).join(' '),
      );
    }
  }
  if (!titleHandled) {
    const existing =
      cleanSingleLine(doctor.academicTitle ?? '') ||
      (typeof doctor.doctorDegree === 'string' ? doctor.doctorDegree : '');
    if (!existing) {
      errors.push({
        field: 'academicTitle',
        issue: 'required',
        message: 'Vui lòng chọn học hàm / học vị',
      });
    } else {
      parsed = parseDoctorTitle(existing);
      if (!parsed) {
        errors.push({
          field: 'academicTitle',
          issue: 'invalid_format',
          message: `Học hàm / học vị hiện tại "${existing}" không đúng chuẩn. Vui lòng chọn lại trong danh sách.`,
        });
      }
    }
  }

  let degreeId: string | undefined;
  let academicTitleId: string | undefined;
  if (parsed) {
    if (parsed.degreeCode) {
      degreeId = catalogs.degrees.find((row) => row.code === parsed.degreeCode)?.id;
      if (!degreeId && catalogs.degrees.length === 0) degreeId = dto.degreeId;
    }
    if (parsed.academicCode) {
      academicTitleId = catalogs.academicTitles.find(
        (row) => row.code === parsed.academicCode,
      )?.id;
      if (!academicTitleId && catalogs.academicTitles.length === 0) {
        academicTitleId = dto.academicTitleId;
      }
    }
    const degreeMissing =
      parsed.degreeCode && !degreeId && catalogs.degrees.length > 0;
    const academicMissing =
      parsed.academicCode && !academicTitleId && catalogs.academicTitles.length > 0;
    if (degreeMissing || academicMissing) {
      errors.push({
        field: 'academicTitle',
        issue: 'not_in_catalog',
        message: `Học hàm / học vị "${parsed.label}" hiện chưa có trong danh mục đang hoạt động. Vui lòng chọn giá trị khác hoặc liên hệ quản trị viên.`,
      });
    }
  }

  // ---- Số năm kinh nghiệm ----
  const experienceYears =
    dto.experienceYears ?? Number(doctor.experienceYears ?? 0);
  if (
    !Number.isInteger(experienceYears) ||
    experienceYears < 0 ||
    experienceYears > DOCTOR_EXPERIENCE_MAX
  ) {
    errors.push({
      field: 'experienceYears',
      issue: 'out_of_range',
      message: `Số năm kinh nghiệm phải là số nguyên từ 0 đến ${DOCTOR_EXPERIENCE_MAX}`,
    });
  }

  return {
    errors,
    profile: {
      ...(doctorName ? { doctorName } : {}),
      specialty,
      specialtyIds,
      ...(parsed ? { academicTitle: parsed.label } : {}),
      ...(degreeId ? { degreeId } : {}),
      ...(academicTitleId ? { academicTitleId } : {}),
      ...(isAdmin && dto.doctorDegree
        ? { doctorDegree: dto.doctorDegree }
        : parsed
          ? { doctorDegree: parsed.doctorDegree }
          : {}),
      ...(isAdmin && dto.clinicalTierId
        ? { clinicalTierId: dto.clinicalTierId }
        : {}),
      experienceYears,
      ...(dto.bio !== undefined ? { bio: dto.bio || null } : {}),
    },
  };
}

/** Một số CCHN/GPHN chỉ thuộc về một bác sĩ trên toàn hệ thống. */
export async function assertPracticeLicenseNumberAvailable(
  prisma: PrismaService,
  doctorId: string,
  credentials: SubmitDoctorCredentialsDto['credentials'],
): Promise<void> {
  const index = (credentials ?? []).findIndex(
    (c) => c.credentialType === DoctorCredentialType.PRACTICE_LICENSE_CCHN,
  );
  if (index < 0 || typeof prisma.doctorCredential?.findFirst !== 'function') {
    return;
  }
  const certificateNumber = cleanSingleLine(credentials[index].certificateNumber);
  const owner = await prisma.doctorCredential.findFirst({
    where: {
      credentialType: DoctorCredentialType.PRACTICE_LICENSE_CCHN,
      certificateNumber: { equals: certificateNumber, mode: 'insensitive' },
      doctorId: { not: doctorId },
    },
    select: { id: true },
  });
  if (!owner) return;
  const message = `Số ${DOCTOR_CREDENTIAL_LABELS.PRACTICE_LICENSE_CCHN} "${certificateNumber}" đã được một bác sĩ khác đăng ký trên hệ thống. Vui lòng kiểm tra lại số hiệu.`;
  throw new BusinessConflictException(
    DoctorErrorCode.DOCTOR_PRACTICE_LICENSE_ALREADY_EXISTS,
    message,
    message,
    {
      invalidParams: [
        {
          field: `credentials.${index}.certificateNumber`,
          issue: 'already_exists',
          message,
        } as any,
      ],
    },
  );
}
