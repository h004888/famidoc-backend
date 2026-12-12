/**
 * Dữ liệu cho E2E hồ sơ bác sĩ/CSYT (famidoc-frontend/e2e/profile-*.spec.ts).
 * Chạy lại được: đưa các bản ghi demo về trạng thái ban đầu.
 * CHỈ chạy trên database có tên kết thúc bằng `_test`.
 *
 *   DATABASE_URL=... E2E_PASSWORD=... node test/seed-profile-e2e.js
 */
const { PrismaClient } = require('@prisma/client');
const { hash } = require('bcryptjs');

const id = (n) => `e2e00000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const ids = {
  admin: id(1),
  facilityUser: id(2),
  doctorUser: id(3),
  familyUser: id(4),
  facility: id(12),
  doctor: id(13),
  family: id(14),
  contract: id(21),
  settlement: id(22),
};

async function main() {
  const prisma = new PrismaClient();
  try {
    const [{ db }] = await prisma.$queryRawUnsafe('select current_database() db');
    if (!db.endsWith('_test')) throw new Error(`Từ chối seed vào database "${db}"`);
    const password = process.env.E2E_PASSWORD || process.env.DEMO_SEED_PASSWORD;
    if (!password) throw new Error('Thiếu E2E_PASSWORD');
    const passwordHash = await hash(password, 10);

    await prisma.profileRevisionRequest.deleteMany({});
    await prisma.facilitySettlement.deleteMany({ where: { id: ids.settlement } });
    await prisma.medicalContract.deleteMany({ where: { id: ids.contract } });
    await prisma.doctorCredential.deleteMany({ where: { doctorId: ids.doctor } });
    await prisma.doctorSpecialty.deleteMany({ where: { doctorId: ids.doctor } });

    const users = [
      [ids.admin, 'admin', 'ADMIN', 'E2E Quản trị viên', 'ACTIVE'],
      [ids.facilityUser, 'facility', 'HEALTHCARE_FACILITY', 'E2E Người đại diện', 'ACTIVE'],
      [ids.doctorUser, 'doctor', 'DOCTOR', 'E2E Bác sĩ Minh An', 'PENDING'],
      [ids.familyUser, 'family', 'FAMILY_REP', 'E2E Gia đình', 'ACTIVE'],
    ];
    for (const [index, [userId, name, role, fullName, status]] of users.entries()) {
      const data = {
        email: `${name}@e2e.famidoc.invalid`,
        phone: `+8491000000${index + 1}`,
        passwordHash,
        fullName,
        role,
        status,
        mustChangePassword: false,
        avatarUrl: null,
      };
      await prisma.user.upsert({
        where: { id: userId },
        update: data,
        create: { id: userId, ...data },
      });
    }

    const tier = await prisma.facilityTierCatalog.findFirstOrThrow({ orderBy: { id: 'asc' } });
    const facility = {
      userId: ids.facilityUser,
      facilityName: 'E2E Phòng khám An Sinh',
      representativeName: 'E2E Người đại diện',
      licenseNumber: 'E2E-GPHD-001',
      licenseIssuer: 'Sở Y tế Hà Nội',
      licenseDate: new Date('2020-01-15T00:00:00Z'),
      taxCode: '0109999999',
      address: '1 Đường Kiểm Thử, Hà Nội',
      hotline: '0900000002',
      bankName: 'Vietcombank',
      bankBin: '970436',
      bankCode: 'VCB',
      bankAccountNumber: '1111111111',
      bankAccountHolder: 'E2E PHONG KHAM',
      verificationStatus: 'ACTIVE',
      facilityTierId: tier.id,
    };
    await prisma.healthcareFacility.upsert({
      where: { id: ids.facility },
      update: facility,
      create: { id: ids.facility, ...facility },
    });

    const specialty = await prisma.medicalSpecialty.findFirstOrThrow({
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
    });
    const doctor = {
      userId: ids.doctorUser,
      facilityId: ids.facility,
      doctorName: 'E2E Bác sĩ Minh An',
      specialty: specialty.nameVi,
      experienceYears: 5,
      bio: null,
      onboardingStatus: 'PENDING_SUBMISSION',
    };
    await prisma.doctor.upsert({
      where: { id: ids.doctor },
      update: doctor,
      create: { id: ids.doctor, ...doctor },
    });

    await prisma.b2bStaffingContract.upsert({
      where: { contractCode: 'E2E-B2B-001' },
      update: {},
      create: {
        contractCode: 'E2E-B2B-001',
        facilityId: ids.facility,
        startDate: new Date('2026-01-01T00:00:00Z'),
        endDate: new Date('2030-01-01T00:00:00Z'),
        status: 'ACTIVE',
      },
    });

    const family = {
      representativeUserId: ids.familyUser,
      homeAddress: '2 Đường Kiểm Thử, Hà Nội',
      emergencyPhone: '0900000004',
    };
    await prisma.familyUnit.upsert({
      where: { id: ids.family },
      update: family,
      create: { id: ids.family, ...family },
    });

    const pkg = await prisma.servicePackage.findFirstOrThrow({ orderBy: { basePrice: 'asc' } });
    await prisma.medicalContract.create({
      data: {
        id: ids.contract,
        contractNumber: 'E2E-HD-001',
        familyId: ids.family,
        facilityId: ids.facility,
        doctorId: ids.doctor,
        packageId: pkg.id,
        totalAmount: pkg.basePrice,
        remainingHomeVisits: pkg.periodicVisitsQuota,
        remainingTelehealth: pkg.telehealthQuota,
        startDate: new Date('2026-11-01T00:00:00Z'),
        endDate: new Date('2027-11-01T00:00:00Z'),
        contractStatus: 'ACTIVE',
      },
    });

    await prisma.facilitySettlement.create({
      data: {
        id: ids.settlement,
        settlementCode: 'E2E-ST-001',
        facilityId: ids.facility,
        month: 10,
        year: 2026,
        totalRealizedRevenue: 1000000,
        platformFeeAmount: 150000,
        facilityPayoutAmount: 850000,
        bankDestination: {
          bankName: facility.bankName,
          bankBin: facility.bankBin,
          bankCode: facility.bankCode,
          accountNumber: facility.bankAccountNumber,
          accountHolder: facility.bankAccountHolder,
        },
      },
    });
    console.log('seed e2e ok', JSON.stringify(ids));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(String(error.message).slice(-900));
  process.exit(1);
});
