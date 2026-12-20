import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../../../core/auth/roles.guard';
import { todayInVietnam } from '../../../core/business/business-helpers';
import { DoctorContinuityController } from '../controllers/doctor-continuity.controller';
import {
  DoctorContinuityService,
  INCIDENT_INTERIM_RESCHEDULE_NOTICE,
} from '../services/doctor-continuity.service';
import { DoctorIncidentSlaWorkerService } from '../services/doctor-incident-sla-worker.service';
import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';

/** Bộ lọc kiểu Prisma tối giản cho dữ liệu trong bộ nhớ. */
function matches(row: any, where: any): boolean {
  return Object.entries(where ?? {}).every(([key, cond]: [string, any]) => {
    const value = row[key];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('in' in cond) return cond.in.includes(value);
      if ('lt' in cond && !(value < cond.lt)) return false;
      if ('lte' in cond && !(value <= cond.lte)) return false;
      if ('gt' in cond && !(value > cond.gt)) return false;
      if ('gte' in cond && !(value >= cond.gte)) return false;
      if (
        'lt' in cond ||
        'lte' in cond ||
        'gt' in cond ||
        'gte' in cond
      ) {
        return true;
      }
      return matches(value ?? {}, cond);
    }
    return value === cond;
  });
}

function table<T extends Record<string, any>>(rows: T[]) {
  return {
    rows,
    findMany: jest.fn(async ({ where }: any = {}) =>
      rows.filter((row) => matches(row, where)),
    ),
    findFirst: jest.fn(async ({ where }: any = {}) =>
      rows.find((row) => matches(row, where)) ?? null,
    ),
    update: jest.fn(async ({ where, data }: any) => {
      const hit = rows.find((row) => matches(row, where));
      if (hit) Object.assign(hit, data);
      return hit ?? null;
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = rows.filter((row) => matches(row, where));
      hit.forEach((row) => Object.assign(row, data));
      return { count: hit.length };
    }),
    createMany: jest.fn(async ({ data }: any) => {
      rows.push(...data);
      return { count: data.length };
    }),
  };
}

const facilityActor = { id: 'fac-user', role: 'HEALTHCARE_FACILITY' } as any;
const adminActor = { id: 'admin-user', role: 'ADMIN' } as any;
const REASON = 'Cơ sở y tế không còn bác sĩ phù hợp';

function setup(incidentOverrides: Record<string, any> = {}) {
  const incident: any = {
    id: 'inc-1',
    contractId: 'ctr-1',
    facilityId: 'fac-1',
    originalDoctorId: 'doc-old',
    proposedDoctorId: null,
    proposedDoctor: null,
    status: 'OPEN',
    proposalHistory: [],
    slaDeadlineAt: new Date(Date.now() + 86_400_000),
    originalDoctor: { id: 'doc-old', userId: 'old-user', doctorName: 'BS Cũ' },
    facility: { id: 'fac-1', userId: 'fac-user', facilityName: 'PK A' },
    contract: {
      id: 'ctr-1',
      contractNumber: 'HD-001',
      contractStatus: 'ACTIVE',
      familyUnit: { representativeUserId: 'fam-user' },
    },
    ...incidentOverrides,
  };
  const notifications = table<any>([]);
  const encounters = table<any>([]);
  const tx: any = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    doctorContinuityIncident: {
      // Trả bản sao như Prisma: cập nhật sau đó không đổi bản đã đọc.
      findUnique: jest.fn(async () => ({ ...incident })),
      findFirst: jest.fn(async ({ where }: any) =>
        matches(
          {
            ...incident,
            proposedDoctor: incident.proposedDoctorId
              ? incident.proposedDoctor
              : null,
          },
          where,
        )
          ? incident
          : null,
      ),
      update: jest.fn(async ({ data }: any) => {
        Object.assign(incident, data);
        return {
          ...incident,
          proposedDoctor: incident.proposedDoctorId
            ? incident.proposedDoctor
            : null,
        };
      }),
      updateMany: jest.fn(),
    },
    medicalContract: {
      findUnique: jest.fn().mockResolvedValue({
        ...incident.contract,
        doctorId: 'doc-old',
      }),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
    encounter: encounters,
    invoice: { updateMany: jest.fn() },
    contractAddendum: { updateMany: jest.fn() },
    doctor: { update: jest.fn() },
    user: { findMany: jest.fn().mockResolvedValue([{ id: 'admin-user' }]) },
    notification: notifications,
    auditLog: { create: jest.fn() },
  };
  const prisma: any = { $transaction: jest.fn((fn: any) => fn(tx)) };
  const service = new DoctorContinuityService(prisma, {} as any);
  return { tx, service, incident, notifications, encounters };
}

