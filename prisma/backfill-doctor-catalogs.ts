import { PrismaClient } from '@prisma/client';
import { seedDoctorCatalogs } from './seed-doctor-catalogs';

export interface ParsedDegreeAndTitle {
  academicTitleCode: string | null;
  degreeCode: string | null;
}

export interface ParsedSpecialtyItem {
  code: string;
  isPrimary: boolean;
}

export const LEGACY_SPECIALTY_MAP: ReadonlyArray<{
  keywords: ReadonlyArray<string>;
  code: string;
}> = [
  {
    keywords: ['y học gia đình', 'bác sĩ gia đình', 'family medicine'],
    code: 'FAMILY_MEDICINE',
  },
  {
    keywords: ['nội tổng quát', 'internal medicine'],
    code: 'INTERNAL_MEDICINE',
  },
  {
    keywords: ['nhi khoa', 'khoa nhi', 'pediatrics'],
    code: 'PEDIATRICS',
  },
  {
    keywords: ['lão khoa', 'bệnh mạn tính', 'geriatrics'],
    code: 'GERIATRICS',
  },
  {
    keywords: ['tim mạch', 'chuyển hóa', 'cardiology'],
    code: 'CARDIOLOGY',
  },
  {
    keywords: ['sản phụ khoa', 'sản khoa', 'phụ khoa', 'obstetrics'],
    code: 'OBSTETRICS_GYNECOLOGY',
  },
  {
    keywords: ['cơ xương khớp', 'xương khớp', 'rheumatology'],
    code: 'RHEUMATOLOGY',
  },
  {
    keywords: ['phục hồi chức năng', 'rehabilitation'],
    code: 'REHABILITATION',
  },
  {
    keywords: ['tai mũi họng', 'ent'],
    code: 'ENT',
  },
  {
    keywords: ['hô hấp', 'phổi', 'pulmonology'],
    code: 'PULMONOLOGY',
  },
  {
    keywords: ['y học cổ truyền', 'dưỡng sinh', 'traditional medicine'],
    code: 'TRADITIONAL_MEDICINE',
  },
  {
    keywords: ['nội tiết', 'đái tháo đường', 'endocrinology'],
    code: 'ENDOCRINOLOGY',
  },
  {
    keywords: ['da liễu', 'dermatology'],
    code: 'DERMATOLOGY',
  },
  {
    keywords: ['tâm thần', 'psychiatry'],
    code: 'PSYCHIATRY',
  },
];

const DEGREE_PRIORITY: ReadonlyArray<{
  code: string;
  patterns: ReadonlyArray<RegExp>;
}> = [
  { code: 'CKII', patterns: [/\bCKII\b/i, /\bCK\s*II\b/i, /chuyên khoa ii/i] },
  { code: 'CKI', patterns: [/\bCKI\b/i, /\bCK\s*I\b/i, /chuyên khoa i\b/i] },
  { code: 'TS', patterns: [/\bTS\b/i, /tiến sĩ/i] },
  { code: 'THS', patterns: [/\bTHS\b/i, /thạc sĩ/i] },
  { code: 'BSNT', patterns: [/\bBSNT\b/i, /nội trú/i] },
  { code: 'BS', patterns: [/\bBS\b/i, /bác sĩ/i] },
];

const ACADEMIC_TITLE_PRIORITY: ReadonlyArray<{
  code: string;
  patterns: ReadonlyArray<RegExp>;
}> = [
  { code: 'PGS', patterns: [/\bPGS\b/i, /phó giáo sư/i] },
  { code: 'GS', patterns: [/\bGS\b/i, /giáo sư/i] },
];

/**
 * Tách học hàm (PGS/GS) và học vị (BS/BSNT/THS/CKI/CKII/TS) từ dữ liệu cũ.
 * Tránh mất học vị TS khi cột doctor_degree cũ lưu PGS/GS.
 */
export function parseLegacyDegreeAndTitle(
  doctorDegree: string | null | undefined,
  academicTitle: string | null | undefined,
): ParsedDegreeAndTitle {
  const rawTitle = (academicTitle ?? '').trim();
  const rawDegree = (doctorDegree ?? '').trim();
  const combined = `${rawTitle} ${rawDegree}`.trim();

  if (!combined) {
    return { academicTitleCode: null, degreeCode: null };
  }

  let academicTitleCode: string | null = null;
  for (const item of ACADEMIC_TITLE_PRIORITY) {
    if (item.patterns.some((re) => re.test(combined))) {
      academicTitleCode = item.code;
      break;
    }
  }

  let degreeCode: string | null = null;
  // Ưu tiên tìm học vị trong rawTitle trước (VD: "PGS. TS. Bác sĩ" -> TS), sau đó mới xét rawDegree nếu không phải PGS/GS
  const normalizedDegreeUpper = rawDegree.toUpperCase();
  for (const item of DEGREE_PRIORITY) {
    if (item.patterns.some((re) => re.test(rawTitle))) {
      degreeCode = item.code;
      break;
    }
  }

  if (
    !degreeCode &&
    normalizedDegreeUpper &&
    normalizedDegreeUpper !== 'PGS' &&
    normalizedDegreeUpper !== 'GS'
  ) {
    for (const item of DEGREE_PRIORITY) {
      if (
        normalizedDegreeUpper === item.code ||
        item.patterns.some((re) => re.test(rawDegree))
      ) {
        degreeCode = item.code;
        break;
      }
    }
  }

  return { academicTitleCode, degreeCode };
}

