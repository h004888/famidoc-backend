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
    shortName: 'YHGĐ',
    category: 'PRIMARY_CARE',
    sortOrder: 1,
    description: 'Chăm sóc sức khỏe ban đầu toàn diện và liên tục cho cả gia đình.',
  },
  {
    code: 'INTERNAL_MEDICINE',
    nameVi: 'Nội khoa',
    shortName: 'Nội',
    category: 'INTERNAL',
    sortOrder: 2,
    description: 'Chẩn đoán và điều trị bệnh lý nội khoa người lớn.',
  },
  {
    code: 'PEDIATRICS',
    nameVi: 'Nhi khoa',
    shortName: 'Nhi',
    category: 'PRIMARY_CARE',
    sortOrder: 3,
    description: 'Theo dõi phát triển và điều trị bệnh lý cho trẻ sơ sinh, trẻ nhỏ và vị thành niên.',
  },
  {
    code: 'GERIATRICS',
    nameVi: 'Lão khoa',
    shortName: 'Lão khoa',
    category: 'CHRONIC_CARE',
    sortOrder: 4,
    description: 'Quản lý đa bệnh lý và bệnh mạn tính ở người cao tuổi.',
  },
  {
    code: 'CLINICAL_NUTRITION',
    nameVi: 'Dinh dưỡng lâm sàng',
    shortName: 'Dinh dưỡng',
    category: 'PRIMARY_CARE',
    sortOrder: 5,
    description: 'Đánh giá, tư vấn và can thiệp dinh dưỡng cho người bệnh.',
  },
  {
    code: 'EMERGENCY_MEDICINE',
    nameVi: 'Hồi sức cấp cứu và chống độc',
    shortName: 'HSCC',
    category: 'INTERNAL',
    sortOrder: 6,
    description: 'Xử trí cấp cứu, hồi sức và ngộ độc.',
  },
  {
    code: 'CARDIOLOGY',
    nameVi: 'Tim mạch',
    shortName: 'Tim mạch',
    category: 'INTERNAL',
    sortOrder: 7,
    description: 'Quản lý tăng huyết áp, bệnh mạch vành, suy tim và rối loạn nhịp.',
  },
  {
    code: 'PULMONOLOGY',
    nameVi: 'Hô hấp',
    shortName: 'Hô hấp',
    category: 'INTERNAL',
    sortOrder: 8,
    description: 'Điều trị hen, COPD, viêm phế quản và các bệnh lý hô hấp.',
  },
  {
    code: 'GASTROENTEROLOGY',
    nameVi: 'Tiêu hóa',
    shortName: 'Tiêu hóa',
    category: 'INTERNAL',
    sortOrder: 9,
    description: 'Chẩn đoán và điều trị bệnh lý dạ dày, ruột, gan, mật, tụy.',
  },
  {
    code: 'NEPHROLOGY',
    nameVi: 'Thận – Tiết niệu',
    shortName: 'Thận',
    category: 'INTERNAL',
    sortOrder: 10,
    description: 'Quản lý bệnh thận mạn, rối loạn điện giải và bệnh lý tiết niệu.',
  },
  {
    code: 'ENDOCRINOLOGY',
    nameVi: 'Nội tiết',
    shortName: 'Nội tiết',
    category: 'INTERNAL',
    sortOrder: 11,
    description: 'Quản lý đái tháo đường, tuyến giáp và rối loạn chuyển hóa nội tiết.',
  },
  {
    code: 'RHEUMATOLOGY',
    nameVi: 'Cơ xương khớp',
    shortName: 'CXK',
    category: 'INTERNAL',
    sortOrder: 12,
    description: 'Chẩn đoán và điều trị bệnh lý xương khớp và mô liên kết.',
  },
  {
    code: 'NEUROLOGY',
    nameVi: 'Thần kinh',
    shortName: 'Thần kinh',
    category: 'INTERNAL',
    sortOrder: 13,
    description: 'Điều trị đau đầu, động kinh, sau đột quỵ và bệnh thần kinh mạn tính.',
  },
  {
    code: 'INFECTIOUS_DISEASES',
    nameVi: 'Truyền nhiễm',
    shortName: 'Truyền nhiễm',
    category: 'INTERNAL',
    sortOrder: 14,
    description: 'Chẩn đoán và điều trị bệnh nhiễm trùng, bệnh nhiệt đới.',
  },
  {
    code: 'HEMATOLOGY',
    nameVi: 'Huyết học',
    shortName: 'Huyết học',
    category: 'INTERNAL',
    sortOrder: 15,
    description: 'Chẩn đoán và điều trị thiếu máu, rối loạn đông máu và bệnh máu.',
  },
  {
    code: 'TUBERCULOSIS',
    nameVi: 'Lao và bệnh phổi',
    shortName: 'Lao',
    category: 'INTERNAL',
    sortOrder: 16,
    description: 'Chẩn đoán, điều trị và quản lý bệnh lao và bệnh phổi.',
  },
  {
    code: 'OBSTETRICS_GYNECOLOGY',
    nameVi: 'Phụ sản',
    shortName: 'Phụ sản',
    category: 'SPECIALTY',
    sortOrder: 17,
    description: 'Chăm sóc sức khỏe sinh sản, thai kỳ và phụ khoa.',
  },
  {
    code: 'DERMATOLOGY',
    nameVi: 'Da liễu',
    shortName: 'Da liễu',
    category: 'SPECIALTY',
    sortOrder: 18,
    description: 'Khám và điều trị các bệnh lý về da.',
  },
  {
    code: 'ENT',
    nameVi: 'Tai mũi họng',
    shortName: 'TMH',
    category: 'SPECIALTY',
    sortOrder: 19,
    description: 'Khám và điều trị các bệnh lý tai, mũi, họng.',
  },
  {
    code: 'OPHTHALMOLOGY',
    nameVi: 'Mắt',
    shortName: 'Mắt',
    category: 'SPECIALTY',
    sortOrder: 20,
    description: 'Khám và điều trị các bệnh lý về mắt.',
  },
  {
    code: 'DENTISTRY',
    nameVi: 'Răng hàm mặt',
    shortName: 'RHM',
    category: 'SPECIALTY',
    sortOrder: 21,
    description: 'Khám và điều trị bệnh lý răng miệng, hàm mặt.',
  },
  {
    code: 'ONCOLOGY',
    nameVi: 'Ung bướu',
    shortName: 'Ung bướu',
    category: 'SPECIALTY',
    sortOrder: 22,
    description: 'Tầm soát, điều trị và chăm sóc người bệnh ung thư.',
  },
  {
    code: 'PSYCHIATRY',
    nameVi: 'Tâm thần',
    shortName: 'Tâm thần',
    category: 'MENTAL_HEALTH',
    sortOrder: 23,
    description: 'Tư vấn và điều trị rối loạn lo âu, trầm cảm, mất ngủ.',
  },
  {
    code: 'TRADITIONAL_MEDICINE',
    nameVi: 'Y học cổ truyền',
    shortName: 'YHCT',
    category: 'TRADITIONAL',
    sortOrder: 24,
    description: 'Châm cứu, bấm huyệt, xoa bóp và điều trị bằng y học cổ truyền.',
  },
  {
    code: 'REHABILITATION',
    nameVi: 'Phục hồi chức năng',
    shortName: 'PHCN',
    category: 'REHAB',
    sortOrder: 25,
    description: 'Vật lý trị liệu và phục hồi chức năng vận động sau chấn thương/đột quỵ.',
  },
  {
    code: 'GENERAL_SURGERY',
    nameVi: 'Ngoại khoa',
    shortName: 'Ngoại',
    category: 'SURGICAL',
    sortOrder: 26,
    description: 'Khám, chăm sóc trước và sau phẫu thuật, xử trí ngoại khoa thông thường.',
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
