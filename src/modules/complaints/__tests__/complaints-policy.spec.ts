import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import type { StorageService } from '../../../core/services/storage.service';
import type {
  ComplaintDetail,
  ComplaintsSession,
  IComplaintsRepository,
} from '../repositories/interfaces/complaints.repository.interface';
import { ComplaintsServiceImpl } from '../services/impl/complaints.service.impl';
import {
  FACILITY_REVIEW_SLA_MS,
  allowedContractCategories,
  isHiddenPlatformComplaint,
} from '../utils/complaint-policy';

const admin: AuthenticatedUser = { id: 'admin', role: 'ADMIN', familyUnitId: null };
const family: AuthenticatedUser = { id: 'family', role: 'FAMILY_REP', familyUnitId: 'fu' };
const doctor: AuthenticatedUser = { id: 'doctor', role: 'DOCTOR', familyUnitId: null };
const facility: AuthenticatedUser = {
  id: 'facility',
  role: 'HEALTHCARE_FACILITY',
  familyUnitId: null,
};

const contract = {
  id: 'contract-1',
  contractNumber: 'HD-1',
  familyUnit: { representativeUserId: 'family' },
  facility: { userId: 'facility', facilityName: 'CSYT' },
  doctor: { userId: 'doctor', doctorName: 'BS' },
};

function complaint(overrides: Record<string, unknown> = {}): ComplaintDetail {
  return {
    id: 'c1',
    complaintCode: 'CP-1',
    complaintCategory: 'CLINICAL_QUALITY',
    complainantUserId: 'family',
    complainantUser: { id: 'family', role: 'FAMILY_REP' },
    status: 'INVESTIGATING',
    facilityReviewedAt: null,
    contract,
    messages: [],
    ...overrides,
  } as unknown as ComplaintDetail;
}

