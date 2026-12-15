import {
  B2bContractStatus,
  DoctorClinicalTier,
  DoctorCredentialType,
  DoctorDegree,
  DoctorOnboardingStatus,
  FacilityVerificationStatus,
  PrismaClient,
  UserRole,
  UserStatus,
} from '@prisma/client';
import { hash } from 'bcryptjs';
import * as fs from 'fs';
import * as path from 'path';

interface CrawledFacility {
  source: string;
  sourceUrl: string;
  facilityName: string;
  address: string;
  hotline: string;
  facilityTierCode: string;
  avatarUrl?: string;
  id: string;
  userId: string;
  email: string;
  phone: string;
  licenseNumber: string;
  taxCode: string;
}

interface CrawledDoctor {
  source: string;
  sourceUrl: string;
  doctorName: string;
  academicTitleCode: string | null;
  degreeCode: string | null;
  academicTitleLabel: string;
  clinicalTier: 'JUNIOR' | 'STANDARD' | 'SENIOR';
  specialty: string;
  specialtyCodes: string[];
  experienceYears: number;
  bio: string;
  avatarUrl: string;
  workplace: string;
  id: string;
  userId: string;
  facilityId: string;
  facilityName: string;
  email: string;
  phone: string;
  cchnNumber: string;
}

interface CrawledDataset {
  metadata: {
    generatedAt: string;
    sources: string[];
    totalFacilities: number;
    totalDoctors: number;
  };
  facilities: CrawledFacility[];
  doctors: CrawledDoctor[];
}

const prisma = new PrismaClient();

