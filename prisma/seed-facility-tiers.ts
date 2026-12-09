import {
  FacilityCategory,
  FacilityOwnershipType,
  FacilityTechnicalLevel,
  FacilityTier,
  HospitalGrade,
  PrismaClient,
} from '@prisma/client';

export interface VietnamFacilityTierSeedItem {
  code: string;
  nameVi: string;
  hospitalGrade: HospitalGrade;
  technicalLevel: FacilityTechnicalLevel;
  facilityCategory: FacilityCategory;
  ownershipType: FacilityOwnershipType;
  pricingTier: FacilityTier;
  sortOrder: number;
  description: string;
}

/**
 * Danh mục Hạng & Cấp chuyên môn kỹ thuật Cơ sở Y tế chuẩn tại Việt Nam
 * theo Luật Khám bệnh, chữa bệnh 15/2023/QH15, Nghị định 96/2023/NĐ-CP và quy định xếp hạng bệnh viện.
 * Ánh xạ an toàn sang 4 mức FacilityTier cũ để không làm gián đoạn công thức phụ thu giá gói.
 */
export const VIETNAM_FACILITY_TIERS: ReadonlyArray<VietnamFacilityTierSeedItem> =
  [
    {
      code: 'SPECIAL',
      nameVi: 'Bệnh viện Hạng Đặc biệt',
      hospitalGrade: HospitalGrade.SPECIAL,
      technicalLevel: FacilityTechnicalLevel.SPECIALIZED,
      facilityCategory: FacilityCategory.HOSPITAL,
      ownershipType: FacilityOwnershipType.PUBLIC,
      pricingTier: FacilityTier.CENTRAL,
      sortOrder: 1,
      description:
        'Bệnh viện đầu ngành tuyến trung ương đạt chuẩn cao nhất về chuyên môn kỹ thuật chuyên sâu, đào tạo và nghiên cứu khoa học (VD: Bạch Mai, Việt Đức, TWQĐ 108, Chợ Rẫy, TW Huế).',
    },
    {
      code: 'GRADE_1',
      nameVi: 'Bệnh viện Hạng I',
      hospitalGrade: HospitalGrade.GRADE_1,
      technicalLevel: FacilityTechnicalLevel.SPECIALIZED,
      facilityCategory: FacilityCategory.HOSPITAL,
      ownershipType: FacilityOwnershipType.ANY,
      pricingTier: FacilityTier.CENTRAL,
      sortOrder: 2,
      description:
        'Bệnh viện lớn tuyến trung ương, tuyến tỉnh hoặc bệnh viện bộ/ngành đạt từ 90 điểm trở lên, đủ năng lực thực hiện kỹ thuật cao và chuyên sâu.',
    },
    {
      code: 'GRADE_2',
      nameVi: 'Bệnh viện Hạng II',
      hospitalGrade: HospitalGrade.GRADE_2,
      technicalLevel: FacilityTechnicalLevel.BASIC,
      facilityCategory: FacilityCategory.HOSPITAL,
      ownershipType: FacilityOwnershipType.ANY,
      pricingTier: FacilityTier.PROVINCIAL,
      sortOrder: 3,
      description:
        'Bệnh viện đa khoa/chuyên khoa tuyến tỉnh hoặc khu vực lớn đạt từ 70 đến dưới 90 điểm, đáp ứng khám chữa bệnh nội trú và ngoại trú cấp cơ bản.',
    },
    {
      code: 'GRADE_3',
      nameVi: 'Bệnh viện Hạng III',
      hospitalGrade: HospitalGrade.GRADE_3,
      technicalLevel: FacilityTechnicalLevel.BASIC,
      facilityCategory: FacilityCategory.HOSPITAL,
      ownershipType: FacilityOwnershipType.ANY,
      pricingTier: FacilityTier.PROVINCIAL,
      sortOrder: 4,
      description:
        'Bệnh viện tuyến huyện hoặc bệnh viện tư nhân quy mô vừa đáp ứng nhu cầu khám chữa bệnh nội, ngoại trú cấp cơ bản.',
    },
    {
      code: 'GRADE_4',
      nameVi: 'Bệnh viện Hạng IV / Trung tâm Y tế',
      hospitalGrade: HospitalGrade.GRADE_4,
      technicalLevel: FacilityTechnicalLevel.BASIC,
      facilityCategory: FacilityCategory.HOSPITAL,
      ownershipType: FacilityOwnershipType.PUBLIC,
      pricingTier: FacilityTier.STANDARD_CLINIC,
      sortOrder: 5,
      description:
        'Trung tâm y tế huyện có giường bệnh hoặc cơ sở khám chữa bệnh quy mô nhỏ tuyến cơ sở.',
    },
    {
      code: 'CLINIC_PREMIUM',
      nameVi: 'Bệnh viện / Phòng khám tư nhân cao cấp',
      hospitalGrade: HospitalGrade.UNRANKED,
      technicalLevel: FacilityTechnicalLevel.BASIC,
      facilityCategory: FacilityCategory.POLYCLINIC,
      ownershipType: FacilityOwnershipType.PRIVATE,
      pricingTier: FacilityTier.PREMIUM_PRIVATE,
      sortOrder: 6,
      description:
        'Hệ thống bệnh viện hoặc phòng khám đa khoa tư nhân chuẩn quốc tế/cao cấp (chưa xếp hạng công lập hoặc đạt chuẩn chất lượng nâng cao).',
    },
    {
      code: 'CLINIC_STANDARD',
      nameVi: 'Phòng khám đa khoa / chuyên khoa tiêu chuẩn',
      hospitalGrade: HospitalGrade.UNRANKED,
      technicalLevel: FacilityTechnicalLevel.INITIAL,
      facilityCategory: FacilityCategory.POLYCLINIC,
      ownershipType: FacilityOwnershipType.ANY,
      pricingTier: FacilityTier.STANDARD_CLINIC,
      sortOrder: 7,
      description:
        'Phòng khám đa khoa hoặc chuyên khoa ngoại trú (cấp khám chữa bệnh ban đầu theo Luật KBCB 2023).',
    },
    {
      code: 'HEALTH_STATION',
      nameVi: 'Trạm Y tế xã / phường / thị trấn',
      hospitalGrade: HospitalGrade.UNRANKED,
      technicalLevel: FacilityTechnicalLevel.INITIAL,
      facilityCategory: FacilityCategory.HEALTH_STATION,
      ownershipType: FacilityOwnershipType.PUBLIC,
      pricingTier: FacilityTier.STANDARD_CLINIC,
      sortOrder: 8,
      description:
        'Cơ sở chăm sóc sức khỏe ban đầu tại cộng đồng (cấp khám chữa bệnh ban đầu theo Luật KBCB 2023).',
    },
  ];