function matchSingleSegmentToCodes(segment: string): string[] {
  const lower = segment.trim().toLowerCase();
  if (!lower) return [];

  const matched: string[] = [];
  for (const entry of LEGACY_SPECIALTY_MAP) {
    if (entry.keywords.some((kw) => lower.includes(kw))) {
      matched.push(entry.code);
    }
  }
  return matched;
}

/**
 * Phân tích chuỗi specialty tự do cũ thành danh sách mã chuyên khoa chuẩn hóa.
 * Hỗ trợ chuỗi ghép bằng "&", ",", "/", ";" và các chuỗi nhiễu (VD: "- dữ liệu giả").
 */
export function parseLegacySpecialties(
  specialtyRaw: string | null | undefined,
): ParsedSpecialtyItem[] {
  const raw = (specialtyRaw ?? '').trim();
  if (!raw) return [];

  // Tách theo dấu ghép chính để giữ đúng thứ tự ưu tiên chuyên khoa chính
  const segments = raw
    .split(/[&,/;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const orderedCodes: string[] = [];
  for (const seg of segments) {
    const codes = matchSingleSegmentToCodes(seg);
    for (const code of codes) {
      if (!orderedCodes.includes(code)) {
        orderedCodes.push(code);
      }
    }
  }

  // Fallback kiểm tra toàn chuỗi nếu tách đoạn không khớp
  if (orderedCodes.length === 0) {
    for (const code of matchSingleSegmentToCodes(raw)) {
      if (!orderedCodes.includes(code)) {
        orderedCodes.push(code);
      }
    }
  }

  return orderedCodes.map((code, idx) => ({
    code,
    isPrimary: idx === 0,
  }));
}

export async function backfillDoctorCatalogs(prisma: PrismaClient): Promise<{
  totalDoctors: number;
  updatedDoctors: number;
  specialtyLinksCreated: number;
}> {
  await seedDoctorCatalogs(prisma);

  const [tiers, degrees, titles, specialties, doctors] = await Promise.all([
    prisma.doctorClinicalTierCatalog.findMany({ select: { id: true, code: true } }),
    prisma.doctorDegreeCatalog.findMany({ select: { id: true, code: true } }),
    prisma.doctorAcademicTitleCatalog.findMany({ select: { id: true, code: true } }),
    prisma.medicalSpecialty.findMany({ select: { id: true, code: true } }),
    prisma.doctor.findMany({
      select: {
        id: true,
        clinicalTier: true,
        doctorDegree: true,
        academicTitle: true,
        specialty: true,
        clinicalTierId: true,
        degreeId: true,
        academicTitleId: true,
      },
    }),
  ]);

  const tierIdByCode = new Map(tiers.map((t) => [t.code, t.id]));
  const degreeIdByCode = new Map(degrees.map((d) => [d.code, d.id]));
  const titleIdByCode = new Map(titles.map((a) => [a.code, a.id]));
  const specialtyIdByCode = new Map(specialties.map((s) => [s.code, s.id]));

  let updatedDoctors = 0;
  let specialtyLinksCreated = 0;

  for (const doc of doctors) {
    const clinicalTierId = tierIdByCode.get(doc.clinicalTier) ?? null;
    const { academicTitleCode, degreeCode } = parseLegacyDegreeAndTitle(
      doc.doctorDegree,
      doc.academicTitle,
    );
    const degreeId = degreeCode ? (degreeIdByCode.get(degreeCode) ?? null) : null;
    const academicTitleId = academicTitleCode
      ? (titleIdByCode.get(academicTitleCode) ?? null)
      : null;

    if (
      doc.clinicalTierId !== clinicalTierId ||
      doc.degreeId !== degreeId ||
      doc.academicTitleId !== academicTitleId
    ) {
      await prisma.doctor.update({
        where: { id: doc.id },
        data: {
          clinicalTierId,
          degreeId,
          academicTitleId,
        },
      });
      updatedDoctors += 1;
    }

    const parsedSpecialties = parseLegacySpecialties(doc.specialty);
    for (const item of parsedSpecialties) {
      const specialtyId = specialtyIdByCode.get(item.code);
      if (!specialtyId) continue;

      await prisma.doctorSpecialty.upsert({
        where: {
          doctorId_specialtyId: {
            doctorId: doc.id,
            specialtyId,
          },
        },
        update: {
          isPrimary: item.isPrimary,
        },
        create: {
          doctorId: doc.id,
          specialtyId,
          isPrimary: item.isPrimary,
        },
      });
      specialtyLinksCreated += 1;
    }
  }

  return {
    totalDoctors: doctors.length,
    updatedDoctors,
    specialtyLinksCreated,
  };
}

if (require.main === module) {
  const prisma = new PrismaClient();
  backfillDoctorCatalogs(prisma)
    .then((result) => {
      console.log('Backfill doctor catalogs hoàn tất:', result);
    })
    .catch((err) => {
      console.error('Backfill doctor catalogs thất bại:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
