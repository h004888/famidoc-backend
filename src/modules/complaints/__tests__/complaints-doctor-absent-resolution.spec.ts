import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import type { StorageService } from '../../../core/services/storage.service';
import type {
  ComplaintDetail,
  ComplaintsSession,
  IComplaintsRepository,
} from '../repositories/interfaces/complaints.repository.interface';
import { PrismaComplaintsSession } from '../repositories/impl/complaints.repository.impl';
import { ComplaintsServiceImpl } from '../services/impl/complaints.service.impl';
import { resolveDoctorAbsentEncounter } from '../utils/doctor-absent-resolution';

const adminUser: AuthenticatedUser = {
  id: '44444444-4444-4444-8444-444444444444',
  role: 'ADMIN',
  familyUnitId: null,
};
const encounterId = '99999999-9999-4999-8999-999999999999';
const contractId = '55555555-5555-4555-8555-555555555555';

function complaint(overrides: Partial<ComplaintDetail> = {}): ComplaintDetail {
  return {
    id: 'c0000000-0000-4000-8000-000000000001',
    complaintCategory: 'DOCTOR_ABSENT',
    encounterId,
    status: 'INVESTIGATING',
    facilityReviewedAt: new Date('2026-12-01T00:00:00Z'),
    resolutionOutcome: null,
    contract: {
      id: contractId,
      familyUnit: { representativeUserId: 'family' },
      facility: { userId: 'facility', facilityName: 'CSYT' },
      doctor: { userId: 'doctor', doctorName: 'BS' },
    },
    ...overrides,
  } as unknown as ComplaintDetail;
}

describe('resolveDoctorAbsentEncounter', () => {
  it.each(['WARNING', 'SERVICE_CORRECTION', 'ACCEPTED_REASON'])(
    '%s là có vi phạm → NO_SHOW và hoàn lượt',
    (outcome) => {
      expect(
        resolveDoctorAbsentEncounter(outcome, {
          encounterType: 'HOME_VISIT',
          doctorCompletedAt: new Date(),
        }),
      ).toEqual({ status: 'NO_SHOW', refundQuota: true });
    },
  );

  it.each(['NO_VIOLATION', 'REFERRED_TO_FACILITY', null])(
    '%s không xác lập vi phạm → quay lại làn hồ sơ, không hoàn lượt',
    (outcome) => {
      expect(
        resolveDoctorAbsentEncounter(outcome, {
          encounterType: 'HOME_VISIT',
          doctorCompletedAt: null,
        }),
      ).toEqual({ status: 'PENDING_RECORD', refundQuota: false });
      expect(
        resolveDoctorAbsentEncounter(outcome, {
          encounterType: 'HOME_VISIT',
          doctorCompletedAt: new Date(),
        }),
      ).toEqual({ status: 'COMPLETED', refundQuota: false });
    },
  );
});

