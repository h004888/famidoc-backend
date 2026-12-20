import {
  DoctorClinicalTier,
  PrismaClient,
} from '@prisma/client';

export interface DoctorClinicalTierSeedItem {
  code: string;
  clinicalTier: DoctorClinicalTier;
  nameVi: string;
  shortName: string;
  sortOrder: number;
  description: string;
}

export interface DoctorDegreeSeedItem {
  code: string;
  nameVi: string;
  shortName: string;
  priceGroup: string;
  sortOrder: number;
  description: string;
}

export interface DoctorAcademicTitleSeedItem {
  code: string;
  nameVi: string;
  shortName: string;
  priceGroup: string;
  sortOrder: number;
  description: string;
}

export interface MedicalSpecialtySeedItem {
  code: string;
  nameVi: string;
  shortName: string;
  category: string;
  sortOrder: number;
  description: string;
}

export const DOCTOR_CLINICAL_TIERS: ReadonlyArray<DoctorClinicalTierSeedItem> = [
  {
    code: 'JUNIOR',
    clinicalTier: DoctorClinicalTier.JUNIOR,
    nameVi: 'Bác sĩ Trẻ / Cơ bản',
    shortName: 'Cơ bản',
    sortOrder: 1,
    description:
      'Bác sĩ có dưới 3 năm kinh nghiệm lâm sàng, đảm nhiệm chăm sóc sức khỏe ban đầu tiêu chuẩn.',
  },
  {
    code: 'STANDARD',
    clinicalTier: DoctorClinicalTier.STANDARD,
    nameVi: 'Bác sĩ Tiêu chuẩn',
    shortName: 'Tiêu chuẩn',
    sortOrder: 2,
    description:
      'Bác sĩ có từ 3 đến dưới 10 năm kinh nghiệm lâm sàng hoặc đã hoàn thành đào tạo sau đại học cơ bản.',
  },
  {
    code: 'SENIOR',
    clinicalTier: DoctorClinicalTier.SENIOR,
    nameVi: 'Bác sĩ Chuyên gia / Cao cấp',
    shortName: 'Chuyên gia',
    sortOrder: 3,
    description:
      'Bác sĩ từ 10 năm kinh nghiệm lâm sàng trở lên hoặc có học hàm/học vị cao (CKII, TS, PGS, GS).',
  },
];

export const DOCTOR_DEGREES: ReadonlyArray<DoctorDegreeSeedItem> = [
  {
    code: 'BS',
    nameVi: 'Bác sĩ Đa khoa',
    shortName: 'BS',
    priceGroup: 'BASIC',
    sortOrder: 1,
    description: 'Bác sĩ tốt nghiệp đại học y khoa.',
  },
  {
    code: 'BSNT',
    nameVi: 'Bác sĩ Nội trú',
    shortName: 'BSNT',
    priceGroup: 'GROUP_1',
    sortOrder: 2,
    description: 'Bác sĩ tốt nghiệp chương trình đào tạo bác sĩ nội trú bệnh viện.',
  },
  {
    code: 'THS',
    nameVi: 'Thạc sĩ Y khoa',
    shortName: 'ThS. BS',
    priceGroup: 'GROUP_1',
    sortOrder: 3,
    description: 'Bác sĩ có bằng Thạc sĩ Y học.',
  },
  {
    code: 'CKI',
    nameVi: 'Bác sĩ Chuyên khoa I',
    shortName: 'BS. CKI',
    priceGroup: 'GROUP_1',
    sortOrder: 4,
    description: 'Bác sĩ hoàn thành đào tạo Chuyên khoa cấp I.',
  },
  {
    code: 'CKII',
    nameVi: 'Bác sĩ Chuyên khoa II',
    shortName: 'BS. CKII',
    priceGroup: 'GROUP_2',
    sortOrder: 5,
    description: 'Bác sĩ hoàn thành đào tạo Chuyên khoa cấp II.',
  },
  {
    code: 'TS',
    nameVi: 'Tiến sĩ Y khoa',
    shortName: 'TS. BS',
    priceGroup: 'GROUP_2',
    sortOrder: 6,
    description: 'Bác sĩ có học vị Tiến sĩ Y học.',
  },
];

export const DOCTOR_ACADEMIC_TITLES: ReadonlyArray<DoctorAcademicTitleSeedItem> = [
  {
    code: 'PGS',
    nameVi: 'Phó Giáo sư',
    shortName: 'PGS',
    priceGroup: 'GROUP_3',
    sortOrder: 1,
    description: 'Chức danh Phó Giáo sư ngành Y.',
  },
  {
    code: 'GS',
    nameVi: 'Giáo sư',
    shortName: 'GS',
    priceGroup: 'GROUP_3',
    sortOrder: 2,
    description: 'Chức danh Giáo sư ngành Y.',
  },
];