describe('Chính sách khiếu nại (lỗi 1, 2, 3)', () => {
  let session: jest.Mocked<ComplaintsSession>;
  let findInvestigatedAt: jest.Mock;
  let service: ComplaintsServiceImpl;

  beforeEach(() => {
    findInvestigatedAt = jest.fn();
    session = {
      findContract: jest.fn(),
      encounterBelongsToContract: jest.fn(),
      createComplaint: jest.fn(),
      findComplaint: jest.fn(),
      listComplaints: jest.fn().mockResolvedValue({ items: [], total: 0 }),
      updateComplaint: jest.fn().mockResolvedValue({ id: 'c1' }),
      recordComplaintEvent: jest.fn(),
      markEncounterDisputed: jest.fn(),
      findInvestigatedAt,
    } as jest.Mocked<ComplaintsSession>;
    const repository: IComplaintsRepository = {
      transaction: (work) => work(session),
    };
    service = new ComplaintsServiceImpl(repository, {
      objectExists: jest.fn().mockResolvedValue(true),
    } as unknown as StorageService);
  });

  describe('Lỗi 1 – Admin giải quyết khi CSYT im lặng', () => {
    const dto = {
      action: 'RESOLVE',
      outcome: 'WARNING',
      notes: 'Giải quyết theo hồ sơ hiện có của gia đình.',
    };

    it('từ chối khi chưa quá 24 giờ kể từ lúc xác nhận', async () => {
      session.findComplaint.mockResolvedValue(complaint());
      findInvestigatedAt.mockResolvedValue(
        new Date(Date.now() - FACILITY_REVIEW_SLA_MS + 60_000),
      );
      await expect(
        service.resolveComplaint(admin, 'c1', { ...dto, skipFacilityReview: true }),
      ).rejects.toMatchObject({
        errorCode: 'COMPLAINT_FACILITY_REVIEW_SLA_NOT_ELAPSED',
        status: 409,
      });
      expect(session.updateComplaint).not.toHaveBeenCalled();
    });

    it('từ chối khi không xác định được thời điểm xác nhận', async () => {
      session.findComplaint.mockResolvedValue(complaint());
      findInvestigatedAt.mockResolvedValue(null);
      await expect(
        service.resolveComplaint(admin, 'c1', { ...dto, skipFacilityReview: true }),
      ).rejects.toMatchObject({
        errorCode: 'COMPLAINT_FACILITY_REVIEW_SLA_NOT_ELAPSED',
      });
    });

    it('cho phép sau 24 giờ và ghi chú rõ lý do trong kết luận', async () => {
      session.findComplaint.mockResolvedValue(complaint());
      findInvestigatedAt.mockResolvedValue(
        new Date(Date.now() - FACILITY_REVIEW_SLA_MS - 60_000),
      );
      await service.resolveComplaint(admin, 'c1', { ...dto, skipFacilityReview: true });
      expect(session.updateComplaint).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({
          status: 'RESOLVED',
          resolutionNotes: expect.stringContaining('chưa gửi biên bản xác minh sau 24 giờ'),
        }),
      );
    });

    it('không có cờ skipFacilityReview thì vẫn bắt buộc có biên bản CSYT', async () => {
      session.findComplaint.mockResolvedValue(complaint());
      await expect(service.resolveComplaint(admin, 'c1', dto)).rejects.toMatchObject({
        errorCode: 'COMPLAINT_FACILITY_REVIEW_REQUIRED',
      });
    });

    it('khi CSYT đã gửi biên bản thì không cần cờ và ghi chú giữ nguyên', async () => {
      session.findComplaint.mockResolvedValue(
        complaint({ facilityReviewedAt: new Date() }),
      );
      await service.resolveComplaint(admin, 'c1', dto);
      expect(session.updateComplaint).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ resolutionNotes: dto.notes }),
      );
    });

    it('chi tiết khiếu nại trả hạn gửi biên bản 24 giờ khi đang xác minh', async () => {
      const at = new Date('2026-12-10T00:00:00Z');
      session.findComplaint.mockResolvedValue(complaint());
      findInvestigatedAt.mockResolvedValue(at);
      const detail = await service.getComplaintDetail(admin, 'c1');
      expect(detail.investigatedAt).toEqual(at);
      expect(detail.facilityReviewDueAt).toEqual(
        new Date(at.getTime() + FACILITY_REVIEW_SLA_MS),
      );
    });
  });

  describe('Lỗi 2 – ẩn khiếu nại lỗi nền tảng khỏi CSYT và bác sĩ', () => {
    const platform = complaint({ complaintCategory: 'PLATFORM_SYSTEM_ERROR' });

    it.each([doctor, facility])('$role nhận 404 khi xem chi tiết', async (actor) => {
      session.findComplaint.mockResolvedValue(platform);
      await expect(service.getComplaintDetail(actor, 'c1')).rejects.toThrow(
        'Không tìm thấy khiếu nại.',
      );
    });

    it('gia đình gửi và Admin vẫn xem được', async () => {
      session.findComplaint.mockResolvedValue(platform);
      await expect(service.getComplaintDetail(family, 'c1')).resolves.toBeDefined();
      await expect(service.getComplaintDetail(admin, 'c1')).resolves.toBeDefined();
    });

    it('bác sĩ tự gửi phản ánh lỗi nền tảng vẫn xem được hồ sơ của mình', async () => {
      session.findComplaint.mockResolvedValue(
        complaint({
          complaintCategory: 'PLATFORM_SYSTEM_ERROR',
          complainantUserId: 'doctor',
          complainantUser: { id: 'doctor', role: 'DOCTOR' },
        }),
      );
      await expect(service.getComplaintDetail(doctor, 'c1')).resolves.toBeDefined();
    });

    it('không tải được bằng chứng của hồ sơ bị ẩn', async () => {
      session.findComplaint.mockResolvedValue(platform);
      await expect(
        service.downloadComplaintEvidence(facility, 'c1', 'x/complaints/a.png'),
      ).rejects.toThrow('Không tìm thấy khiếu nại.');
    });

    it.each([doctor, facility])('danh sách của $role được lọc bỏ loại này', async (actor) => {
      await service.listComplaints(actor, {});
      const where = session.listComplaints.mock.calls[0][0];
      expect(JSON.stringify(where)).toContain('PLATFORM_SYSTEM_ERROR');
      expect(JSON.stringify(where)).toContain(actor.id);
    });

    it('danh sách của gia đình và Admin không bị lọc thêm', async () => {
      await service.listComplaints(family, {});
      await service.listComplaints(admin, {});
      for (const call of session.listComplaints.mock.calls) {
        expect(JSON.stringify(call[0])).not.toContain('PLATFORM_SYSTEM_ERROR');
      }
    });

    it('isHiddenPlatformComplaint không ẩn các danh mục khác', () => {
      expect(
        isHiddenPlatformComplaint(
          { complaintCategory: 'CLINICAL_QUALITY', complainantUserId: 'family' },
          doctor,
        ),
      ).toBe(false);
    });
  });

  describe('Lỗi 3 – danh mục theo vai trò', () => {
    const base = {
      contractId: 'contract-1',
      description: 'Nội dung khiếu nại đủ dài để hợp lệ.',
    };

    it.each([
      [family, 'FAMILY_NO_SHOW'],
      [family, 'B2B_PRICING_DISPUTE'],
      [doctor, 'DOCTOR_ABSENT'],
      [doctor, 'CLINICAL_QUALITY'],
    ])('%# từ chối danh mục %s không thuộc vai trò', async (actor, category) => {
      await expect(
        service.submitIncidentComplaint(actor, { ...base, category }),
      ).rejects.toMatchObject({
        errorCode: 'COMPLAINT_CATEGORY_NOT_ALLOWED_FOR_ROLE',
        status: 400,
      });
      expect(session.findContract).not.toHaveBeenCalled();
      expect(session.createComplaint).not.toHaveBeenCalled();
    });

    it('chấp nhận danh mục đúng vai trò', async () => {
      session.findContract.mockResolvedValue(contract as never);
      session.createComplaint.mockResolvedValue({ id: 'c1' } as never);
      await service.submitIncidentComplaint(doctor, {
        ...base,
        category: 'FAMILY_UNCOOPERATIVE',
      });
      await service.submitIncidentComplaint(family, {
        ...base,
        category: 'CLINICAL_QUALITY',
      });
      expect(session.createComplaint).toHaveBeenCalledTimes(2);
    });

    it('danh sách danh mục khớp với giao diện', () => {
      expect(allowedContractCategories('FAMILY_REP')).toContain('DOCTOR_ABSENT');
      expect(allowedContractCategories('DOCTOR')).toContain('FAMILY_NO_SHOW');
      expect(allowedContractCategories('ADMIN')).toEqual([]);
    });
  });
});

