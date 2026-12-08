import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import type { StorageService } from '../../../core/services/storage.service';
import type {
  ComplaintDetail,
  ComplaintsSession,
  IComplaintsRepository,
} from '../repositories/interfaces/complaints.repository.interface';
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
  it.each(['WARNING', 'SERVICE_CORRECTION'])(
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
  let findDisputedEncounter: jest.Mock;

  beforeEach(() => {
    settleDisputedEncounter = jest.fn().mockResolvedValue(true);
    findDisputedEncounter = jest.fn().mockResolvedValue({
      id: encounterId,
      contractId,
      encounterType: 'HOME_VISIT',
      encounterStatus: 'DISPUTED',
      doctorCompletedAt: null,
    });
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
    } as jest.Mocked<ComplaintsSession>;
    const repository: IComplaintsRepository = {
      transaction: (work) => work(session),
    };
    service = new ComplaintsServiceImpl(
      repository,
      {} as unknown as StorageService,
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
});