export const MEDICAL_SPECIALTIES: ReadonlyArray<MedicalSpecialtySeedItem> = [
  {
    code: 'FAMILY_MEDICINE',
    nameVi: 'Y học gia đình',
    shortName: 'Y học gia đình',
    category: 'PRIMARY_CARE',
    sortOrder: 1,
    description: 'Chăm sóc sức khỏe ban đầu toàn diện và liên tục cho cả gia đình.',
  },
  {
    code: 'INTERNAL_MEDICINE',
    nameVi: 'Nội tổng quát',
    shortName: 'Nội tổng quát',
    category: 'INTERNAL',
    sortOrder: 2,
    description: 'Chẩn đoán và điều trị bệnh lý nội khoa người lớn.',
  },
  {
    code: 'PEDIATRICS',
    nameVi: 'Nhi khoa',
    shortName: 'Nhi khoa',
    category: 'PRIMARY_CARE',
    sortOrder: 3,
    description: 'Theo dõi phát triển và điều trị bệnh lý cho trẻ sơ sinh, trẻ nhỏ và vị thành niên.',
  },
  {
    code: 'GERIATRICS',
    nameVi: 'Lão khoa & Bệnh mạn tính',
    shortName: 'Lão khoa',
    category: 'CHRONIC_CARE',
    sortOrder: 4,
    description: 'Quản lý đa bệnh lý và bệnh mạn tính ở người cao tuổi.',
  },
  {
    code: 'CARDIOLOGY',
    nameVi: 'Tim mạch & Chuyển hóa',
    shortName: 'Tim mạch',
    category: 'INTERNAL',
    sortOrder: 5,
    description: 'Quản lý tăng huyết áp, bệnh mạch vành, rối loạn lipid và đái tháo đường.',
  },
  {
    code: 'OBSTETRICS_GYNECOLOGY',
    nameVi: 'Sản Phụ khoa',
    shortName: 'Sản Phụ khoa',
    category: 'SPECIALTY',
    sortOrder: 6,
    description: 'Chăm sóc sức khỏe sinh sản, thai kỳ và phụ khoa.',
  },
  {
    code: 'RHEUMATOLOGY',
    nameVi: 'Cơ Xương Khớp',
    shortName: 'Cơ Xương Khớp',
    category: 'INTERNAL',
    sortOrder: 7,
    description: 'Chẩn đoán và điều trị bệnh lý xương khớp và mô liên kết.',
  },
  {
    code: 'REHABILITATION',
    nameVi: 'Phục hồi chức năng',
    shortName: 'Phục hồi chức năng',
    category: 'REHAB',
    sortOrder: 8,
    description: 'Vật lý trị liệu và phục hồi chức năng vận động sau chấn thương/đột quỵ.',
  },
  {
    code: 'ENT',
    nameVi: 'Tai Mũi Họng',
    shortName: 'Tai Mũi Họng',
    category: 'SPECIALTY',
    sortOrder: 9,
    description: 'Khám và điều trị các bệnh lý tai, mũi, họng.',
  },
  {
    code: 'PULMONOLOGY',
    nameVi: 'Hô hấp',
    shortName: 'Hô hấp',
    category: 'INTERNAL',
    sortOrder: 10,
    description: 'Điều trị hen, COPD, viêm phế quản và các bệnh lý hô hấp.',
  },
  {
    code: 'TRADITIONAL_MEDICINE',
    nameVi: 'Y học Cổ truyền & Dưỡng sinh',
    shortName: 'Y học Cổ truyền',
    category: 'TRADITIONAL',
    sortOrder: 11,
    description: 'Châm cứu, bấm huyệt, y học cổ truyền kết hợp dưỡng sinh.',
  },
  {
    code: 'ENDOCRINOLOGY',
    nameVi: 'Nội tiết & Đái tháo đường',
    shortName: 'Nội tiết',
    category: 'INTERNAL',
    sortOrder: 12,
    description: 'Quản lý đái tháo đường, tuyến giáp và rối loạn chuyển hóa nội tiết.',
  },
  {
    code: 'DERMATOLOGY',
    nameVi: 'Da liễu',
    shortName: 'Da liễu',
    category: 'SPECIALTY',
    sortOrder: 13,
    description: 'Khám và điều trị các bệnh lý về da.',
  },
  {
    code: 'PSYCHIATRY',
    nameVi: 'Tâm thần & Sức khỏe tâm thần',
    shortName: 'Tâm thần',
    category: 'MENTAL_HEALTH',
    sortOrder: 14,
    description: 'Tư vấn và điều trị rối loạn lo âu, trầm cảm, mất ngủ.',
  },
];