const pendingProposal = {
  status: 'PENDING_DOCTOR_ACCEPT',
  proposedDoctorId: 'doc-new',
  proposedDoctor: { id: 'doc-new', userId: 'new-user', doctorName: 'BS Mới' },
};

describe('Admin chấm dứt hợp đồng từ hồ sơ sự cố', () => {
  it('chấm dứt hợp đồng, đóng hồ sơ và thông báo Gia đình, CSYT, bác sĩ cũ', async () => {
    const { service, tx, notifications } = setup({
      status: 'ESCALATED_NO_REPLACEMENT',
    });

    const res = await service.terminateContractFromIncident(
      adminActor,
      'inc-1',
      { reason: REASON },
    );

    expect(res.status).toBe('CANCELLED');
    expect(res.contract.contractStatus).toBe('TERMINATED');
    expect(res.proposalHistory[0].type).toBe('ADMIN_TERMINATED_NO_REPLACEMENT');
    expect(tx.medicalContract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ contractStatus: 'TERMINATED' }),
      }),
    );
    expect(notifications.rows.map((r) => r.userId).sort()).toEqual(
      ['fac-user', 'fam-user', 'old-user'].sort(),
    );
    for (const row of notifications.rows) {
      expect(row.content).not.toMatch(/hoàn tiền/i);
    }
    expect(tx.auditLog.create).toHaveBeenCalled();
  });

  it('403 khi không phải Admin, 409 khi sai trạng thái, không đổi dữ liệu', async () => {
    const { service, tx } = setup({ status: 'OPEN' });

    await expect(
      service.terminateContractFromIncident(facilityActor, 'inc-1', {
        reason: REASON,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.terminateContractFromIncident(adminActor, 'inc-1', {
        reason: REASON,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(tx.doctorContinuityIncident.update).not.toHaveBeenCalled();
    expect(tx.medicalContract.update).not.toHaveBeenCalled();
  });
});

describe('DoctorContinuityController: route mới và phân quyền', () => {
  const guard = new RolesGuard(new Reflector());
  const allows = (method: string, role: string) => {
    try {
      return guard.canActivate({
        getHandler: () => (DoctorContinuityController.prototype as any)[method],
        getClass: () => DoctorContinuityController,
        switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
      } as any);
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  };

  it.each([
    [
      'terminateContractFromIncident',
      'doctor-incidents/:incidentId/terminate-contract',
      ['ADMIN'],
    ],
    [
      'withdrawProposal',
      'doctor-incidents/:incidentId/withdraw-proposal',
      ['HEALTHCARE_FACILITY'],
    ],
    [
      'closeDoctorResumed',
      'doctor-incidents/:incidentId/close-doctor-resumed',
      ['HEALTHCARE_FACILITY', 'ADMIN'],
    ],
  ])('%s', async (method, path, roles) => {
    const handler = (DoctorContinuityController.prototype as any)[method];
    expect(Reflect.getMetadata('path', handler)).toBe(path);
    for (const role of [
      'ADMIN',
      'HEALTHCARE_FACILITY',
      'DOCTOR',
      'FAMILY_REP',
    ]) {
      expect(allows(method, role)).toBe(roles.includes(role));
    }

    const delegate = jest.fn().mockResolvedValue({});
    const controller = new DoctorContinuityController({
      [method]: delegate,
    } as any);
    const req = { user: { id: 'u1' }, ip: '10.0.0.1' };
    await (controller as any)[method](req, 'inc-1', { reason: REASON });
    expect(delegate).toHaveBeenCalledWith(
      req.user,
      'inc-1',
      { reason: REASON },
      '10.0.0.1',
    );
  });
});

describe('CSYT rút đề xuất bác sĩ thay thế', () => {
  it('đưa hồ sơ về OPEN, báo bác sĩ bị rút và thu hồi quyền đọc tạm', async () => {
    const { service, incident, notifications, tx } = setup({
      ...pendingProposal,
    });
    const contractsService = new ContractsServiceImpl({
      transaction: (fn: any) =>
        fn({
          findMedicalContractById: async () => ({
            id: 'ctr-1',
            contractNumber: 'HD-001',
            familyId: 'fam-1',
            contractStatus: 'ACTIVE',
            doctorId: 'doc-old',
            doctor: { id: 'doc-old', userId: 'old-user' },
            facility: { id: 'fac-1', userId: 'fac-user', facilityName: 'PK A' },
            familyUnit: { id: 'fam-1', representativeUserId: 'fam-user' },
            servicePackage: { packageName: 'Gói' },
            members: [],
          }),
          getTx: () => tx,
        }),
    } as any);
    const readSummary = () =>
      contractsService.getCareNeedsSummary(
        { id: 'new-user', role: 'DOCTOR' } as any,
        'ctr-1',
      );
    // where của getCareNeedsSummary lọc theo contractId + status + proposedDoctor.userId
    incident.contractId = 'ctr-1';
    await expect(readSummary()).resolves.toBeDefined();

    const res = await service.withdrawProposal(facilityActor, 'inc-1', {});

    expect(res.status).toBe('OPEN');
    expect(incident.proposedDoctorId).toBeNull();
    expect(res.proposalHistory[0].type).toBe('FACILITY_WITHDREW_PROPOSAL');
    expect(notifications.rows.map((r) => r.userId)).toEqual(['new-user']);
    await expect(readSummary()).rejects.toThrow(ForbiddenException);
  });

  it('409 khi sai trạng thái, 403 khi CSYT khác', async () => {
    await expect(
      setup({ status: 'PENDING_FAMILY_CONSENT' }).service.withdrawProposal(
        facilityActor,
        'inc-1',
        {},
      ),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      setup({ ...pendingProposal }).service.withdrawProposal(
        { id: 'other', role: 'HEALTHCARE_FACILITY' } as any,
        'inc-1',
        {},
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('Đóng hồ sơ do bác sĩ hồi phục', () => {
  it.each(['OPEN', 'PENDING_DOCTOR_ACCEPT', 'ESCALATED_NO_REPLACEMENT'])(
    'từ %s -> CANCELLED, chỉ gỡ cờ do sự cố, không bật lại nhận hợp đồng',
    async (status) => {
      const { service, encounters, notifications, tx } = setup({
        ...(status === 'PENDING_DOCTOR_ACCEPT' ? pendingProposal : {}),
        status,
      });
      encounters.rows.push(
        {
          id: 'flagged',
          contractId: 'ctr-1',
          needsReschedule: true,
          rescheduleNotice: INCIDENT_INTERIM_RESCHEDULE_NOTICE,
        },
        {
          id: 'other-cause',
          contractId: 'ctr-1',
          needsReschedule: true,
          rescheduleNotice: 'Trùng lịch',
        },
      );

      const res = await service.closeDoctorResumed(adminActor, 'inc-1', {
        note: 'Bác sĩ đã xuất viện',
      });

      expect(res.status).toBe('CANCELLED');
      expect(res.proposedDoctor).toBeNull();
      expect(encounters.rows[0].needsReschedule).toBe(false);
      expect(encounters.rows[0].rescheduleNotice).toBeNull();
      expect(encounters.rows[1].needsReschedule).toBe(true);
      expect(tx.doctor.update).not.toHaveBeenCalled();
      expect(tx.medicalContract.update).not.toHaveBeenCalled();
      expect(notifications.rows.map((r) => r.userId)).toEqual(
        expect.arrayContaining(['fam-user', 'old-user']),
      );
    },
  );

  it('409 khi đang chờ gia đình đồng thuận', async () => {
    const { service, tx } = setup({ status: 'PENDING_FAMILY_CONSENT' });
    await expect(
      service.closeDoctorResumed(facilityActor, 'inc-1', {
        note: 'Bác sĩ đã xuất viện',
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(tx.doctorContinuityIncident.update).not.toHaveBeenCalled();
  });
});

describe('reportIncident: cờ dời lịch trong thời gian chờ và SLA', () => {
  const day = 86_400_000;

  function reportSetup() {
    const today = todayInVietnam();
    const base = {
      doctorId: 'doc-old',
      encounterStatus: 'CONFIRMED',
      needsReschedule: false,
      rescheduleNotice: null,
      scheduledDate: new Date(today.getTime() + day),
    };
    const encounters = table<any>([
      { ...base, id: 'future', contractId: 'ctr-1' },
      {
        ...base,
        id: 'requested',
        contractId: 'ctr-1',
        encounterStatus: 'REQUESTED',
      },
      {
        ...base,
        id: 'ongoing',
        contractId: 'ctr-1',
        encounterStatus: 'IN_PROGRESS',
      },
      {
        ...base,
        id: 'past',
        contractId: 'ctr-1',
        scheduledDate: new Date(today.getTime() - day),
      },
      { ...base, id: 'skipped', contractId: 'ctr-skipped' },
    ]);
    const contract = (id: string) => ({
      id,
      contractNumber: id,
      facilityId: 'fac-1',
      familyUnit: { representativeUserId: 'fam-user' },
      facility: { userId: 'fac-user', facilityName: 'PK A' },
    });
    const create = jest.fn(async ({ data }: any) => ({ id: 'inc-1', ...data }));
    const notifications = table<any>([]);
    const tx: any = {
      doctor: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'doc-old',
          userId: 'old-user',
          doctorName: 'BS Cũ',
          facility: { userId: 'fac-user', facilityName: 'PK A' },
        }),
        update: jest.fn(),
      },
      medicalContract: {
        findMany: jest
          .fn()
          .mockResolvedValue([contract('ctr-1'), contract('ctr-skipped')]),
      },
      encounter: encounters,
      doctorContinuityIncident: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ contractId: 'ctr-skipped', id: 'inc-old' }]),
        create,
      },
      user: { findMany: jest.fn().mockResolvedValue([]) },
      notification: notifications,
      auditLog: { create: jest.fn() },
    };
    const service = new DoctorContinuityService(
      { $transaction: (fn: any) => fn(tx) } as any,
      {} as any,
    );
    return { service, encounters, create, notifications };
  }

  const dto = {
    doctorId: 'doc-old',
    reasonCategory: 'ILLNESS' as const,
    reasonDetail: 'Bác sĩ nhập viện điều trị nội trú',
  };

  it('gắn cờ ca tương lai; không gắn ca đang diễn ra, quá khứ hoặc hợp đồng bị bỏ qua', async () => {
    const { service, encounters, notifications } = reportSetup();

    await service.reportIncident(facilityActor, dto);

    const flagged = encounters.rows.filter((e) => e.needsReschedule);
    expect(flagged.map((e) => e.id).sort()).toEqual(['future', 'requested']);
    expect(flagged[0].rescheduleNotice).toBe(INCIDENT_INTERIM_RESCHEDULE_NOTICE);
    expect(flagged[0].encounterStatus).toBe('CONFIRMED');
    expect(
      notifications.rows.find((r) => r.userId === 'fam-user').content,
    ).toContain('lịch hẹn sắp tới sẽ được sắp xếp lại');
  });

  it.each([
    ['DOCTOR', 48],
    ['HEALTHCARE_FACILITY', 48],
    ['ADMIN', 12],
  ])('SLA khi %s gửi slaHours=12 -> +%i giờ', async (role, hours) => {
    const { service, create } = reportSetup();
    const before = Date.now();

    await service.reportIncident(
      { id: role === 'DOCTOR' ? 'old-user' : 'fac-user', role } as any,
      { ...dto, slaHours: 12 },
    );

    const deadline = create.mock.calls[0][0].data.slaDeadlineAt.getTime();
    const expectedHours = 24 + hours;
    expect(deadline - before).toBeGreaterThanOrEqual(expectedHours * 3_600_000);
    expect(deadline - before).toBeLessThan(expectedHours * 3_600_000 + 5_000);
  });
});

describe('APPROVE sau khi báo sự cố', () => {
  it('cờ dời lịch chỉ còn trên ca trùng lịch bác sĩ mới', async () => {
    const { tx, incident, encounters } = setup({
      status: 'PENDING_FAMILY_CONSENT',
      proposedDoctorId: 'doc-new',
      proposedDoctor: { id: 'doc-new', userId: 'new-user', doctorName: 'BS' },
      familyTermsHash: 'a'.repeat(64),
      reasonCategory: 'ILLNESS',
    });
    const flagged = (id: string) => ({
      id,
      contractId: 'ctr-1',
      encounterType: 'HOME_VISIT',
      encounterStatus: 'CONFIRMED',
      scheduledDate: new Date(todayInVietnam().getTime() + 86_400_000),
      scheduledTime: null,
      slotWindow: 'MORNING',
      needsReschedule: true,
      rescheduleNotice: INCIDENT_INTERIM_RESCHEDULE_NOTICE,
    });
    encounters.rows.push(flagged('free'), flagged('clash'));
    tx.doctor.findUnique = jest.fn().mockResolvedValue({
      id: 'doc-new',
      userId: 'new-user',
      facilityId: 'fac-1',
      doctorName: 'BS Mới',
      onboardingStatus: 'ACTIVE',
      acceptingNewContracts: true,
      maxPanelCapacity: 10,
    });
    tx.contractAddendum.create = jest
      .fn()
      .mockResolvedValue({ id: 'add-1', addendumNumber: 'PL-1' });
    const service = new DoctorContinuityService(
      { $transaction: (fn: any) => fn(tx) } as any,
      {
        transferContractFutureBookings: jest.fn().mockResolvedValue({
          transferredEncounterIds: ['free'],
          conflictEncounterIds: ['clash'],
        }),
      } as any,
    );

    await service.decideFamilyReplacement(
      { id: 'fam-user', role: 'FAMILY_REP' } as any,
      'inc-1',
      { decision: 'APPROVE', termsHash: 'a'.repeat(64) },
    );

    expect(incident.status).toBe('RESOLVED_REPLACED');
    expect(encounters.rows[0].needsReschedule).toBe(false);
    expect(encounters.rows[0].rescheduleNotice).toBeNull();
    expect(encounters.rows[1].needsReschedule).toBe(true);
    expect(encounters.rows[1].rescheduleNotice).not.toBe(
      INCIDENT_INTERIM_RESCHEDULE_NOTICE,
    );
  });
});

describe('Quá hạn SLA', () => {
  const past = new Date(Date.now() - 3_600_000);

  it.each([
    ['OPEN', true],
    ['PENDING_DOCTOR_ACCEPT', true],
    ['PENDING_FAMILY_CONSENT', false],
    ['ESCALATED_NO_REPLACEMENT', false],
    ['CANCELLED', false],
  ])('%s quá hạn -> isOverdue = %s', async (status, expected) => {
    const service = new DoctorContinuityService(
      {
        doctorContinuityIncident: {
          count: jest.fn().mockResolvedValue(1),
          findMany: jest
            .fn()
            .mockResolvedValue([{ status, slaDeadlineAt: past }]),
        },
      } as any,
      {} as any,
    );
    const res = await service.listIncidents(adminActor, {});
    expect(res.items[0].isOverdue).toBe(expected);
  });

  it('overdueOnly giao với status đã chọn', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new DoctorContinuityService(
      {
        doctorContinuityIncident: {
          count: jest.fn().mockResolvedValue(0),
          findMany,
        },
      } as any,
      {} as any,
    );
    const lastWhere = () => findMany.mock.calls.at(-1)![0].where;

    await service.listIncidents(adminActor, { overdueOnly: true });
    expect(lastWhere().status).toEqual({
      in: ['OPEN', 'PENDING_DOCTOR_ACCEPT'],
    });
    await service.listIncidents(adminActor, {
      overdueOnly: true,
      status: 'OPEN',
    });
    expect(lastWhere().status).toBe('OPEN');

    findMany.mockClear();
    const empty = await service.listIncidents(adminActor, {
      overdueOnly: true,
      status: 'PENDING_FAMILY_CONSENT',
    });
    expect(empty.items).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('worker chạy 2 lần chỉ gửi 1 lượt, bỏ qua hồ sơ chờ gia đình', async () => {
    const incidents = table<any>(
      [
        ['inc-open', 'OPEN'],
        ['inc-family', 'PENDING_FAMILY_CONSENT'],
      ].map(([id, status]) => ({
        id,
        status,
        slaDeadlineAt: past,
        incidentCode: id,
        facility: { userId: 'fac-user' },
        contract: { contractNumber: 'HD-001' },
      })),
    );
    const notifications = table<any>([]);
    const prisma: any = {
      doctorContinuityIncident: incidents,
      notification: notifications,
      user: table<any>([{ id: 'admin-user', role: 'ADMIN', status: 'ACTIVE' }]),
      $executeRaw: jest.fn(),
    };
    prisma.$transaction = (fn: any) => fn(prisma);
    const worker = new DoctorIncidentSlaWorkerService(prisma);

    await expect(worker.notifySlaBreaches()).resolves.toBe(1);
    await expect(worker.notifySlaBreaches()).resolves.toBe(0);

    expect(notifications.rows.map((r) => [r.userId, r.referenceId])).toEqual([
      ['fac-user', 'inc-open'],
      ['admin-user', 'inc-open'],
    ]);
    expect(notifications.rows[0].type).toBe('DOCTOR_INCIDENT_SLA_BREACHED');
  });

  it('worker nhắc gia đình khi còn <= 6h và tự chuyển sang OPEN + SLA 48h khi hết 24h', async () => {
    const now = new Date('2026-12-20T12:00:00.000Z');
    const inFourHours = new Date(now.getTime() + 4 * 3_600_000);
    const twoHoursAgo = new Date(now.getTime() - 2 * 3_600_000);
    const incidents = table<any>([
      {
        id: 'inc-remind',
        status: 'AWAITING_FAMILY_CHOICE',
        familyChoiceDeadlineAt: inFourHours,
        familyChoiceRemindedAt: null,
        slaDeadlineAt: new Date(now.getTime() + 50 * 3_600_000),
        incidentCode: 'INC-REM',
        proposalHistory: [],
        facility: { userId: 'fac-user' },
        contract: {
          contractNumber: 'HD-REM',
          familyUnit: { representativeUserId: 'fam-user' },
        },
      },
      {
        id: 'inc-timeout',
        status: 'AWAITING_FAMILY_CHOICE',
        familyChoiceDeadlineAt: twoHoursAgo,
        familyChoiceRemindedAt: new Date(now.getTime() - 8 * 3_600_000),
        slaDeadlineAt: new Date(now.getTime() + 40 * 3_600_000),
        incidentCode: 'INC-TO',
        proposalHistory: [],
        facility: { userId: 'fac-user' },
        contract: {
          contractNumber: 'HD-TO',
          familyUnit: { representativeUserId: 'fam-user-2' },
        },
      },
    ]);
    const notifications = table<any>([]);
    const prisma: any = {
      doctorContinuityIncident: incidents,
      notification: notifications,
      user: table<any>([{ id: 'admin-user', role: 'ADMIN', status: 'ACTIVE' }]),
      $executeRaw: jest.fn(),
    };
    prisma.$transaction = (fn: any) => fn(prisma);
    const worker = new DoctorIncidentSlaWorkerService(prisma);

    await expect(
      (worker as any).processFamilyChoiceReminders(now),
    ).resolves.toBe(1);
    await expect(
      (worker as any).processFamilyChoiceReminders(now),
    ).resolves.toBe(0);

    await expect(
      (worker as any).processFamilyChoiceTimeouts(now),
    ).resolves.toBe(1);
    const timedOut = incidents.rows.find((r) => r.id === 'inc-timeout');
    expect(timedOut.status).toBe('OPEN');
    expect((timedOut.slaDeadlineAt.getTime() - now.getTime()) / 3_600_000).toBe(
      48,
    );
    expect(notifications.rows.map((r) => r.type)).toEqual(
      expect.arrayContaining([
        'DOCTOR_INCIDENT_FAMILY_CHOICE_REMINDER',
        'DOCTOR_INCIDENT_CHOICE_TIMEOUT',
      ]),
    );
  });

  it('Task 6: getIncidentDetail và listCandidateDoctors phát hiện trùng lịch cả REQUESTED; APPROVE tự hủy và hoàn lượt lịch quá ngày', async () => {
    const now = new Date('2026-12-20T05:00:00.000Z');
    const pastDate = new Date('2026-12-18T00:00:00.000Z');
    const futureDate = new Date('2026-12-25T00:00:00.000Z');

    const slotLedger = {
      listOccupied: jest.fn().mockResolvedValue([
        { date: '2026-12-25', slotWindow: 'MORNING' },
      ]),
      transferContractFutureBookings: jest.fn().mockResolvedValue({
        transferredEncounterIds: [],
        conflictEncounterIds: ['enc-req-conflict'],
      }),
    };

    const encounters = [
      {
        id: 'enc-req-conflict',
        contractId: 'c-1',
        doctorId: 'doc-old',
        encounterType: 'HOME_VISIT',
        encounterStatus: 'REQUESTED',
        scheduledDate: futureDate,
        scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
        slotWindow: 'MORNING',
        cancelReason: null,
        needsReschedule: false,
        rescheduleNotice: null,
      },
    ];

    const prismaDetail: any = {
      doctorContinuityIncident: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'inc-6',
          contractId: 'c-1',
          facilityId: 'fac-1',
          originalDoctorId: 'doc-old',
          proposedDoctorId: 'doc-new',
          status: 'PENDING_FAMILY_CONSENT',
          slaDeadlineAt: new Date(now.getTime() + 86_400_000),
          facility: { id: 'fac-1', userId: 'fac-user' },
          contract: {
            id: 'c-1',
            familyUnit: { representativeUserId: 'fam-user' },
          },
          originalDoctor: { id: 'doc-old', userId: 'doc-old-user' },
          proposedDoctor: { id: 'doc-new', userId: 'doc-new-user' },
        }),
      },
      encounter: { findMany: jest.fn().mockResolvedValue(encounters) },
      doctorSlotBooking: { findMany: jest.fn().mockResolvedValue([]) },
    };

    const svcDetail = new DoctorContinuityService(
      prismaDetail,
      slotLedger as any,
    );
    const detail = await svcDetail.getIncidentDetail(adminActor, 'inc-6');
    expect(detail.upcomingEncounters[0].willConflictWithProposedDoctor).toBe(
      true,
    );
    expect((detail as any).conflictEncounters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'enc-req-conflict',
          encounterStatus: 'REQUESTED',
        }),
      ]),
    );

    const txMock: any = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      encounter: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'enc-past-home',
              encounterType: 'HOME_VISIT',
              encounterStatus: 'CONFIRMED',
              scheduledDate: pastDate,
            },
            {
              id: 'enc-past-tele',
              encounterType: 'TELEHEALTH',
              encounterStatus: 'REQUESTED',
              scheduledDate: pastDate,
            },
          ])
          .mockResolvedValueOnce(encounters),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      doctorSlotBooking: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      medicalContract: {
        update: jest.fn().mockResolvedValue({}),
      },
      encounterRescheduleRequest: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const svcTransfer = new DoctorContinuityService(
      prismaDetail,
      slotLedger as any,
    );
    const summary = await (svcTransfer as any).transferContractEncountersAndSlots(
      txMock,
      {
        contractId: 'c-1',
        fromDoctorId: 'doc-old',
        toDoctorId: 'doc-new',
        today: new Date('2026-12-20T00:00:00.000Z'),
        todayIso: '2026-12-20',
        now,
      },
    );
    expect(summary.expiredCancelledCount).toBe(2);
    expect(summary.refundedHomeVisits).toBe(1);
    expect(summary.refundedTelehealth).toBe(1);
    expect(txMock.medicalContract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'c-1' },
        data: expect.objectContaining({
          remainingHomeVisits: { increment: 1 },
          remainingTelehealth: { increment: 1 },
        }),
      }),
    );
  });
});