describe('Lỗi nền tảng không còn là khiếu nại', () => {
  it.each([
    ['FAMILY_REP', 'family'],
    ['DOCTOR', 'doctor'],
  ])('%s gửi PLATFORM_SYSTEM_ERROR bị từ chối, hướng sang báo lỗi kỹ thuật', async (_role, who) => {
    const repository: IComplaintsRepository = {
      transaction: (work) => work({} as ComplaintsSession),
    };
    const service = new ComplaintsServiceImpl(repository, {} as unknown as StorageService);
    const actor = who === 'family' ? family : doctor;
    await expect(async () =>
      service.submitIncidentComplaint(actor, {
        contractId: 'contract-1',
        category: 'PLATFORM_SYSTEM_ERROR',
        description: 'Gọi video bị mất tiếng liên tục.',
      }),
    ).rejects.toMatchObject({
      errorCode: 'COMPLAINT_PLATFORM_ERROR_USE_TECHNICAL_ISSUE',
      status: 400,
    });
  });

  it('CSYT gửi PLATFORM_SYSTEM_ERROR cho hợp đồng B2B cũng bị từ chối', async () => {
    const repository: IComplaintsRepository = {
      transaction: (work) => work({} as ComplaintsSession),
    };
    const service = new ComplaintsServiceImpl(repository, {} as unknown as StorageService);
    await expect(async () =>
      service.submitIncidentComplaint(facility, {
        b2bContractId: 'b2b-1',
        category: 'PLATFORM_SYSTEM_ERROR',
        description: 'Hệ thống lưu hồ sơ bị lỗi liên tục.',
      }),
    ).rejects.toMatchObject({
      errorCode: 'COMPLAINT_PLATFORM_ERROR_USE_TECHNICAL_ISSUE',
    });
  });
});