describe('ComplaintsServiceImpl – giải phóng ca DISPUTED (B8)', () => {
  let session: jest.Mocked<ComplaintsSession>;
  let service: ComplaintsServiceImpl;
  let settleDisputedEncounter: jest.Mock;
  let settlePlatformErrorEncounter: jest.Mock;
  let findDisputedEncounter: jest.Mock;
  let mailer: { sendMail: jest.Mock };

  beforeEach(() => {
    settleDisputedEncounter = jest.fn().mockResolvedValue(true);
    settlePlatformErrorEncounter = jest.fn().mockResolvedValue(true);
    findDisputedEncounter = jest.fn().mockResolvedValue({
      id: encounterId,
      contractId,
      encounterType: 'HOME_VISIT',
      encounterStatus: 'DISPUTED',
      doctorCompletedAt: null,
    });
    mailer = { sendMail: jest.fn().mockResolvedValue({ messageId: 'm1' }) };
    session = {
      findContract: jest.fn(),
      encounterBelongsToContract: jest.fn(),
      createComplaint: jest.fn(),
      findComplaint: jest.fn(),
      listComplaints: jest.fn(),
      updateComplaint: jest.fn().mockResolvedValue({ id: 'c' }),
      recordComplaintEvent: jest.fn(),
      markEncounterDisputed: jest.fn(),
      findDisputedEncounter,
      settleDisputedEncounter,
      settlePlatformErrorEncounter,
      scheduleMakeupEncounter: jest.fn().mockResolvedValue({
        makeupEncounterId: 'makeup-1',
        scheduledDate: new Date('2026-12-14T00:00:00.000Z'),
        slotWindow: 'MORNING',
      }),
      grantMakeupGrace: jest.fn().mockResolvedValue(new Date()),
    } as jest.Mocked<ComplaintsSession>;
    const repository: IComplaintsRepository = {
      transaction: (work) => work(session),
    };
    const mockPrisma: any = {
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'family', email: 'fam@example.com', fullName: 'Gia đình' },
          { id: 'doctor', email: 'doc@example.com', fullName: 'Bác sĩ' },
        ]),
      },
    };
    service = new ComplaintsServiceImpl(
      repository,
      {} as unknown as StorageService,
      mockPrisma,
      mailer,
    );
  });

  it('phán quyết có vi phạm chuyển ca sang NO_SHOW và hoàn lượt khám tại nhà', async () => {
    session.findComplaint.mockResolvedValue(complaint());
    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'WARNING',
      notes: 'Bác sĩ vắng mặt không báo trước.',
    });
    expect(settleDisputedEncounter).toHaveBeenCalledWith(
      encounterId,
      'NO_SHOW',
      { contractId, encounterType: 'HOME_VISIT' },
    );
  });

  it('phán quyết không vi phạm đưa ca về PENDING_RECORD, không hoàn lượt', async () => {
    session.findComplaint.mockResolvedValue(complaint());
    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'NO_VIOLATION',
      notes: 'Bác sĩ có mặt đúng giờ theo xác minh.',
    });
    expect(settleDisputedEncounter).toHaveBeenCalledWith(
      encounterId,
      'PENDING_RECORD',
      null,
    );
  });

  it('đóng hồ sơ cũ còn DISPUTED thì dùng kết quả phán quyết đã lưu', async () => {
    session.findComplaint.mockResolvedValue(
      complaint({ status: 'RESOLVED', resolutionOutcome: 'SERVICE_CORRECTION' }),
    );
    await service.resolveComplaint(adminUser, 'c', { action: 'CLOSE' });
    expect(settleDisputedEncounter).toHaveBeenCalledWith(
      encounterId,
      'NO_SHOW',
      { contractId, encounterType: 'HOME_VISIT' },
    );
  });

  it('không đụng tới ca đã rời DISPUTED hoặc khiếu nại khác loại', async () => {
    findDisputedEncounter.mockResolvedValue({
      id: encounterId,
      contractId,
      encounterType: 'HOME_VISIT',
      encounterStatus: 'NO_SHOW',
      doctorCompletedAt: null,
    });
    session.findComplaint.mockResolvedValue(complaint());
    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'WARNING',
      notes: 'Bác sĩ vắng mặt không báo trước.',
    });
    session.findComplaint.mockResolvedValue(
      complaint({ complaintCategory: 'OTHER' }),
    );
    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'WARNING',
      notes: 'Phản ánh khác không liên quan ca khám.',
    });
    expect(settleDisputedEncounter).not.toHaveBeenCalled();
  });

  it('chặn báo DOCTOR_ABSENT cho ca TELEHEALTH đã hủy/kết thúc để tránh ghi đè DISPUTED và hoàn lượt lặp', async () => {
    const familyUser: AuthenticatedUser = {
      id: 'family',
      role: 'FAMILY_REP',
      familyUnitId: 'fam-1',
    };
    session.findContract.mockResolvedValue(complaint().contract);
    session.encounterBelongsToContract.mockResolvedValue(true);
    session.findEncounterForNoShowCheck = jest.fn().mockResolvedValue({
      id: encounterId,
      encounterType: 'TELEHEALTH',
      encounterStatus: 'CANCELLED',
      scheduledDate: new Date('2026-12-01T00:00:00Z'),
      scheduledTime: new Date('1970-01-01T09:00:00Z'),
      slotWindow: null,
      familyConfirmedArrivalAt: null,
    });

    await expect(
      service.submitIncidentComplaint(familyUser, {
        contractId,
        encounterId,
        category: 'DOCTOR_ABSENT' as any,
        description: 'Bác sĩ không tham gia buổi tư vấn trực tuyến.',
      }),
    ).rejects.toThrow(/Chỉ có thể báo bác sĩ không đến cho ca tư vấn/);
    expect(session.markEncounterDisputed).not.toHaveBeenCalled();
  });

  it('WARNING với HOME_VISIT tự động gọi scheduleMakeupEncounter; WARNING với TELEHEALTH chỉ hoàn lượt; SERVICE_CORRECTION luôn gọi scheduleMakeupEncounter', async () => {
    session.findComplaint.mockResolvedValue(
      complaint({ complaintCode: 'CMP-261209-001' }),
    );
    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'WARNING',
      notes: 'Nhắc nhở bác sĩ vắng khám tại nhà.',
    });
    expect(session.scheduleMakeupEncounter).toHaveBeenCalledTimes(1);
    expect(session.scheduleMakeupEncounter).toHaveBeenLastCalledWith(
      encounterId,
      {
        complaintId: 'c0000000-0000-4000-8000-000000000001',
        complaintCode: 'CMP-261209-001',
      },
    );

    findDisputedEncounter.mockResolvedValueOnce({
      id: encounterId,
      contractId,
      encounterType: 'TELEHEALTH',
      encounterStatus: 'DISPUTED',
      doctorCompletedAt: null,
    });
    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'WARNING',
      notes: 'Nhắc nhở bác sĩ vắng ca video.',
    });
    expect(session.scheduleMakeupEncounter).toHaveBeenCalledTimes(1);

    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'SERVICE_CORRECTION',
      notes: 'Bù lượt khám tự động cho gia đình.',
    });
    expect(session.scheduleMakeupEncounter).toHaveBeenCalledTimes(2);
    expect(session.scheduleMakeupEncounter).toHaveBeenLastCalledWith(
      encounterId,
      {
        complaintId: 'c0000000-0000-4000-8000-000000000001',
        complaintCode: 'CMP-261209-001',
      },
    );
  });

  it('cấp hạn đặc cách khám bù trước khi xếp lịch bù khi Admin chọn số ngày gia hạn', async () => {
    session.findComplaint.mockResolvedValue(complaint());
    const order: string[] = [];
    (session.grantMakeupGrace as jest.Mock).mockImplementation(async () => {
      order.push('grant');
      return new Date();
    });
    (session.scheduleMakeupEncounter as jest.Mock).mockImplementation(
      async () => {
        order.push('schedule');
        return null;
      },
    );
    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'SERVICE_CORRECTION',
      notes: 'Bác sĩ phẫu thuật đột xuất, bù lượt khám.',
      makeupGraceDays: 7,
    });
    expect(session.grantMakeupGrace).toHaveBeenCalledWith(contractId, 7, {
      complaintId: 'c0000000-0000-4000-8000-000000000001',
      complaintCode: undefined,
    });
    expect(order).toEqual(['grant', 'schedule']);
  });

  it('không cấp hạn đặc cách khi không nhập số ngày', async () => {
    session.findComplaint.mockResolvedValue(complaint());
    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'SERVICE_CORRECTION',
      notes: 'Bù lượt khám.',
    });
    expect(session.grantMakeupGrace).not.toHaveBeenCalled();
  });

  it('từ chối gia hạn khám bù khi kết quả không hoàn lượt', async () => {
    session.findComplaint.mockResolvedValue(complaint());
    await expect(
      service.resolveComplaint(adminUser, 'c', {
        action: 'RESOLVE',
        outcome: 'NO_VIOLATION',
        notes: 'Không vi phạm.',
        makeupGraceDays: 3,
      }),
    ).rejects.toMatchObject({
      errorCode: 'COMPLAINT_MAKEUP_GRACE_NOT_ALLOWED',
    });
    expect(session.grantMakeupGrace).not.toHaveBeenCalled();
  });

  it('ACCEPTED_REASON (video) hoàn lượt, xếp lịch bù và cho phép gia hạn khám bù', async () => {
    findDisputedEncounter.mockResolvedValueOnce({
      id: encounterId,
      contractId,
      encounterType: 'TELEHEALTH',
      encounterStatus: 'DISPUTED',
      doctorCompletedAt: null,
    });
    session.findComplaint.mockResolvedValue(complaint());
    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'ACCEPTED_REASON',
      notes: 'Bác sĩ phẫu thuật đột xuất, gia đình đồng ý khám bù.',
      makeupGraceDays: 5,
    });
    expect(settleDisputedEncounter).toHaveBeenCalledWith(
      encounterId,
      'NO_SHOW',
      { contractId, encounterType: 'TELEHEALTH' },
    );
    expect(session.grantMakeupGrace).toHaveBeenCalledWith(
      contractId,
      5,
      expect.anything(),
    );
    expect(session.scheduleMakeupEncounter).toHaveBeenCalledTimes(1);
  });

  it('không gọi scheduleMakeupEncounter hai lần nếu ca đã rời DISPUTED', async () => {
    settleDisputedEncounter.mockResolvedValue(false);
    session.findComplaint.mockResolvedValue(complaint());
    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'SERVICE_CORRECTION',
      notes: 'Bù lượt khám.',
    });
    expect(session.scheduleMakeupEncounter).not.toHaveBeenCalled();
  });

  it('PLATFORM_SYSTEM_ERROR trên ca TELEHEALTH: hỗ trợ REFUND_ONLY và RESCHEDULE_MAKEUP + gửi email', async () => {
    findDisputedEncounter.mockResolvedValue({
      id: encounterId,
      contractId,
      encounterType: 'TELEHEALTH',
      encounterStatus: 'CONFIRMED',
      doctorCompletedAt: null,
    });
    session.findComplaint.mockResolvedValue(
      complaint({
        complaintCode: 'CMP-SYS-01',
        complaintCategory: 'PLATFORM_SYSTEM_ERROR',
        facilityReviewedAt: null,
      }),
    );

    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'SERVICE_CORRECTION',
      recoveryMode: 'REFUND_ONLY',
      notes: 'Lỗi máy chủ LiveKit, hoàn lại 1 lượt cho gia đình.',
    });
    expect(settlePlatformErrorEncounter).toHaveBeenCalledWith(encounterId, {
      contractId,
      encounterType: 'TELEHEALTH',
    });
    expect(session.scheduleMakeupEncounter).not.toHaveBeenCalled();
    expect(mailer.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'fam@example.com' }),
    );

    await service.resolveComplaint(adminUser, 'c', {
      action: 'RESOLVE',
      outcome: 'SERVICE_CORRECTION',
      recoveryMode: 'RESCHEDULE_MAKEUP',
      notes: 'Lỗi kết nối, xếp buổi khám Video bù cho gia đình.',
    });
    expect(session.scheduleMakeupEncounter).toHaveBeenCalledWith(encounterId, {
      complaintId: 'c0000000-0000-4000-8000-000000000001',
      complaintCode: 'CMP-SYS-01',
    });
  });
});

