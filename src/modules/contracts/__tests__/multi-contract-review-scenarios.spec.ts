import { ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  EncounterCategory,
  EncounterStatus,
  EncounterType,
} from '@prisma/client';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import { CarePackagesServiceImpl } from '../../care-packages/services/impl/care-packages.service.impl';
import { QuotaPeriod } from '../../care-packages/entities/care-package.entity';
import { InMemoryCarePackagesRepository } from '../../care-packages/repositories/impl/in-memory-care-packages.repository';
import { DoctorFamiliesService } from '../../doctors/services/doctor-families.service';
import { AutoScheduleFirstVisitService } from '../../encounters/services/impl/auto-schedule-first-visit.service';
import { EncountersServiceImpl } from '../../encounters/services/impl/encounters.service.impl';
import { MedicalBooksService } from '../../encounters/services/medical-books.service';
import { PrescriptionsService } from '../../encounters/services/prescriptions.service';
import { PatientsRepositoryImpl } from '../../patients/repositories/impl/patients.repository.impl';
import { BillingContractStatus } from '../../payments/entities/payment.entity';
import { PaymentsClock } from '../../payments/payments.clock';
import { PaymentsConfig } from '../../payments/payments.config';
import { InMemoryPaymentsRepository } from '../../payments/repositories/impl/in-memory-payments.repository';
import { PaymentTestService } from '../../payments/__tests__/payment-test-fixture';
import { SlotLedgerService } from '../../scheduling/slot-ledger.service';
import { activateAddendumRights } from '../activation/activate-addendum';
import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';

const familyRep = {
  id: 'u-rep',
  role: 'FAMILY_REP' as const,
  familyUnitId: 'fam-1',
  email: 'minh@example.com',
  fullName: 'Nguyễn Minh',
};

const doctorAActor = {
  id: 'u-doc-a',
  role: 'DOCTOR' as const,
  familyUnitId: null,
};

const doctorBActor = {
  id: 'u-doc-b',
  role: 'DOCTOR' as const,
  familyUnitId: null,
};

const mockPackage = {
  id: 'pkg-std-12',
  packageCode: 'FAM-STD-12',
  packageName: 'Gói Chăm sóc Gia đình 12 tháng',
  lineageCode: 'FAM-STD',
  version: 1,
  description: 'Gói chuẩn 12 tháng',
  durationMonths: 12,
  basePrice: 12_000_000,
  includedMembers: 2,
  maxMembers: 6,
  additionalMemberMonthlyPrice: 200_000,
  quotaPeriod: 'PER_TERM',
  videoQuotaPolicy: 'FIXED',
  periodicVisitsQuota: 12,
  telehealthQuota: 24,
  homeVisitUnitPrice: 500_000,
  status: 'ACTIVE',
  deletedAt: null,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  publishedAt: new Date('2026-01-01'),
};

const mockFacility = {
  id: 'fac-1',
  facilityName: 'Phòng khám Gia đình TP.HCM',
  licenseNumber: 'GP-001',
  address: '123 Lê Lợi, Q.1, TP.HCM',
  hotline: '02812345678',
  verificationStatus: 'ACTIVE',
  userId: 'u-fac',
};

const mockDoctorA = {
  id: 'doc-a',
  facilityId: 'fac-1',
  doctorName: 'BS. Nguyễn Nội Tổng Quát',
  onboardingStatus: 'ACTIVE',
  acceptingNewContracts: true,
  maxPanelCapacity: 5,
  userId: 'u-doc-a',
  user: {
    id: 'u-doc-a',
    fullName: 'BS. Nguyễn Nội Tổng Quát',
    email: 'doca@example.com',
    phone: '0901000111',
  },
};

const mockDoctorB = {
  id: 'doc-b',
  facilityId: 'fac-1',
  doctorName: 'BS. Trần Lão Khoa',
  onboardingStatus: 'ACTIVE',
  acceptingNewContracts: true,
  maxPanelCapacity: 5,
  userId: 'u-doc-b',
  user: {
    id: 'u-doc-b',
    fullName: 'BS. Trần Lão Khoa',
    email: 'docb@example.com',
    phone: '0902000222',
  },
};

function makePatient(
  id: string,
  fullName: string,
  relationshipToHead: string,
) {
  return {
    id,
    familyId: 'fam-1',
    fullName,
    dateOfBirth: new Date('1960-05-01'),
    gender: 'MALE',
    relationshipToHead,
    status: 'ACTIVE',
    chronicDiseases: 'Tăng huyết áp',
    allergies: [],
    chronicConditions: [],
    documents: [],
  };
}

const familyPatients = [
  makePatient('p-self', 'Nguyễn Minh', 'SELF'),
  makePatient('p-spouse', 'Lê Thị Vợ', 'SPOUSE'),
  makePatient('p-father', 'Nguyễn Văn Bố', 'FATHER'),
  makePatient('p-mother', 'Trần Thị Mẹ', 'MOTHER'),
  makePatient('p-uncle', 'Nguyễn Văn Chú', 'OTHER'),
];

async function createPaymentHarness() {
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    PAYMENTS_MODE: process.env.PAYMENTS_MODE,
    PAYMENTS_EXPECTED_ACCOUNT: process.env.PAYMENTS_EXPECTED_ACCOUNT,
    PAYMENTS_EXPECTED_GATEWAY: process.env.PAYMENTS_EXPECTED_GATEWAY,
    PAYMENT_REQUEST_TTL_MINUTES: process.env.PAYMENT_REQUEST_TTL_MINUTES,
  };
  process.env.NODE_ENV = 'development';
  process.env.PAYMENTS_MODE = 'simulation';
  process.env.PAYMENTS_EXPECTED_ACCOUNT = '0000000000';
  process.env.PAYMENTS_EXPECTED_GATEWAY = 'TEST_BANK';
  process.env.PAYMENT_REQUEST_TTL_MINUTES = '15';

  const now = new Date('2026-12-06T03:00:00.000Z');
  const clock = new PaymentsClock();
  clock.now = () => new Date(now);
  const repository = new InMemoryPaymentsRepository();
  const packages = new CarePackagesServiceImpl(
    new InMemoryCarePackagesRepository(),
  );
  const paymentService = new PaymentTestService(
    repository,
    packages,
    new PaymentsConfig(),
    clock,
  );
  const pkg = await packages.create({
    code: 'CARE-GROUP-12',
    name: 'Gói Chăm sóc Gia đình 12 tháng',
    description: 'Gói kiểm thử đa hợp đồng',
    durationMonths: 12,
    priceVnd: 12_000_000,
    includedMembers: 2,
    maxMembers: 6,
    additionalMemberMonthlyPriceVnd: 200_000,
    quotaPeriod: QuotaPeriod.PER_TERM,
    quotas: { videoConsultations: 12, homeVisits: 12 },
  } as any);

  const restore = () => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };

  return { paymentService, repository, packageId: pkg.id, now, restore };
}