const LEGACY_TIER_DEFAULT_CODE: Record<FacilityTier, string> = {
  [FacilityTier.CENTRAL]: 'GRADE_1',
  [FacilityTier.PROVINCIAL]: 'GRADE_2',
  [FacilityTier.PREMIUM_PRIVATE]: 'CLINIC_PREMIUM',
  [FacilityTier.STANDARD_CLINIC]: 'CLINIC_STANDARD',
};

export async function seedVietnamFacilityTiers(
  prisma: PrismaClient,
): Promise<{ upserted: number; backfilled: number }> {
  const tierIdByCode = new Map<
    string,
    { id: string; technicalLevel: FacilityTechnicalLevel }
  >();

  for (const item of VIETNAM_FACILITY_TIERS) {
    const record = await prisma.facilityTierCatalog.upsert({
      where: { code: item.code },
      update: {
        nameVi: item.nameVi,
        hospitalGrade: item.hospitalGrade,
        technicalLevel: item.technicalLevel,
        facilityCategory: item.facilityCategory,
        ownershipType: item.ownershipType,
        pricingTier: item.pricingTier,
        sortOrder: item.sortOrder,
        description: item.description,
        isActive: true,
      },
      create: {
        code: item.code,
        nameVi: item.nameVi,
        hospitalGrade: item.hospitalGrade,
        technicalLevel: item.technicalLevel,
        facilityCategory: item.facilityCategory,
        ownershipType: item.ownershipType,
        pricingTier: item.pricingTier,
        sortOrder: item.sortOrder,
        description: item.description,
        isActive: true,
      },
      select: { id: true, code: true, technicalLevel: true },
    });
    tierIdByCode.set(record.code, {
      id: record.id,
      technicalLevel: record.technicalLevel,
    });
  }

  // Backfill facility_tier_id và technical_level cho các CSYT hiện có chưa được gán.
  let backfilled = 0;
  for (const [legacyTier, targetCode] of Object.entries(
    LEGACY_TIER_DEFAULT_CODE,
  ) as Array<[FacilityTier, string]>) {
    const target = tierIdByCode.get(targetCode);
    if (!target) continue;
    const result = await prisma.healthcareFacility.updateMany({
      where: {
        facilityTier: legacyTier,
        facilityTierId: null,
      },
      data: {
        facilityTierId: target.id,
        technicalLevel: target.technicalLevel,
      },
    });
    backfilled += result.count;
  }

  return { upserted: VIETNAM_FACILITY_TIERS.length, backfilled };
}

if (require.main === module) {
  const prisma = new PrismaClient();
  seedVietnamFacilityTiers(prisma)
    .then(({ upserted, backfilled }) => {
      console.log(
        `Seed danh mục Hạng CSYT Việt Nam hoàn tất: ${upserted} hạng chuẩn hóa, đã ánh xạ ${backfilled} cơ sở hiện có.`,
      );
    })
    .catch((err) => {
      console.error('Seed danh mục Hạng CSYT thất bại:', err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