describe('PrismaComplaintsSession.scheduleMakeupEncounter', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('bỏ qua ngày bận / Chủ nhật, tạo ca CONFIRMED bù ở slot trống sớm nhất và gửi thông báo cho cả Gia đình và Bác sĩ', async () => {
    // Thứ Bảy 2026-12-12 10:00 VN => T+1 là Chủ Nhật 2026-12-13 (ngày nghỉ), T+2 là Thứ Hai 2026-12-14
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-12T03:00:00.000Z'));

    const createdEncounterId = 'makeup-enc-001';
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      encounter: {
        findUnique: jest.fn().mockResolvedValue({
          id: encounterId,
          contractId,
          doctorId: 'doc-1',
          encounterType: 'HOME_VISIT',
          category: 'PERIODIC_ROUTINE',
          visitScope: 'GROUP',
          participants: [{ patientId: 'pat-1' }, { patientId: 'pat-2' }],
          contract: {
            id: contractId,
            contractNumber: 'MC-2612-001',
            contractStatus: 'ACTIVE',
            careGroupName: 'Gia đình Minh Tuấn',
            startDate: new Date('2026-12-01T00:00:00.000Z'),
            endDate: new Date('2026-12-30T00:00:00.000Z'),
            servicePackage: { videoQuotaPolicy: 'FIXED' },
            familyUnit: { representativeUserId: 'rep-user-1' },
            doctor: { userId: 'doc-user-1', doctorName: 'BS. Lê Quang Minh' },
            members: [{ patientId: 'pat-1' }],
          },
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            doctorId: 'doc-1',
            contractId: 'other-contract',
            scheduledDate: new Date('2026-12-14T00:00:00.000Z'),
            scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
            slotWindow: 'MORNING',
          },
        ]),
        create: jest.fn().mockResolvedValue({ id: createdEncounterId }),
      },
      doctorSlotBooking: {
        deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({ id: 'slot-1' }),
      },
      medicalContract: {
        update: jest.fn().mockResolvedValue({ id: contractId }),
      },
      notification: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    } as any;

    const repoSession = new PrismaComplaintsSession(tx);
    const result = await repoSession.scheduleMakeupEncounter(encounterId, {
      complaintId: 'cmp-1',
      complaintCode: 'CMP-001',
    });

    expect(tx.doctorSlotBooking.deleteMany).toHaveBeenCalledWith({
      where: { encounterId },
    });
    expect(result).toEqual({
      makeupEncounterId: createdEncounterId,
      scheduledDate: new Date('2026-12-14T00:00:00.000Z'),
      slotWindow: 'AFTERNOON',
    });
    expect(tx.medicalContract.update).toHaveBeenCalledWith({
      where: { id: contractId },
      data: { remainingHomeVisits: { decrement: 1 } },
    });
    expect(tx.encounter.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          contractId,
          doctorId: 'doc-1',
          encounterStatus: 'CONFIRMED',
          slotWindow: 'AFTERNOON',
          scheduledDate: new Date('2026-12-14T00:00:00.000Z'),
        }),
      }),
    );
    expect(tx.doctorSlotBooking.create).toHaveBeenCalledWith({
      data: {
        doctorId: 'doc-1',
        slotDate: new Date('2026-12-14T00:00:00.000Z'),
        slotWindow: 'AFTERNOON',
        contractId,
        encounterId: createdEncounterId,
        visitType: 'HOME_VISIT',
        status: 'BOOKED',
      },
    });
    expect(tx.notification.createMany).toHaveBeenCalledTimes(1);
    const sentNotifs = tx.notification.createMany.mock.calls[0][0].data;
    expect(sentNotifs).toHaveLength(2);
    expect(sentNotifs.map((n: any) => n.userId)).toEqual([
      'rep-user-1',
      'doc-user-1',
    ]);
    expect(sentNotifs[0].content).toContain('14/12/2026');
    expect(sentNotifs[1].content).toContain('14/12/2026');
  });

  it('gửi thông báo fallback hoàn +1 lượt cho cả hai bên nếu hết slot trống trước khi hết hạn hợp đồng', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-28T03:00:00.000Z'));

    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      encounter: {
        findUnique: jest.fn().mockResolvedValue({
          id: encounterId,
          contractId,
          doctorId: 'doc-1',
          encounterType: 'HOME_VISIT',
          category: 'PERIODIC_ROUTINE',
          visitScope: 'INDIVIDUAL',
          participants: [{ patientId: 'pat-1' }],
          contract: {
            id: contractId,
            contractNumber: 'MC-2612-002',
            contractStatus: 'ACTIVE',
            careGroupName: 'Gia đình A',
            startDate: new Date('2026-12-01T00:00:00.000Z'),
            // endDate = 2026-12-29 => không có ngày trống từ 2026-12-29 (< endDate)
            endDate: new Date('2026-12-29T00:00:00.000Z'),
            servicePackage: { videoQuotaPolicy: 'FIXED' },
            familyUnit: { representativeUserId: 'rep-user-1' },
            doctor: { userId: 'doc-user-1', doctorName: 'BS. A' },
            members: [{ patientId: 'pat-1' }],
          },
        }),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
      },
      doctorSlotBooking: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
      },
      medicalContract: {
        update: jest.fn(),
      },
      notification: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    } as any;

    const repoSession = new PrismaComplaintsSession(tx);
    const result = await repoSession.scheduleMakeupEncounter(encounterId, {
      complaintId: 'cmp-2',
      complaintCode: 'CMP-002',
    });

    expect(result).toBeNull();
    expect(tx.encounter.create).not.toHaveBeenCalled();
    expect(tx.medicalContract.update).not.toHaveBeenCalled();
    expect(tx.notification.createMany).toHaveBeenCalledTimes(1);
    const sentNotifs = tx.notification.createMany.mock.calls[0][0].data;
    expect(sentNotifs).toHaveLength(2);
    expect(sentNotifs.map((n: any) => n.userId)).toEqual([
      'rep-user-1',
      'doc-user-1',
    ]);
    expect(sentNotifs[0].title).toContain('hoàn +1 lượt');
    expect(sentNotifs[1].title).toContain('hoàn lượt');
  });
});