function bankDate(date: Date): string {
  return new Date(date.getTime() + 7 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
}

function buildInitiationHarness(opts: {
  familyHomeAddress: string;
  doctor: typeof mockDoctorA;
  openContracts: Array<{
    id: string;
    contractNumber: string;
    contractStatus: string;
    careGroupName: string | null;
    upgradedFromId: string | null;
    members: Array<{ patientId: string; fullName?: string | null }>;
  }>;
  maxOpenContracts?: number;
}) {
  const createMedicalContract = jest
    .fn()
    .mockImplementation(async (data: any) => ({
      id: `ctr-${opts.openContracts.length + 1}`,
      ...data,
    }));
  const createContractMembers = jest.fn().mockResolvedValue(undefined);
  const updateFamilyHomeAddress = jest.fn().mockResolvedValue(undefined);

  const session = {
    findFamilyByRepresentativeUserId: jest.fn().mockResolvedValue({
      id: 'fam-1',
      status: 'ACTIVE',
      homeAddress: opts.familyHomeAddress,
      emergencyPhone: '0901234567',
      representativeUser: {
        id: 'u-rep',
        fullName: 'Nguyễn Minh',
        email: 'minh@example.com',
        phone: '0901234567',
      },
    }),
    findFamilyById: jest.fn().mockResolvedValue({
      id: 'fam-1',
      status: 'ACTIVE',
      homeAddress: opts.familyHomeAddress,
      emergencyPhone: '0901234567',
      representativeUser: {
        id: 'u-rep',
        fullName: 'Nguyễn Minh',
        email: 'minh@example.com',
        phone: '0901234567',
      },
    }),
    findPackage: jest.fn().mockResolvedValue(mockPackage),
    lockDoctorAndCountActiveAndHeld: jest
      .fn()
      .mockResolvedValue({ doctor: opts.doctor, activeAndHeldCount: 1 }),
    findFacilityById: jest.fn().mockResolvedValue(mockFacility),
    findActiveStaffingContract: jest
      .fn()
      .mockResolvedValue({ id: 'staff-1', status: 'ACTIVE' }),
    findPatientsByIdsAndFamilyId: jest
      .fn()
      .mockImplementation(async (ids: string[]) =>
        familyPatients
          .filter((p) => ids.includes(p.id))
          .map((p) => ({
            id: p.id,
            fullName: p.fullName,
            relationshipToHead: p.relationshipToHead,
          })),
      ),
    findPatientsWithClinicalProfile: jest
      .fn()
      .mockImplementation(async (ids: string[]) =>
        familyPatients.filter((p) => ids.includes(p.id)),
      ),
    findOpenContractsWithMembersForFamily: jest
      .fn()
      .mockResolvedValue(opts.openContracts),
    getMaxOpenContractsPerFamily: jest
      .fn()
      .mockResolvedValue(opts.maxOpenContracts ?? 3),
    createMedicalContract,
    createContractMembers,
    updateFamilyHomeAddress,
    recordChange: jest.fn().mockResolvedValue(undefined),
  };

  const service = new ContractsServiceImpl({
    transaction: jest.fn().mockImplementation(async (cb) => cb(session as any)),
  } as any);

  return {
    service,
    session,
    createMedicalContract,
    createContractMembers,
    updateFamilyHomeAddress,
  };
}

describe('Multi-Contract Family Care Groups — 7 Mandatory Pre-Review Scenarios (Task 8.2)', () => {
  it('Kịch bản 1: 1 tài khoản tạo Gói 1 (gia đình nhỏ có SELF, BS A, địa chỉ 1) + Gói 2 (bố mẹ không có SELF, BS B, địa chỉ 2, SĐT liên hệ riêng) và cùng kích hoạt ACTIVE song song', async () => {
    const address1 = '10 Nguyễn Thị Thập, Quận 7, TP.HCM';
    const address2 = '45 Nguyễn Đình Chiểu, Quận 3, TP.HCM';

    // Bước 1A: Khởi tạo Gói 1 (có SELF + SPOUSE, BS A)
    const h1 = buildInitiationHarness({
      familyHomeAddress: '',
      doctor: mockDoctorA,
      openContracts: [],
    });
    const c1 = await h1.service.createInitialMedicalContract(familyRep as any, {
      packageId: 'pkg-std-12',
      doctorId: 'doc-a',
      memberCount: 2,
      patientIds: ['p-self', 'p-spouse'],
      memberHealthDeclarations: [
        { patientId: 'p-self', noKnownAllergies: true },
        { patientId: 'p-spouse', noKnownAllergies: true },
      ],
      homeVisitAddress: address1,
      careGroupName: 'Gia đình nhỏ Q.7',
    });

    expect(c1.isProxyRegistration).toBe(false);
    expect(h1.createMedicalContract).toHaveBeenCalledWith(
      expect.objectContaining({
        careGroupName: 'Gia đình nhỏ Q.7',
        isProxyRegistration: false,
        homeVisitAddress: address1,
      }),
    );
    expect(h1.createContractMembers).toHaveBeenCalledWith('ctr-1', [
      'p-self',
      'p-spouse',
    ]);
    expect(h1.updateFamilyHomeAddress).toHaveBeenCalledWith('fam-1', address1);

    // Bước 1B: Khởi tạo Gói 2 (chỉ FATHER + MOTHER, không có SELF, BS B, địa chỉ 2, đầu mối tại điểm khám riêng)
    const h2 = buildInitiationHarness({
      familyHomeAddress: address1,
      doctor: mockDoctorB,
      openContracts: [
        {
          id: 'ctr-1',
          contractNumber: 'MC-Q7-01',
          contractStatus: 'ACTIVE',
          careGroupName: 'Gia đình nhỏ Q.7',
          upgradedFromId: null,
          members: [
            { patientId: 'p-self', fullName: 'Nguyễn Minh' },
            { patientId: 'p-spouse', fullName: 'Lê Thị Vợ' },
          ],
        },
      ],
    });
    const c2 = await h2.service.createInitialMedicalContract(familyRep as any, {
      packageId: 'pkg-std-12',
      doctorId: 'doc-b',
      memberCount: 2,
      patientIds: ['p-father', 'p-mother'],
      memberHealthDeclarations: [
        { patientId: 'p-father', noKnownAllergies: true },
        { patientId: 'p-mother', noKnownAllergies: true },
      ],
      homeVisitAddress: address2,
      careGroupName: 'Bố mẹ Q.3',
      onSiteContactName: 'Nguyễn Văn Bố',
      onSiteContactPhone: '0909888777',
      onSiteContactRelation: 'Bố',
    });

    expect(c2.isProxyRegistration).toBe(true);
    expect(h2.createMedicalContract).toHaveBeenCalledWith(
      expect.objectContaining({
        careGroupName: 'Bố mẹ Q.3',
        isProxyRegistration: true,
        homeVisitAddress: address2,
        onSiteContactName: 'Nguyễn Văn Bố',
        onSiteContactPhone: '0909888777',
        onSiteContactRelation: 'Bố',
      }),
    );
    expect(h2.createContractMembers).toHaveBeenCalledWith('ctr-2', [
      'p-father',
      'p-mother',
    ]);
    // Đăng ký hộ tuyệt đối KHÔNG ghi đè familyUnit.homeAddress
    expect(h2.updateFamilyHomeAddress).not.toHaveBeenCalled();

    // Bước 1C: Thanh toán & kích hoạt song song CẢ 2 hợp đồng lên ACTIVE trên cùng 1 familyId
    const pay = await createPaymentHarness();
    try {
      const sharedFamilyId = randomUUID();
      const readyReq = (doctorId: string) => ({
        familySigned: true,
        adminSigned: true,
        facilitySigned: true,
        doctorSigned: true,
        facilityId: randomUUID(),
        doctorId,
        doctorVerified: true,
        panelCapacityAvailable: true,
      });

      const billingC1 = await pay.paymentService.createDemoContract({
        familyId: sharedFamilyId,
        packageId: pay.packageId,
        memberCount: 2,
      });
      await pay.paymentService.updateDemoRequirements(
        billingC1.id,
        readyReq(randomUUID()),
      );
      const req1 = await pay.paymentService.createVietQRPayment(billingC1.id);
      await pay.paymentService.handleVietQRWebhook({
        id: 1001,
        gateway: 'TEST_BANK',
        transactionDate: bankDate(pay.now),
        accountNumber: '0000000000',
        code: req1.paymentCode,
        content: req1.transferContent ?? req1.paymentCode,
        transferType: 'in',
        transferAmount: req1.amountVnd,
        referenceCode: 'REF-C1',
      });

      const billingC2 = await pay.paymentService.createDemoContract({
        familyId: sharedFamilyId,
        packageId: pay.packageId,
        memberCount: 2,
      });
      await pay.paymentService.updateDemoRequirements(
        billingC2.id,
        readyReq(randomUUID()),
      );
      const req2 = await pay.paymentService.createVietQRPayment(billingC2.id);
      await pay.paymentService.handleVietQRWebhook({
        id: 1002,
        gateway: 'TEST_BANK',
        transactionDate: bankDate(pay.now),
        accountNumber: '0000000000',
        code: req2.paymentCode,
        content: req2.transferContent ?? req2.paymentCode,
        transferType: 'in',
        transferAmount: req2.amountVnd,
        referenceCode: 'REF-C2',
      });

      const state1 = await pay.paymentService.getContract(billingC1.id);
      const state2 = await pay.paymentService.getContract(billingC2.id);
      expect(state1.status).toBe(BillingContractStatus.ACTIVE);
      expect(state2.status).toBe(BillingContractStatus.ACTIVE);
    } finally {
      pay.restore();
    }
  });

  it('Kịch bản 2: Mở chi tiết buổi khám, lập lịch tự động và điểm danh Gói 2 KHÔNG tự chèn SELF và giữ đúng địa chỉ/SĐT đầu mối Gói 2', async () => {
    // 2A: AutoScheduleFirstVisitService.resolveContractParticipantIds chỉ lấy đúng contract.members (không chèn SELF)
    const autoSchedule = new AutoScheduleFirstVisitService(
      {} as any,
      {} as any,
    );
    const participants = (autoSchedule as any).resolveContractParticipantIds({
      id: 'ctr-2',
      familyId: 'fam-1',
      members: [{ patientId: 'p-father' }, { patientId: 'p-mother' }],
    });
    expect(participants).toEqual(['p-father', 'p-mother']);
    expect(participants).not.toContain('p-self');

    // 2B: getEncounterDetail trên Gói 2 trả đúng thành viên Gói 2 + homeVisitAddress & onSiteContactPhone của Gói 2
    const encounter2 = {
      id: 'enc-c2-1',
      contractId: 'ctr-2',
      doctorId: 'doc-b',
      encounterType: EncounterType.HOME_VISIT,
      category: EncounterCategory.PERIODIC_ROUTINE,
      encounterStatus: EncounterStatus.CONFIRMED,
      scheduledDate: new Date('2026-12-20T00:00:00.000Z'),
      scheduledTime: new Date('1970-01-01T08:30:00.000Z'),
      slotWindow: 'MORNING',
      participants: [
        {
          patientId: 'p-father',
          attendanceStatus: 'PLANNED',
          patient: familyPatients[2],
        },
        {
          patientId: 'p-mother',
          attendanceStatus: 'PLANNED',
          patient: familyPatients[3],
        },
      ],
      contract: {
        id: 'ctr-2',
        contractNumber: 'MC-Q3-02',
        careGroupName: 'Bố mẹ Q.3',
        isProxyRegistration: true,
        homeVisitAddress: '45 Nguyễn Đình Chiểu, Quận 3, TP.HCM',
        onSiteContactName: 'Nguyễn Văn Bố',
        onSiteContactPhone: '0909888777',
        onSiteContactRelation: 'Bố',
        facilityId: 'fac-1',
        familyUnit: {
          id: 'fam-1',
          representativeUserId: 'u-rep',
          homeAddress: '10 Nguyễn Thị Thập, Quận 7, TP.HCM',
        },
      },
      doctor: mockDoctorB,
    };

    const mockSession: any = {
      findEncounter: jest.fn().mockResolvedValue(encounter2),
      findDoctorByUserId: jest.fn().mockResolvedValue(mockDoctorB),
    };
    const encService = new EncountersServiceImpl({
      transaction: jest.fn().mockImplementation(async (cb) => cb(mockSession)),
    } as any);

    const detail = await encService.getEncounterDetail(
      doctorBActor as any,
      'enc-c2-1',
    );
    expect(detail.participants.map((p: any) => p.patientId)).toEqual([
      'p-father',
      'p-mother',
    ]);
    expect(detail.participants.map((p: any) => p.patientId)).not.toContain(
      'p-self',
    );
    expect(detail.contract.homeVisitAddress).toBe(
      '45 Nguyễn Đình Chiểu, Quận 3, TP.HCM',
    );
    expect(detail.contract.onSiteContactPhone).toBe('0909888777');
    expect(detail.contract.careGroupName).toBe('Bố mẹ Q.3');

    // 2C: Điểm danh saveHomeEnvironment trên Gói 2 chỉ xác nhận p-father & p-mother, không có p-self
    const upsertParticipant = jest.fn().mockResolvedValue({});
    const txBooks: any = {
      encounter: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'enc-c2-1',
          contractId: 'ctr-2',
          encounterType: 'HOME_VISIT',
          encounterStatus: 'ARRIVED',
          familyConfirmedArrivalAt: new Date(),
          contract: { familyId: 'fam-1' },
        }),
      },
      encounterHomeEnvironment: {
        upsert: jest.fn().mockResolvedValue({ id: 'env-c2-1' }),
      },
      patient: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'p-father' }, { id: 'p-mother' }]),
      },
      encounterParticipant: {
        findMany: jest.fn().mockResolvedValue([
          { patientId: 'p-father', attendanceStatus: 'PRESENT' },
          { patientId: 'p-mother', attendanceStatus: 'PRESENT' },
        ]),
        upsert: upsertParticipant,
      },
    };
    const medicalBooks = new MedicalBooksService(
      { $transaction: jest.fn((cb: any) => cb(txBooks)) } as any,
      {} as any,
    );

    await medicalBooks.saveHomeEnvironment(doctorBActor as any, 'enc-c2-1', {
      participants: [
        { patientId: 'p-father', attendanceStatus: 'PRESENT' },
        { patientId: 'p-mother', attendanceStatus: 'PRESENT' },
      ],
    } as any);

    expect(upsertParticipant).toHaveBeenCalledTimes(2);
    const calledIds = upsertParticipant.mock.calls.map(
      (call) => call[0].where.encounterId_patientId.patientId,
    );
    expect(calledIds).toEqual(['p-father', 'p-mother']);
    expect(calledIds).not.toContain('p-self');
  });

  it('Kịch bản 3: Cách ly PHI nghiêm ngặt (403/404) giữa BS A (Gói 1) và BS B (Gói 2)', async () => {
    // 3A: PatientsRepositoryImpl.hasContractAccessToFamily chặn BS A đọc hồ sơ bệnh nhân chỉ thuộc Gói 2
    const findFirstContract = jest.fn().mockImplementation(async (args: any) => {
      const pid = args.where?.members?.some?.patientId;
      const docUserId = args.where?.doctor?.userId;
      if (docUserId === 'u-doc-a' && pid === 'p-self') {
        return { id: 'ctr-1' };
      }
      return null;
    });
    const patientsRepo = new PatientsRepositoryImpl({
      medicalContract: { findFirst: findFirstContract },
      doctorContinuityIncident: { findFirst: jest.fn().mockResolvedValue(null) },
    } as any);

    await expect(
      patientsRepo.hasContractAccessToFamily('fam-1', doctorAActor, 'p-self'),
    ).resolves.toBe(true);
    await expect(
      patientsRepo.hasContractAccessToFamily('fam-1', doctorAActor, 'p-father'),
    ).resolves.toBe(false);

    // 3B: BS A không thể điểm danh p-father trong buổi khám Gói 1 (404 NotFoundException)
    const txBooks: any = {
      encounter: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'enc-c1-1',
          contractId: 'ctr-1',
          encounterType: 'HOME_VISIT',
          encounterStatus: 'ARRIVED',
          familyConfirmedArrivalAt: new Date(),
          contract: { familyId: 'fam-1' },
        }),
      },
      encounterHomeEnvironment: {
        upsert: jest.fn().mockResolvedValue({ id: 'env-1' }),
      },
      patient: { findMany: jest.fn().mockResolvedValue([]) },
      encounterParticipant: { findMany: jest.fn(), upsert: jest.fn() },
    };
    const medicalBooks = new MedicalBooksService(
      { $transaction: jest.fn((cb: any) => cb(txBooks)) } as any,
      {} as any,
    );
    await expect(
      medicalBooks.saveHomeEnvironment(doctorAActor as any, 'enc-c1-1', {
        participants: [{ patientId: 'p-father', attendanceStatus: 'PRESENT' }],
      } as any),
    ).rejects.toThrow(NotFoundException);

    // 3C: BS A không thể sửa nhân khẩu / kê đơn cho p-father trong buổi khám Gói 1 (BaseApiException 403/404)
    const txRx: any = {
      encounter: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'enc-c1-1',
          encounterType: 'HOME_VISIT',
          encounterStatus: 'ARRIVED',
          familyConfirmedArrivalAt: new Date(),
          scheduledDate: new Date(),
          scheduledTime: new Date(),
          participants: [],
          doctor: mockDoctorA,
          contract: {
            id: 'ctr-1',
            familyId: 'fam-1',
            members: [{ patientId: 'p-self' }, { patientId: 'p-spouse' }],
            familyUnit: {
              representativeUser: {
                id: 'u-rep',
                fullName: 'Nguyễn Minh',
                role: 'FAMILY_REP',
                status: 'ACTIVE',
              },
            },
          },
          clinicalEmrs: [],
        }),
      },
      patient: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const rxService = new PrescriptionsService(
      { $transaction: jest.fn((cb: any) => cb(txRx)) } as any,
      {} as any,
      {} as any,
    );
    await expect(
      rxService.updateVisitPatientProfile(
        doctorAActor as any,
        'enc-c1-1',
        'p-father',
        { fullName: 'Bố Bị Sửa Chéo' } as any,
      ),
    ).rejects.toThrow(BaseApiException);
  });

  it('Kịch bản 4: Chặn trùng patientId giữa 2 hợp đồng đang mở và chặn vượt trần 3 hợp đồng đang mở/ACTIVE', async () => {
    // 4A: Trùng patientId 'p-father' đang thuộc Gói 2 -> ConflictException
    const hDup = buildInitiationHarness({
      familyHomeAddress: '10 Nguyễn Thị Thập, Q.7',
      doctor: mockDoctorA,
      openContracts: [
        {
          id: 'ctr-2',
          contractNumber: 'MC-Q3-02',
          contractStatus: 'ACTIVE',
          careGroupName: 'Bố mẹ Q.3',
          upgradedFromId: null,
          members: [
            { patientId: 'p-father', fullName: 'Nguyễn Văn Bố' },
            { patientId: 'p-mother', fullName: 'Trần Thị Mẹ' },
          ],
        },
      ],
    });
    await expect(
      hDup.service.createInitialMedicalContract(familyRep as any, {
        packageId: 'pkg-std-12',
        doctorId: 'doc-a',
        memberCount: 1,
        patientIds: ['p-father'],
        memberHealthDeclarations: [
          { patientId: 'p-father', noKnownAllergies: true },
        ],
        homeVisitAddress: '10 Nguyễn Thị Thập, Q.7',
        careGroupName: 'Gói trùng thành viên',
      }),
    ).rejects.toThrow(ConflictException);

    // 4B: Đã có 3 hợp đồng đang mở -> tạo hợp đồng thứ 4 bị chặn ở bước khởi tạo
    const hCap = buildInitiationHarness({
      familyHomeAddress: '10 Nguyễn Thị Thập, Q.7',
      doctor: mockDoctorA,
      maxOpenContracts: 3,
      openContracts: [
        {
          id: 'ctr-1',
          contractNumber: 'MC-1',
          contractStatus: 'ACTIVE',
          careGroupName: 'Nhóm 1',
          upgradedFromId: null,
          members: [{ patientId: 'p-self', fullName: 'Minh' }],
        },
        {
          id: 'ctr-2',
          contractNumber: 'MC-2',
          contractStatus: 'ACTIVE',
          careGroupName: 'Nhóm 2',
          upgradedFromId: null,
          members: [{ patientId: 'p-father', fullName: 'Bố' }],
        },
        {
          id: 'ctr-3',
          contractNumber: 'MC-3',
          contractStatus: 'PENDING_PAYMENT',
          careGroupName: 'Nhóm 3',
          upgradedFromId: null,
          members: [{ patientId: 'p-mother', fullName: 'Mẹ' }],
        },
      ],
    });
    await expect(
      hCap.service.createInitialMedicalContract(familyRep as any, {
        packageId: 'pkg-std-12',
        doctorId: 'doc-a',
        memberCount: 1,
        patientIds: ['p-uncle'],
        memberHealthDeclarations: [
          { patientId: 'p-uncle', noKnownAllergies: true },
        ],
        homeVisitAddress: '99 Trần Hưng Đạo, Q.5',
        careGroupName: 'Nhóm thứ 4 vượt trần',
      }),
    ).rejects.toThrow(ConflictException);

    // 4C: Lớp thanh toán cũng chặn kích hoạt / tạo hóa đơn hợp đồng ACTIVE thứ 4
    const pay = await createPaymentHarness();
    try {
      const sharedFamilyId = randomUUID();
      for (let i = 1; i <= 3; i++) {
        const c = await pay.paymentService.createDemoContract({
          familyId: sharedFamilyId,
          packageId: pay.packageId,
          memberCount: 2,
        });
        await pay.paymentService.updateDemoRequirements(c.id, {
          familySigned: true,
          adminSigned: true,
          facilitySigned: true,
          doctorSigned: true,
          facilityId: randomUUID(),
          doctorId: randomUUID(),
          doctorVerified: true,
          panelCapacityAvailable: true,
        });
        const pr = await pay.paymentService.createVietQRPayment(c.id);
        await pay.paymentService.handleVietQRWebhook({
          id: 2000 + i,
          gateway: 'TEST_BANK',
          transactionDate: bankDate(pay.now),
          accountNumber: '0000000000',
          code: pr.paymentCode,
          content: pr.transferContent ?? pr.paymentCode,
          transferType: 'in',
          transferAmount: pr.amountVnd,
          referenceCode: `REF-CAP-${i}`,
        });
      }

      const c4 = await pay.paymentService.createDemoContract({
        familyId: sharedFamilyId,
        packageId: pay.packageId,
        memberCount: 2,
      });
      await pay.paymentService.updateDemoRequirements(c4.id, {
        familySigned: true,
        adminSigned: true,
        facilitySigned: true,
        doctorSigned: true,
        facilityId: randomUUID(),
        doctorId: randomUUID(),
        doctorVerified: true,
        panelCapacityAvailable: true,
      });
      await expect(
        pay.paymentService.createVietQRPayment(c4.id),
      ).rejects.toThrow(ConflictException);
    } finally {
      pay.restore();
    }
  });

  it('Kịch bản 5: 1 bác sĩ chăm 2 gói ACTIVE của cùng 1 tài khoản hiển thị tách biệt theo contractId trên /doctor/families và tính 2 slot panel', async () => {
    const prisma: any = {
      medicalContract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ctr-1',
            familyId: 'fam-1',
            contractNumber: 'MC-Q7-01',
            contractStatus: 'ACTIVE',
            careGroupName: 'Gia đình nhỏ Q.7',
            isProxyRegistration: false,
            homeVisitAddress: '10 Nguyễn Thị Thập, Q.7, TP.HCM',
            onSiteContactName: null,
            onSiteContactPhone: null,
            onSiteContactRelation: null,
            memberCount: 2,
            startDate: new Date('2026-12-01'),
            endDate: new Date('2027-12-01'),
            servicePackage: { packageName: 'Gói Gia Đình' },
            familyUnit: {
              id: 'fam-1',
              homeAddress: '10 Nguyễn Thị Thập, Q.7, TP.HCM',
              emergencyPhone: '0901234567',
              status: 'ACTIVE',
              representativeUser: {
                fullName: 'Nguyễn Minh',
                phone: '0901234567',
              },
            },
            members: [{ patientId: 'p-self' }, { patientId: 'p-spouse' }],
          },
          {
            id: 'ctr-2',
            familyId: 'fam-1',
            contractNumber: 'MC-Q3-02',
            contractStatus: 'ACTIVE',
            careGroupName: 'Bố mẹ Q.3',
            isProxyRegistration: true,
            homeVisitAddress: '45 Nguyễn Đình Chiểu, Q.3, TP.HCM',
            onSiteContactName: 'Nguyễn Văn Bố',
            onSiteContactPhone: '0909888777',
            onSiteContactRelation: 'Bố',
            memberCount: 2,
            startDate: new Date('2026-12-05'),
            endDate: new Date('2027-12-05'),
            servicePackage: { packageName: 'Gói Lão Khoa' },
            familyUnit: {
              id: 'fam-1',
              homeAddress: '10 Nguyễn Thị Thập, Q.7, TP.HCM',
              emergencyPhone: '0901234567',
              status: 'ACTIVE',
              representativeUser: {
                fullName: 'Nguyễn Minh',
                phone: '0901234567',
              },
            },
            members: [{ patientId: 'p-father' }, { patientId: 'p-mother' }],
          },
        ]),
      },
    };

    const doctorFamilies = new DoctorFamiliesService(prisma);
    const items = await doctorFamilies.list(doctorAActor as any);

    // Hiển thị đúng 2 dòng tách biệt theo contractId (1 bác sĩ = 2 slot panel)
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.contractId)).toEqual(['ctr-1', 'ctr-2']);
    expect(items[0]).toMatchObject({
      contractId: 'ctr-1',
      familyId: 'fam-1',
      careGroupName: 'Gia đình nhỏ Q.7',
      memberCount: 2,
      homeVisitAddress: '10 Nguyễn Thị Thập, Q.7, TP.HCM',
    });
    expect(items[1]).toMatchObject({
      contractId: 'ctr-2',
      familyId: 'fam-1',
      careGroupName: 'Bố mẹ Q.3',
      memberCount: 2,
      homeVisitAddress: '45 Nguyễn Đình Chiểu, Q.3, TP.HCM',
      onSiteContact: {
        name: 'Nguyễn Văn Bố',
        phone: '0909888777',
        relation: 'Bố',
      },
    });
  });

  it('Kịch bản 6: Phụ lục QUOTA_EXPANSION / MEMBER_EXTENSION và gia hạn Gói 2 hoạt động chính xác khi đang có 2 gói ACTIVE', async () => {
    const fourPartySignatures = (termsHash: string) => [
      {
        signerRole: 'FAMILY_REP',
        signerUserId: 'u-rep',
        termsHash,
        signerUser: { role: 'FAMILY_REP', status: 'ACTIVE' },
      },
      {
        signerRole: 'ADMIN',
        signerUserId: 'u-adm',
        termsHash,
        signerUser: { role: 'ADMIN', status: 'ACTIVE' },
      },
      {
        signerRole: 'HEALTHCARE_FACILITY',
        signerUserId: 'u-fac',
        termsHash,
        signerUser: { role: 'HEALTHCARE_FACILITY', status: 'ACTIVE' },
      },
      {
        signerRole: 'ASSIGNED_DOCTOR',
        signerUserId: 'u-doc-b',
        termsHash,
        signerUser: { role: 'DOCTOR', status: 'ACTIVE' },
      },
    ];
    const parentContract2 = {
      id: 'ctr-2',
      contractNumber: 'MC-Q3-02',
      familyId: 'fam-1',
      facilityId: 'fac-1',
      doctorId: 'doc-b',
      contractStatus: 'ACTIVE',
      startDate: new Date(Date.now() - 30 * 86_400_000),
      endDate: new Date(Date.now() + 335 * 86_400_000),
      remainingHomeVisits: 5,
      remainingTelehealth: 10,
      memberCount: 2,
      billingSnapshot: {
        members: { count: 2, includedCount: 2, additionalCount: 0, maxCount: 6 },
      },
      familyUnit: {
        id: 'fam-1',
        status: 'ACTIVE',
        representativeUserId: 'u-rep',
      },
      doctor: {
        id: 'doc-b',
        facilityId: 'fac-1',
        userId: 'u-doc-b',
        onboardingStatus: 'ACTIVE',
      },
      facility: {
        id: 'fac-1',
        userId: 'u-fac',
        verificationStatus: 'ACTIVE',
      },
    };

    // 6A: QUOTA_EXPANSION chỉ cộng quota vào đúng Gói 2 (ctr-2)
    const updateContractQuota = jest.fn().mockResolvedValue({});
    const txQuota: any = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'ctr-2' }]),
      contractAddendum: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'add-quota-2',
          contractId: 'ctr-2',
          addendumType: 'QUOTA_EXPANSION',
          status: 'PENDING_PAYMENT',
          additionalAmount: 0,
          extraHomeVisits: 4,
          extraTelehealth: 6,
          termsHash: 'h-quota',
          termsSnapshot: {
            familyId: 'fam-1',
            facilityId: 'fac-1',
            doctorId: 'doc-b',
          },
          signatures: fourPartySignatures('h-quota'),
          invoices: [],
        }),
        update: jest.fn().mockResolvedValue({ id: 'add-quota-2', status: 'ACTIVE' }),
      },
      medicalContract: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(parentContract2),
        update: updateContractQuota,
      },
      contractMember: { findMany: jest.fn(), createMany: jest.fn() },
      notification: { createMany: jest.fn().mockResolvedValue({ count: 3 }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const quotaResult = await activateAddendumRights(
      txQuota,
      'ctr-2',
      'add-quota-2',
    );
    expect(quotaResult.status).toBe('ACTIVE');
    expect(updateContractQuota).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ctr-2' },
        data: expect.objectContaining({
          remainingHomeVisits: { increment: 4 },
          remainingTelehealth: { increment: 6 },
        }),
      }),
    );

    // 6B: MEMBER_EXTENSION kích hoạt trên Gói 2 gắn thêm p-uncle vào ctr-2 mà không đụng FamilyUnit.count
    const createManyMembers = jest.fn().mockResolvedValue({ count: 1 });
    const updateContractMembers = jest.fn().mockResolvedValue({});
    const txMember: any = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'ctr-2' }]),
      contractAddendum: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'add-mem-2',
          contractId: 'ctr-2',
          addendumType: 'MEMBER_EXTENSION',
          status: 'PENDING_PAYMENT',
          additionalAmount: 0,
          extraHomeVisits: 0,
          extraTelehealth: 0,
          termsHash: 'h-mem',
          termsSnapshot: {
            familyId: 'fam-1',
            facilityId: 'fac-1',
            doctorId: 'doc-b',
            additionalMembers: 1,
            previousMemberCount: 2,
            newMemberCount: 3,
            memberIds: ['p-uncle'],
          },
          signatures: fourPartySignatures('h-mem'),
          invoices: [],
        }),
        update: jest.fn().mockResolvedValue({ id: 'add-mem-2', status: 'ACTIVE' }),
      },
      medicalContract: {
        findUniqueOrThrow: jest.fn().mockResolvedValue(parentContract2),
        update: updateContractMembers,
      },
      contractMember: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([]) // no conflict in other open contracts
          .mockResolvedValueOnce([
            { patientId: 'p-father' },
            { patientId: 'p-mother' },
          ]),
        createMany: createManyMembers,
      },
      patient: { count: jest.fn().mockResolvedValue(5) },
      notification: { createMany: jest.fn().mockResolvedValue({ count: 3 }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    const memResult = await activateAddendumRights(
      txMember,
      'ctr-2',
      'add-mem-2',
    );
    expect(memResult.status).toBe('ACTIVE');
    expect(updateContractMembers).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ctr-2' },
        data: expect.objectContaining({ memberCount: 3 }),
      }),
    );
    expect(createManyMembers).toHaveBeenCalledWith({
      data: [
        {
          contractId: 'ctr-2',
          patientId: 'p-uncle',
          addedByAddendumId: 'add-mem-2',
        },
      ],
      skipDuplicates: true,
    });
    expect(txMember.patient.count).not.toHaveBeenCalled();

    // 6C: Gia hạn Gói 2 giữ nguyên careGroupName, isProxyRegistration, homeVisitAddress, onSiteContact* và chỉ lấy 2 thành viên Gói 2
    const now = new Date();
    const createUpgrade = jest
      .fn()
      .mockImplementation(async (data: any) => ({ id: 'ctr-2-renew', ...data }));
    const createRenewalMembers = jest.fn().mockResolvedValue(undefined);
    const contract2 = {
      id: 'ctr-2',
      contractNumber: 'MC-Q3-02',
      familyId: 'fam-1',
      facilityId: 'fac-1',
      doctorId: 'doc-b',
      packageId: 'pkg-std-12',
      totalAmount: 12_000_000,
      remainingHomeVisits: 1,
      remainingTelehealth: 2,
      startDate: new Date(now.getTime() - 340 * 86_400_000),
      endDate: new Date(now.getTime() + 10 * 86_400_000),
      contractStatus: 'ACTIVE',
      upgradedFromId: null,
      memberCount: 2,
      isDemo: false,
      billingSnapshot: {
        package: {
          id: 'pkg-std-12',
          code: 'FAM-STD',
          version: 1,
          name: mockPackage.packageName,
          durationMonths: 12,
          priceVnd: 12_000_000,
        },
        members: {
          count: 2,
          includedCount: 2,
          additionalCount: 0,
          maxCount: 6,
          additionalMemberMonthlyPriceVnd: 200_000,
        },
        pricing: {
          basePriceVnd: 12_000_000,
          additionalMemberMonthlyPriceVnd: 200_000,
          additionalMembersTotalVnd: 0,
          totalPriceVnd: 12_000_000,
          currency: 'VND',
        },
        benefits: {
          quotaPeriod: 'PER_TERM',
          quotas: { homeVisits: 12, videoConsultations: 24 },
          homeVisitUnitPriceVnd: 500_000,
        },
      },
      homeVisitAddress: '45 Nguyễn Đình Chiểu, Q.3, TP.HCM',
      careGroupName: 'Bố mẹ Q.3',
      isProxyRegistration: true,
      onSiteContactName: 'Nguyễn Văn Bố',
      onSiteContactPhone: '0909888777',
      onSiteContactRelation: 'Bố',
      familyUnit: {
        id: 'fam-1',
        status: 'ACTIVE',
        representativeUserId: 'u-rep',
        homeAddress: '10 Nguyễn Thị Thập, Q.7, TP.HCM',
      },
      facility: mockFacility,
      doctor: mockDoctorB,
      servicePackage: mockPackage,
    };

    const renewSession: any = {
      findContractForUpdate: jest.fn().mockResolvedValue(contract2),
      getRenewalGraceDays: jest.fn().mockResolvedValue(7),
      findOpenUpgrade: jest.fn().mockResolvedValue(null),
      findPackage: jest.fn().mockResolvedValue(mockPackage),
      findActivePackageByLineage: jest.fn().mockResolvedValue(mockPackage),
      findDoctorById: jest.fn().mockResolvedValue(mockDoctorB),
      findPendingTermination: jest.fn().mockResolvedValue(null),
      hasPendingMemberAddendum: jest.fn().mockResolvedValue(false),
      findContractMembers: jest.fn().mockResolvedValue([
        {
          id: 'p-father',
          fullName: 'Nguyễn Văn Bố',
          dateOfBirth: null,
          gender: 'MALE',
          relationshipToRep: 'FATHER',
        },
        {
          id: 'p-mother',
          fullName: 'Trần Thị Mẹ',
          dateOfBirth: null,
          gender: 'FEMALE',
          relationshipToRep: 'MOTHER',
        },
      ]),
      findActivePatientsByFamilyId: jest.fn().mockResolvedValue(
        familyPatients.map((p) => ({
          id: p.id,
          fullName: p.fullName,
          relationshipToRep: p.relationshipToHead,
        })),
      ),
      findOpenContractsWithMembersForFamily: jest.fn().mockResolvedValue([
        {
          id: 'ctr-1',
          contractNumber: 'MC-Q7-01',
          contractStatus: 'ACTIVE',
          careGroupName: 'Gia đình nhỏ Q.7',
          upgradedFromId: null,
          members: [
            { patientId: 'p-self', fullName: 'Nguyễn Minh' },
            { patientId: 'p-spouse', fullName: 'Lê Thị Vợ' },
          ],
        },
        {
          id: 'ctr-2',
          contractNumber: 'MC-Q3-02',
          contractStatus: 'ACTIVE',
          careGroupName: 'Bố mẹ Q.3',
          upgradedFromId: null,
          members: [
            { patientId: 'p-father', fullName: 'Nguyễn Văn Bố' },
            { patientId: 'p-mother', fullName: 'Trần Thị Mẹ' },
          ],
        },
      ]),
      getMaxOpenContractsPerFamily: jest.fn().mockResolvedValue(3),
      countFamilyMembers: jest.fn().mockResolvedValue(5),
      createUpgrade,
      createContractMembers: createRenewalMembers,
      saveUpgradeSignature: jest.fn().mockResolvedValue({}),
      recordChange: jest.fn().mockResolvedValue(undefined),
    };

    const renewService = new ContractsServiceImpl({
      transaction: jest
        .fn()
        .mockImplementation(async (cb) => cb(renewSession)),
    } as any);
    const preview = await renewService.getRenewalPreview(
      familyRep as any,
      'ctr-2',
    );
    expect(preview.eligible).toBe(true);
    expect(preview.members).toHaveLength(2);
    expect(preview.members.map((m: any) => m.id)).toEqual([
      'p-father',
      'p-mother',
    ]);
  });

  it('Kịch bản 7: Cho phép lịch khám cùng ngày cho 2 gói độc lập, đặt Telehealth trừ đúng quota gói chọn và thông báo xác nhận bác sĩ đến nhà hiển thị rõ tên nhóm chăm sóc', async () => {
    // 7A: SlotLedgerService.listContractBusyDates chỉ lọc theo contract_id (không chặn ngày bận của Gói 1 sang Gói 2)
    const ledger = new SlotLedgerService();
    const bookedByContract: Record<string, string[]> = {
      'ctr-1': ['2026-12-20'],
      'ctr-2': [],
    };
    const fakeTx: any = {
      $queryRawUnsafe: jest
        .fn()
        .mockImplementation(async (sql: string, contractId: string) => {
          expect(sql).toContain('b.contract_id = $1::uuid');
          expect(sql).not.toContain('family_id');
          return (bookedByContract[contractId] ?? []).map((d) => ({ d }));
        }),
    };
    const busyC1 = await ledger.listContractBusyDates(
      fakeTx,
      'ctr-1',
      '2026-12-01',
      '2026-12-31',
    );
    const busyC2 = await ledger.listContractBusyDates(
      fakeTx,
      'ctr-2',
      '2026-12-01',
      '2026-12-31',
    );
    expect(busyC1).toEqual(['2026-12-20']);
    expect(busyC2).toEqual([]); // Gói 2 vẫn trống ngày 2026-12-20 dù Gói 1 khám ngày đó

    // 7B: Đặt Telehealth trên Gói 2 giữ quota đúng ctr-2 và gán đúng thành viên Gói 2 (không có p-self)
    const holdTelehealthQuota = jest.fn().mockResolvedValue(undefined);
    const createEncounter = jest
      .fn()
      .mockImplementation(async (data: any) => ({ id: 'enc-tele-c2', ...data }));
    const teleSession: any = {
      findContract: jest.fn().mockResolvedValue({
        id: 'ctr-2',
        contractNumber: 'MC-Q3-02',
        careGroupName: 'Bố mẹ Q.3',
        contractStatus: 'ACTIVE',
        doctorId: 'doc-b',
        remainingTelehealth: 6,
        heldTelehealth: 0,
        servicePackage: { videoQuotaPolicy: 'FIXED' },
        familyUnit: { representativeUserId: 'u-rep' },
        doctor: mockDoctorB,
        members: [{ patientId: 'p-father' }, { patientId: 'p-mother' }],
      }),
      holdTelehealthQuota,
      createEncounter,
      createNotification: jest.fn().mockResolvedValue(undefined),
      createAuditLog: jest.fn().mockResolvedValue(undefined),
    };
    const encServiceTele = new EncountersServiceImpl({
      transaction: jest.fn().mockImplementation(async (cb) => cb(teleSession)),
    } as any);

    await encServiceTele.createAdHocEncounter(familyRep as any, {
      contractId: 'ctr-2',
      encounterType: EncounterType.TELEHEALTH,
      desiredDate: '2026-12-22',
      slotWindow: 'AFTERNOON',
      reason: 'Hỏi chỉ số huyết áp của bố',
    } as any);

    expect(holdTelehealthQuota).toHaveBeenCalledWith('ctr-2');
    expect(createEncounter).toHaveBeenCalledWith(
      expect.objectContaining({
        contractId: 'ctr-2',
        doctorId: 'doc-b',
        participants: {
          create: [{ patientId: 'p-father' }, { patientId: 'p-mother' }],
        },
      }),
    );

    // 7C: Gia đình xác nhận bác sĩ đến nhà trên Gói 2 -> thông báo cho BS B hiển thị rõ tên nhóm chăm sóc "Bố mẹ Q.3"
    const pastMorning = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const createNotification = jest.fn().mockResolvedValue(undefined);
    const arrivalSession: any = {
      findEncounter: jest.fn().mockResolvedValue({
        id: 'enc-home-c2',
        contractId: 'ctr-2',
        doctorId: 'doc-b',
        encounterType: EncounterType.HOME_VISIT,
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledDate: new Date(
          Date.UTC(
            pastMorning.getUTCFullYear(),
            pastMorning.getUTCMonth(),
            pastMorning.getUTCDate(),
          ),
        ),
        scheduledTime: new Date('1970-01-01T00:00:00.000Z'),
        slotWindow: 'MORNING',
        doctorCompletedAt: null,
        doctor: mockDoctorB,
        contract: {
          id: 'ctr-2',
          contractNumber: 'MC-Q3-02',
          careGroupName: 'Bố mẹ Q.3',
          homeVisitAddress: '45 Nguyễn Đình Chiểu, Q.3, TP.HCM',
          familyUnit: { representativeUserId: 'u-rep' },
        },
      }),
      updateEncounter: jest.fn().mockResolvedValue({
        id: 'enc-home-c2',
        encounterStatus: EncounterStatus.ARRIVED,
      }),
      createAuditLog: jest.fn().mockResolvedValue(undefined),
      createNotification,
    };
    const encServiceArrival = new EncountersServiceImpl({
      transaction: jest
        .fn()
        .mockImplementation(async (cb) => cb(arrivalSession)),
    } as any);

    await encServiceArrival.confirmArrival(familyRep as any, 'enc-home-c2');

    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-doc-b',
        type: 'ENCOUNTER_ARRIVAL_CONFIRMED',
        title: expect.stringContaining('Bố mẹ Q.3 · #MC-Q3-02'),
        content: expect.stringContaining(
          '[Bố mẹ Q.3 · #MC-Q3-02]',
        ),
      }),
    );
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        content: expect.stringContaining('45 Nguyễn Đình Chiểu, Q.3, TP.HCM'),
      }),
    );
  });
});