async function main() {
  const isConfirm = process.argv.includes('--confirm');
  const dataPath = path.resolve(
    __dirname,
    '../data/normalized/real-crawled-dataset.json',
  );

  if (!fs.existsSync(dataPath)) {
    throw new Error(`Không tìm thấy file dữ liệu đã cào tại: ${dataPath}`);
  }

  const dataset: CrawledDataset = JSON.parse(
    fs.readFileSync(dataPath, 'utf-8'),
  );

  console.log(
    `[DATASET] Sẵn sàng ${dataset.facilities.length} cơ sở y tế & ${dataset.doctors.length} bác sĩ thật từ: ${dataset.metadata.sources.join(', ')}`,
  );

  if (!isConfirm) {
    console.log(
      '\n[DRY-RUN] Chưa thực thi thay đổi DB. Để dọn sạch dữ liệu cũ/DEMO và nạp dữ liệu thật, hãy chạy lại với cờ: --confirm',
    );
    return;
  }

  const defaultPasswordHash = await hash('FamidocReal@2026', 10);
  const now = new Date();
  const nextYear = new Date(now);
  nextYear.setUTCFullYear(nextYear.getUTCFullYear() + 1);

  await prisma.$transaction(
    async (tx) => {
      console.log('1. Dọn dẹp tận gốc dữ liệu nghiệp vụ/DEMO/rác cũ (giữ nguyên danh mục chuẩn & ADMIN)...');

      // Dùng TRUNCATE trong 1 lệnh cho các bảng nghiệp vụ/test để vượt trigger row-level immutability,
      // không dùng CASCADE để đảm bảo không chạm nhầm các bảng danh mục chuẩn & cấu hình.
      await tx.$executeRawUnsafe(`
        TRUNCATE TABLE
          "encounter_participants",
          "encounter_reschedule_requests",
          "telehealth_messages",
          "telehealth_consult_notes",
          "telehealth_sessions",
          "vital_signs",
          "prescription_details",
          "prescriptions",
          "clinical_emr_diagnoses",
          "clinical_emr",
          "referral_orders",
          "home_medications",
          "encounters",
          "patient_allergies",
          "patient_chronic_conditions",
          "patient_documents",
          "doctor_reviews",
          "doctor_slot_bookings",
          "doctor_continuity_incidents",
          "doctor_quota_proposals",
          "doctor_treated_cases",
          "matching_queue_requests",
          "matching_sessions",
          "care_read_cursors",
          "care_messages",
          "care_conversations",
          "complaint_messages",
          "complaints",
          "support_messages",
          "support_cases",
          "technical_issue_reports",
          "contract_addenda",
          "contract_documenso_signers",
          "contract_members",
          "contract_refund_requests",
          "contract_signatures",
          "contract_signing_notices",
          "payment_transactions",
          "invoices",
          "facility_settlement_items",
          "facility_settlements",
          "medical_contracts",
          "patients",
          "family_units",
          "doctor_specialties",
          "doctor_credentials",
          "doctors",
          "b2b_staffing_contracts",
          "healthcare_facilities",
          "auth_sessions",
          "notifications",
          "audit_logs",
          "otp_challenges",
          "profile_revision_requests"
        RESTART IDENTITY;
      `);

      // Giữ lại tài khoản ADMIN, xóa các user HEALTHCARE_FACILITY / DOCTOR / FAMILY_REP cũ
      await tx.user.deleteMany({
        where: { role: { not: UserRole.ADMIN } },
      });

      // Xóa gói thử nghiệm lẫn trong service_packages, giữ nguyên các gói chuẩn
      await tx.servicePackage.deleteMany({
        where: { packageCode: 'PKG_20261204_B4CCA2' },
      });

      console.log('2. Nạp danh mục lookup từ DB chuẩn...');
      const [facilityTiers, clinicalTiers, degrees, academicTitles, specialties] =
        await Promise.all([
          tx.facilityTierCatalog.findMany({ select: { id: true, code: true, pricingTier: true } }),
          tx.doctorClinicalTierCatalog.findMany({ select: { id: true, code: true } }),
          tx.doctorDegreeCatalog.findMany({ select: { id: true, code: true } }),
          tx.doctorAcademicTitleCatalog.findMany({ select: { id: true, code: true } }),
          tx.medicalSpecialty.findMany({ select: { id: true, code: true } }),
        ]);

      const tierByCode = new Map(facilityTiers.map((t) => [t.code, t]));
      const clinicalTierByCode = new Map(clinicalTiers.map((t) => [t.code, t.id]));
      const degreeByCode = new Map(degrees.map((d) => [d.code, d.id]));
      const titleByCode = new Map(academicTitles.map((a) => [a.code, a.id]));
      const specialtyByCode = new Map(specialties.map((s) => [s.code, s.id]));

      console.log(`3. Nạp ${dataset.facilities.length} Cơ sở Y tế thật...`);
      for (const [idx, fac] of dataset.facilities.entries()) {
        await tx.user.create({
          data: {
            id: fac.userId,
            email: fac.email,
            // users.phone là UNIQUE nên mỗi tài khoản quản trị cơ sở dùng 1 số riêng; hotline công khai thật lưu ở healthcare_facilities.hotline
            phone: `+84902000${String(idx + 1).padStart(3, '0')}`,
            fullName: `Quản trị - ${fac.facilityName}`,
            avatarUrl: fac.avatarUrl || null,
            passwordHash: defaultPasswordHash,
            role: UserRole.HEALTHCARE_FACILITY,
            status: UserStatus.ACTIVE,
          },
        });

        const tier = tierByCode.get(fac.facilityTierCode) ?? tierByCode.get('CLINIC_PREMIUM');
        if (!tier) {
          throw new Error(`Không tìm thấy facilityTierCode: ${fac.facilityTierCode}`);
        }

        await tx.healthcareFacility.create({
          data: {
            id: fac.id,
            userId: fac.userId,
            facilityName: fac.facilityName,
            licenseNumber: fac.licenseNumber,
            taxCode: fac.taxCode,
            address: fac.address,
            hotline: fac.hotline,
            bankName: 'Ngân hàng TMCP Ngoại thương Việt Nam (Vietcombank)',
            bankAccountNumber: `007100${String(idx + 1).padStart(6, '0')}`,
            bankAccountHolder: fac.facilityName.toUpperCase(),
            verificationStatus: FacilityVerificationStatus.ACTIVE,
            facilityTierId: tier.id,
            facilityTier: tier.pricingTier,
          },
        });

        await tx.b2bStaffingContract.create({
          data: {
            contractCode: `B2B-REAL-${String(idx + 1).padStart(3, '0')}`,
            facilityId: fac.id,
            platformCommissionRate: 15,
            facilityRevenueRate: 85,
            startDate: now,
            endDate: nextYear,
            status: B2bContractStatus.ACTIVE,
          },
        });
      }

      console.log(`4. Nạp ${dataset.doctors.length} Bác sĩ thật...`);
      for (const doc of dataset.doctors) {
        await tx.user.create({
          data: {
            id: doc.userId,
            email: doc.email,
            phone: doc.phone,
            fullName: doc.doctorName,
            avatarUrl: doc.avatarUrl || null,
            passwordHash: defaultPasswordHash,
            role: UserRole.DOCTOR,
            status: UserStatus.ACTIVE,
          },
        });

        const clinicalTierEnum = doc.clinicalTier as DoctorClinicalTier;
        await tx.doctor.create({
          data: {
            id: doc.id,
            userId: doc.userId,
            facilityId: doc.facilityId,
            doctorName: doc.doctorName,
            specialty: doc.specialty,
            academicTitle: doc.academicTitleLabel,
            doctorDegree: doc.degreeCode ? (doc.degreeCode as DoctorDegree) : null,
            experienceYears: doc.experienceYears,
            clinicalTier: clinicalTierEnum,
            clinicalTierId: clinicalTierByCode.get(doc.clinicalTier) ?? null,
            degreeId: doc.degreeCode ? (degreeByCode.get(doc.degreeCode) ?? null) : null,
            academicTitleId: doc.academicTitleCode ? (titleByCode.get(doc.academicTitleCode) ?? null) : null,
            bio: doc.bio,
            ratingAvg: 5.0,
            totalReviews: 0,
            activePanelCount: 0,
            maxPanelCapacity: 5,
            onboardingStatus: DoctorOnboardingStatus.ACTIVE,
          },
        });

        await tx.doctorCredential.create({
          data: {
            doctorId: doc.id,
            credentialType: DoctorCredentialType.PRACTICE_LICENSE_CCHN,
            certificateNumber: doc.cchnNumber,
            issueDate: new Date('2018-01-01T00:00:00Z'),
            issuingAuthority: 'Bộ Y tế Việt Nam',
            fileUrl: doc.sourceUrl,
            facilityVerified: true,
            platformApproved: true,
          },
        });

        const specialtyAlias: Record<string, string> = {
          MUSCULOSKELETAL: 'RHEUMATOLOGY',
          RESPIRATORY: 'PULMONOLOGY',
          GASTROENTEROLOGY: 'INTERNAL_MEDICINE',
          NEUROLOGY: 'INTERNAL_MEDICINE',
          NUTRITION: 'INTERNAL_MEDICINE',
        };
        const mappedCodes = Array.from(
          new Set(
            doc.specialtyCodes.map((c) => specialtyAlias[c] ?? c),
          ),
        );
        for (const [sIdx, sCode] of mappedCodes.entries()) {
          const specialtyId = specialtyByCode.get(sCode) ?? specialtyByCode.get('INTERNAL_MEDICINE');
          if (!specialtyId) continue;
          await tx.doctorSpecialty.create({
            data: {
              doctorId: doc.id,
              specialtyId,
              isPrimary: sIdx === 0,
            },
          });
        }
      }

      console.log('✓ Hoàn tất dọn dẹp và nạp dữ liệu thật chuẩn hóa!');
    },
    { maxWait: 30000, timeout: 120000 },
  );
}

main()
  .catch((err) => {
    console.error('Lỗi khi chạy cleanup-and-seed-real:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