export async function seedDoctorCatalogs(prisma: PrismaClient): Promise<{
  clinicalTiers: number;
  degrees: number;
  academicTitles: number;
  specialties: number;
}> {
  for (const item of DOCTOR_CLINICAL_TIERS) {
    await prisma.doctorClinicalTierCatalog.upsert({
      where: { code: item.code },
      update: {
        clinicalTier: item.clinicalTier,
        nameVi: item.nameVi,
        shortName: item.shortName,
        sortOrder: item.sortOrder,
        description: item.description,
        isActive: true,
      },
      create: {
        code: item.code,
        clinicalTier: item.clinicalTier,
        nameVi: item.nameVi,
        shortName: item.shortName,
        sortOrder: item.sortOrder,
        description: item.description,
        isActive: true,
      },
    });
  }

  for (const item of DOCTOR_DEGREES) {
    await prisma.doctorDegreeCatalog.upsert({
      where: { code: item.code },
      update: {
        nameVi: item.nameVi,
        shortName: item.shortName,
        priceGroup: item.priceGroup,
        sortOrder: item.sortOrder,
        description: item.description,
        isActive: true,
      },
      create: {
        code: item.code,
        nameVi: item.nameVi,
        shortName: item.shortName,
        priceGroup: item.priceGroup,
        sortOrder: item.sortOrder,
        description: item.description,
        isActive: true,
      },
    });
  }

  for (const item of DOCTOR_ACADEMIC_TITLES) {
    await prisma.doctorAcademicTitleCatalog.upsert({
      where: { code: item.code },
      update: {
        nameVi: item.nameVi,
        shortName: item.shortName,
        priceGroup: item.priceGroup,
        sortOrder: item.sortOrder,
        description: item.description,
        isActive: true,
      },
      create: {
        code: item.code,
        nameVi: item.nameVi,
        shortName: item.shortName,
        priceGroup: item.priceGroup,
        sortOrder: item.sortOrder,
        description: item.description,
        isActive: true,
      },
    });
  }

  for (const item of MEDICAL_SPECIALTIES) {
    await prisma.medicalSpecialty.upsert({
      where: { code: item.code },
      update: {
        nameVi: item.nameVi,
        shortName: item.shortName,
        category: item.category,
        sortOrder: item.sortOrder,
        description: item.description,
        isActive: true,
      },
      create: {
        code: item.code,
        nameVi: item.nameVi,
        shortName: item.shortName,
        category: item.category,
        sortOrder: item.sortOrder,
        description: item.description,
        isActive: true,
      },
    });
  }

  const officialDoctorGroups = [
    {
      code: 'BASIC',
      nameVi: 'Bác sĩ đa khoa (BS)',
      description: 'Mức cơ bản mặc định',
      rankOrder: 1,
      isBase: true,
      sortOrder: 1,
    },
    {
      code: 'GROUP_1',
      nameVi: 'ThS / CKI / BS nội trú',
      description: 'Bác sĩ nội trú, Thạc sĩ, Chuyên khoa I',
      rankOrder: 2,
      isBase: false,
      sortOrder: 2,
    },
    {
      code: 'GROUP_2',
      nameVi: 'CKII / Tiến sĩ',
      description: 'Bác sĩ Chuyên khoa II, Tiến sĩ',
      rankOrder: 3,
      isBase: false,
      sortOrder: 3,
    },
    {
      code: 'GROUP_3',
      nameVi: 'PGS / GS',
      description: 'Phó Giáo sư, Giáo sư',
      rankOrder: 4,
      isBase: false,
      sortOrder: 4,
    },
  ];

  for (const grp of officialDoctorGroups) {
    await prisma.doctorPricingGroup.upsert({
      where: { code: grp.code },
      update: {
        nameVi: grp.nameVi,
        description: grp.description,
        rankOrder: grp.rankOrder,
        isBase: grp.isBase,
        sortOrder: grp.sortOrder,
        isActive: true,
      },
      create: { ...grp, isActive: true },
    });
  }

  await prisma.doctorPricingGroup.deleteMany({
    where: { code: { notIn: officialDoctorGroups.map((g) => g.code) } },
  });
  await prisma.doctorClinicalTierCatalog.deleteMany({
    where: { code: { notIn: DOCTOR_CLINICAL_TIERS.map((c) => c.code) } },
  });
  await prisma.doctorDegreeCatalog.deleteMany({
    where: { code: { notIn: DOCTOR_DEGREES.map((d) => d.code) } },
  });
  await prisma.doctorAcademicTitleCatalog.deleteMany({
    where: { code: { notIn: DOCTOR_ACADEMIC_TITLES.map((t) => t.code) } },
  });

  return {
    clinicalTiers: DOCTOR_CLINICAL_TIERS.length,
    degrees: DOCTOR_DEGREES.length,
    academicTitles: DOCTOR_ACADEMIC_TITLES.length,
    specialties: MEDICAL_SPECIALTIES.length,
  };
}

if (require.main === module) {
  const prisma = new PrismaClient();
  seedDoctorCatalogs(prisma)
    .then((result) => {
      console.log('Seed doctor catalogs hoàn tất:', result);
    })
    .catch((err) => {
      console.error('Seed doctor catalogs thất bại:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
