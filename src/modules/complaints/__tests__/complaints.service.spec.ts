import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import type { StorageService } from '../../../core/services/storage.service';
import type {
  ComplaintContract,
  ComplaintDetail,
  ComplaintsSession,
  IComplaintsRepository,
} from '../repositories/interfaces/complaints.repository.interface';
import { ComplaintsServiceImpl } from '../services/impl/complaints.service.impl';
import { PrismaComplaintsSession } from '../repositories/impl/complaints.repository.impl';

const familyUser: AuthenticatedUser = {
  id: '11111111-1111-4111-8111-111111111111',
  role: 'FAMILY_REP',
  familyUnitId: '22222222-2222-4222-8222-222222222222',
};
const facilityUser: AuthenticatedUser = {
  id: '33333333-3333-4333-8333-333333333333',
  role: 'HEALTHCARE_FACILITY',
  familyUnitId: null,
};
const adminUser: AuthenticatedUser = {
  id: '44444444-4444-4444-8444-444444444444',
  role: 'ADMIN',
  familyUnitId: null,
};

const baseContract = {
  id: '55555555-5555-4555-8555-555555555555',
  contractNumber: 'HD-4P-2026-0001',
  familyId: familyUser.familyUnitId!,
  facilityId: '66666666-6666-4666-8666-666666666666',
  doctorId: '77777777-7777-4777-8777-777777777777',
  familyUnit: { representativeUserId: familyUser.id },
  facility: { userId: facilityUser.id, facilityName: 'Phòng khám FamiDoc' },
  doctor: {
    userId: '88888888-8888-4888-8888-888888888888',
    doctorName: 'BS. Nguyễn Văn B',
  },
} as unknown as ComplaintContract;

describe('ComplaintsServiceImpl', () => {
  let session: jest.Mocked<ComplaintsSession>;
  let storage: jest.Mocked<Pick<StorageService, 'objectExists' | 'uploadFile'>>;
  let service: ComplaintsServiceImpl;

  beforeEach(() => {
    session = {
      findContract: jest.fn(),
      encounterBelongsToContract: jest.fn(),
      createComplaint: jest.fn(),
      findComplaint: jest.fn(),
      listComplaints: jest.fn(),
      updateComplaint: jest.fn(),
      recordComplaintEvent: jest.fn(),
      markEncounterDisputed: jest.fn(),
    };
    const repository: IComplaintsRepository = {
      transaction: (work) => work(session),
    };
    storage = {
      objectExists: jest.fn().mockResolvedValue(true),
      uploadFile: jest
        .fn()
        .mockResolvedValue(`${familyUser.id}/complaints/123-bang-chung.png`),
    };
    service = new ComplaintsServiceImpl(
      repository,
      storage as unknown as StorageService,
    );
  });

  it('scopes listComplaints to the family representative contracts', async () => {
    session.listComplaints.mockResolvedValue({ items: [], total: 0 });
    const result = await service.listComplaints(familyUser, {
      status: 'RESOLVED',
      page: 2,
      limit: 10,
    });

    expect(session.listComplaints.mock.calls).toEqual([
      [
        {
          status: 'RESOLVED',
          contract: { familyUnit: { representativeUserId: familyUser.id } },
        },
        10,
        10,
      ],
    ]);
    expect(result).toEqual({ items: [], total: 0, page: 2, limit: 10 });
  });

  it('scopes listComplaints to specific contractId when provided by FAMILY_REP', async () => {
    session.listComplaints.mockResolvedValue({ items: [], total: 0 });
    await service.listComplaints(familyUser, {
      contractId: '11111111-1111-4111-8111-111111111111',
      page: 1,
      limit: 20,
    });

    expect(session.listComplaints).toHaveBeenCalledWith(
      {
        contract: {
          familyUnit: { representativeUserId: familyUser.id },
          id: '11111111-1111-4111-8111-111111111111',
        },
      },
      0,
      20,
    );
  });

  it('uploads valid complaint evidence under actor complaint namespace', async () => {
    const file = {
      originalname: 'proof.png',
      mimetype: 'image/png',
      buffer: Buffer.from([1, 2, 3]),
    } as Express.Multer.File;

    const uploaded = await service.uploadComplaintEvidence(familyUser, file);
    expect(storage.uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({ originalname: 'bang-chung.png' }),
      `${familyUser.id}/complaints`,
    );
    expect(uploaded.evidenceKey).toBe(
      `${familyUser.id}/complaints/123-bang-chung.png`,
    );
  });

  it('rejects unsupported file type and unauthorized role on evidence upload', async () => {
    await expect(
      service.uploadComplaintEvidence(
        { id: '00000000-0000-4000-8000-000000000000', role: 'PATIENT' } as unknown as AuthenticatedUser,
        {
          originalname: 'proof.png',
          mimetype: 'image/png',
          buffer: Buffer.from([1]),
        } as Express.Multer.File,
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.uploadComplaintEvidence(familyUser, {
        originalname: 'script.exe',
        mimetype: 'application/octet-stream',
        buffer: Buffer.from([1]),
      } as Express.Multer.File),
    ).rejects.toThrow(BadRequestException);
  });

  it('returns safe contract display info in getComplaintDetail for family owner', async () => {
    const complaint = {
      id: '99999999-9999-4999-8999-999999999999',
      complaintCode: 'CPTEST01',
      contractId: baseContract.id,
      complaintCategory: 'UNAUTHORIZED_FEE',
      description: 'Thu thêm phụ phí không có trong hợp đồng.',
      status: 'RESOLVED',
      facilityResponse: 'CSYT đã xác minh và nhắc nhở điều dưỡng.',
      resolutionOutcome: 'WARNING',
      resolutionNotes: 'Ban quản trị đã nhắc nhở và chấn chỉnh quy trình.',
      contract: baseContract,
    } as unknown as ComplaintDetail;
    session.findComplaint.mockResolvedValue(complaint);

    const detail = await service.getComplaintDetail(familyUser, complaint.id);
    expect(detail).toMatchObject({
      complaintCode: 'CPTEST01',
      resolutionOutcome: 'WARNING',
      resolutionNotes: 'Ban quản trị đã nhắc nhở và chấn chỉnh quy trình.',
      contract: {
        contractNumber: 'HD-4P-2026-0001',
        facility: { facilityName: 'Phòng khám FamiDoc' },
        doctor: { doctorName: 'BS. Nguyễn Văn B' },
      },
    });
  });

  it('requires facility response before Admin can resolve a complaint', async () => {
    const complaint = {
      id: '99999999-9999-4999-8999-999999999999',
      status: 'INVESTIGATING',
      facilityReviewedAt: null,
      contract: baseContract,
    } as unknown as ComplaintDetail;
    session.findComplaint.mockResolvedValue(complaint);

    await expect(
      service.resolveComplaint(adminUser, complaint.id, {
        action: 'RESOLVE',
        outcome: 'WARNING',
        notes: 'Cần xác minh từ CSYT trước khi ra phán quyết.',
      }),
    ).rejects.toMatchObject({
      errorCode: 'COMPLAINT_FACILITY_REVIEW_REQUIRED',
      status: 409,
    });
  });

  it('cho phép Admin xem/tải tệp bằng chứng thuộc hồ sơ khiếu nại và chặn khóa lạ hoặc người ngoài', async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const evidenceKey = `${familyUser.id}/complaints/1796712599071-556843188.png`;
    const complaint = {
      id: '99999999-9999-4999-8999-999999999999',
      complaintCode: 'CP-NGUYENVANA-001',
      status: 'INVESTIGATING',
      evidenceAttachments: [evidenceKey],
      contract: baseContract,
    } as unknown as ComplaintDetail;

    const session = {
      findComplaint: async () => complaint,
    } as unknown as ComplaintsSession;
    const repo: IComplaintsRepository = {
      transaction: (work) => work(session),
    };
    const storage = {
      downloadFile: async () => ({ bytes: pngBytes, contentType: 'image/png' }),
    } as unknown as StorageService;

    const service = new ComplaintsServiceImpl(repo, storage);

    const downloaded = await service.downloadComplaintEvidence(
      adminUser,
      complaint.id,
      evidenceKey,
    );
    expect(downloaded.mimeType).toBe('image/png');
    expect(downloaded.fileName).toBe('1796712599071-556843188.png');
    expect(downloaded.buffer.equals(pngBytes)).toBe(true);

    await expect(
      service.downloadComplaintEvidence(
        adminUser,
        complaint.id,
        `${familyUser.id}/complaints/other.png`,
      ),
    ).rejects.toThrow(NotFoundException);

    const outsider: AuthenticatedUser = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      role: 'FAMILY_REP',
      familyUnitId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    };
    await expect(
      service.downloadComplaintEvidence(outsider, complaint.id, evidenceKey),
    ).rejects.toThrow(NotFoundException);
  });

  it('cho phép Bác sĩ gửi giải trình kèm bằng chứng ở bước INVESTIGATING và Gia đình xác nhận đóng hồ sơ khi RESOLVED', async () => {
    const doctorUser: AuthenticatedUser = {
      id: '88888888-8888-4888-8888-888888888888',
      role: 'DOCTOR',
      familyUnitId: null,
    };
    const doctorEvidenceKey = `${doctorUser.id}/complaints/check-in.png`;
    let currentComplaint = {
      id: '99999999-9999-4999-8999-999999999998',
      complaintCode: 'CP-NGUYENVANA-003',
      status: 'INVESTIGATING',
      evidenceAttachments: [],
      doctorResponse: null,
      doctorEvidenceAttachments: null,
      doctorRespondedAt: null,
      facilityReviewedAt: null,
      resolutionOutcome: null,
      contract: baseContract,
    } as unknown as ComplaintDetail;

    const events: string[] = [];
    const session = {
      findComplaint: async () => currentComplaint,
      updateComplaint: async (_id: string, data: Record<string, unknown>) => {
        currentComplaint = { ...currentComplaint, ...data } as ComplaintDetail;
        return currentComplaint;
      },
      recordComplaintEvent: async (
        _actorId: string,
        _id: string,
        action: string,
      ) => {
        events.push(action);
      },
    } as unknown as ComplaintsSession;
    const repo: IComplaintsRepository = {
      transaction: (work) => work(session),
    };
    const storage = {
      objectExists: async (key: string) => key === doctorEvidenceKey,
    } as unknown as StorageService;

    const service = new ComplaintsServiceImpl(repo, storage);

    const explained = await service.resolveComplaint(
      doctorUser,
      currentComplaint.id,
      {
        action: 'DOCTOR_RESPONSE',
        notes: 'Bác sĩ đã đến đúng giờ nhưng không liên lạc được qua điện thoại.',
        evidenceKeys: [doctorEvidenceKey],
      },
    );
    expect(explained.doctorResponse).toContain('đến đúng giờ');
    expect(explained.doctorEvidenceAttachments).toEqual([doctorEvidenceKey]);
    expect(events).toContain('COMPLAINT_DOCTOR_RESPONSE');

    // Chuyển sang RESOLVED rồi để Gia đình tự xác nhận đóng hồ sơ
    currentComplaint = {
      ...currentComplaint,
      status: 'RESOLVED',
      resolutionOutcome: 'NO_VIOLATION',
    } as ComplaintDetail;

    const closed = await service.resolveComplaint(
      familyUser,
      currentComplaint.id,
      { action: 'CLOSE' },
    );
    expect(closed.status).toBe('CLOSED');
    expect(events).toContain('FAMILY_CONFIRM_CLOSE_COMPLAINT');
  });

  it('chiều Bác sĩ phản ánh Gia đình: CSYT chỉ nắm bắt (không gửi biên bản), Gia đình giải trình, Admin phán quyết trực tiếp và Bác sĩ xác nhận đóng', async () => {
    const doctorUser: AuthenticatedUser = {
      id: '88888888-8888-4888-8888-888888888888',
      role: 'DOCTOR',
      familyUnitId: null,
    };
    const familyEvidenceKey = `${familyUser.id}/complaints/family-proof.png`;
    let currentComplaint = {
      id: '99999999-9999-4999-8999-999999999997',
      complaintCode: 'CP-NGUYENVANA-004',
      status: 'INVESTIGATING',
      complainantUserId: doctorUser.id,
      complainantUser: {
        id: doctorUser.id,
        fullName: 'BS. Nguyễn Văn B',
        role: 'DOCTOR',
      },
      evidenceAttachments: [],
      familyResponse: null,
      familyEvidenceAttachments: null,
      familyRespondedAt: null,
      facilityReviewedAt: null,
      resolutionOutcome: null,
      contract: baseContract,
    } as unknown as ComplaintDetail;

    const events: string[] = [];
    const session = {
      findComplaint: async () => currentComplaint,
      updateComplaint: async (_id: string, data: Record<string, unknown>) => {
        currentComplaint = { ...currentComplaint, ...data } as ComplaintDetail;
        return currentComplaint;
      },
      recordComplaintEvent: async (
        _actorId: string,
        _id: string,
        action: string,
      ) => {
        events.push(action);
      },
    } as unknown as ComplaintsSession;
    const repo: IComplaintsRepository = {
      transaction: (work) => work(session),
    };
    const storage = {
      objectExists: async (key: string) => key === familyEvidenceKey,
    } as unknown as StorageService;

    const service = new ComplaintsServiceImpl(repo, storage);

    // 1. CSYT không thể gửi biên bản xác minh cho đơn do bác sĩ gửi (chỉ xem để nắm bắt)
    await expect(
      service.resolveComplaint(facilityUser, currentComplaint.id, {
        action: 'FACILITY_RESPONSE',
        notes: 'CSYT thử gửi xác minh cho đơn bác sĩ phản ánh gia đình.',
      }),
    ).rejects.toThrow(ConflictException);

    // 2. Gia đình gửi giải trình + bằng chứng trực tiếp cho Admin
    const withFamilyExplanation = await service.resolveComplaint(
      familyUser,
      currentComplaint.id,
      {
        action: 'FAMILY_RESPONSE',
        notes: 'Gia đình có việc đột xuất đã nhắn báo bác sĩ xin dời lịch khám.',
        evidenceKeys: [familyEvidenceKey],
      },
    );
    expect(withFamilyExplanation.familyResponse).toContain('việc đột xuất');
    expect(withFamilyExplanation.familyEvidenceAttachments).toEqual([
      familyEvidenceKey,
    ]);
    expect(events).toContain('COMPLAINT_FAMILY_RESPONSE');

    // 3. Admin ra phán quyết trực tiếp KHÔNG cần facilityReviewedAt
    const resolved = await service.resolveComplaint(
      adminUser,
      currentComplaint.id,
      {
        action: 'RESOLVE',
        outcome: 'NO_VIOLATION',
        notes: 'Hai bên hiểu lầm lịch hẹn, đã thống nhất lại khung giờ khám mới.',
      },
    );
    expect(resolved.status).toBe('RESOLVED');

    // 4. Bác sĩ (người gửi phản ánh) xác nhận đồng ý & đóng hồ sơ
    const closed = await service.resolveComplaint(
      doctorUser,
      currentComplaint.id,
      { action: 'CLOSE' },
    );
    expect(closed.status).toBe('CLOSED');
    expect(events).toContain('DOCTOR_CONFIRM_CLOSE_COMPLAINT');
  });

  it('nhánh Lỗi hệ thống / nền tảng (PLATFORM_SYSTEM_ERROR): Admin giải quyết trực tiếp cho gia đình không cần CSYT/Bác sĩ xác minh', async () => {
    const doctorUser: AuthenticatedUser = {
      id: '88888888-8888-4888-8888-888888888888',
      role: 'DOCTOR',
      familyUnitId: null,
    };
    let currentComplaint = {
      id: '99999999-9999-4999-8999-999999999995',
      complaintCode: 'CP-NGUYENVANA-005',
      complaintCategory: 'PLATFORM_SYSTEM_ERROR',
      status: 'INVESTIGATING',
      complainantUserId: familyUser.id,
      complainantUser: {
        id: familyUser.id,
        fullName: 'Nguyễn Văn A',
        role: 'FAMILY_REP',
      },
      evidenceAttachments: [],
      doctorRespondedAt: null,
      facilityReviewedAt: null,
      resolutionOutcome: null,
      contract: baseContract,
    } as unknown as ComplaintDetail;

    const events: string[] = [];
    const session = {
      findComplaint: async () => currentComplaint,
      updateComplaint: async (_id: string, data: Record<string, unknown>) => {
        currentComplaint = { ...currentComplaint, ...data } as ComplaintDetail;
        return currentComplaint;
      },
      recordComplaintEvent: async (
        _actorId: string,
        _id: string,
        action: string,
      ) => {
        events.push(action);
      },
    } as unknown as ComplaintsSession;
    const repo: IComplaintsRepository = {
      transaction: (work) => work(session),
    };
    const storage = {
      objectExists: async () => true,
    } as unknown as StorageService;

    const service = new ComplaintsServiceImpl(repo, storage);

    // CSYT và Bác sĩ không xem và không xử lý lỗi hệ thống nền tảng của gia đình (hồ sơ bị ẩn → 404)
    await expect(
      service.resolveComplaint(facilityUser, currentComplaint.id, {
        action: 'FACILITY_RESPONSE',
        notes: 'CSYT thử xác minh lỗi hệ thống nền tảng.',
      }),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.resolveComplaint(doctorUser, currentComplaint.id, {
        action: 'DOCTOR_RESPONSE',
        notes: 'Bác sĩ thử giải trình lỗi hệ thống nền tảng.',
      }),
    ).rejects.toThrow(NotFoundException);

    // Admin gửi kết quả giải quyết trực tiếp cho gia đình KHÔNG cần facilityReviewedAt
    const resolved = await service.resolveComplaint(
      adminUser,
      currentComplaint.id,
      {
        action: 'RESOLVE',
        outcome: 'SERVICE_CORRECTION',
        notes: 'Admin đã khắc phục lỗi hệ thống đặt lịch và cập nhật lại buổi khám cho gia đình.',
      },
    );
    expect(resolved.status).toBe('RESOLVED');
    expect(events).toContain('RESOLVE_COMPLAINT');
  });

  it('nhánh CSYT gửi khiếu nại HĐ 2 bên B2B lên nền tảng: trao đổi 2 chiều CSYT ↔ Admin, Admin giải quyết trực tiếp và CSYT xác nhận đóng', async () => {
    const b2bContract = {
      id: '88888888-8888-4888-8888-888888888888',
      contractCode: 'B2B-2026-001',
      facilityId: 'fac-1',
      status: 'REVISION_REQUESTED',
      platformCommissionRate: 15,
      facilityRevenueRate: 85,
      startDate: new Date('2026-01-01'),
      endDate: new Date('2026-12-31'),
      revisionReason: 'Cần thống nhất lại hạng CSYT và phụ thu gói.',
      facility: {
        id: 'fac-1',
        userId: facilityUser.id,
        facilityName: 'Bệnh viện Đa khoa Ánh Dương',
        facilityTier: 'PREMIUM_PRIVATE',
        hospitalGrade: 'GRADE_1',
        user: { id: facilityUser.id, fullName: 'Bệnh viện Đa khoa Ánh Dương' },
      },
    };
    const b2bComplaintId = '77777777-7777-4777-8777-777777777777';
    let currentComplaint: Record<string, unknown> = {
      id: b2bComplaintId,
      complaintCode: 'CP-BENHVIEN-001',
      contractId: null,
      b2bContractId: b2bContract.id,
      complainantUserId: facilityUser.id,
      targetUserId: null,
      complaintCategory: 'B2B_PRICING_DISPUTE',
      description: 'Đề nghị xem xét lại hạng CSYT Hạng I và mức phụ thu gói khám.',
      evidenceAttachments: [],
      status: 'SUBMITTED',
      complainantUser: {
        id: facilityUser.id,
        fullName: 'Bệnh viện Đa khoa Ánh Dương',
        role: 'HEALTHCARE_FACILITY',
      },
      contract: null,
      b2bContract,
      messages: [],
    };
    const postedMessages: Array<Record<string, unknown>> = [];
    session.findB2bContract = jest.fn().mockResolvedValue(b2bContract);
    session.findComplaintCodesByPrefix = jest.fn().mockResolvedValue([]);
    session.createComplaint = jest.fn().mockResolvedValue(currentComplaint);
    session.recordB2bComplaintEvent = jest.fn().mockResolvedValue(undefined);
    session.findComplaint = jest
      .fn()
      .mockImplementation(() => Promise.resolve(currentComplaint));
    session.updateComplaint = jest.fn().mockImplementation((_id, data) => {
      currentComplaint = { ...currentComplaint, ...data };
      return Promise.resolve(currentComplaint);
    });
    session.createComplaintMessage = jest.fn().mockImplementation((data) => {
      const msg = {
        id: `msg-${postedMessages.length + 1}`,
        ...data,
        createdAt: new Date(),
        senderUser: {
          id: data.senderUserId,
          fullName: data.senderRole === 'ADMIN' ? 'Admin' : 'Bệnh viện Ánh Dương',
          role: data.senderRole,
        },
      };
      postedMessages.push(msg);
      return Promise.resolve(msg);
    });

    // 1. CSYT gửi khiếu nại HĐ 2 bên
    const created = await service.submitIncidentComplaint(facilityUser, {
      b2bContractId: b2bContract.id,
      category: 'B2B_PRICING_DISPUTE',
      description: 'Đề nghị xem xét lại hạng CSYT Hạng I và mức phụ thu gói khám.',
    });
    expect(created.id).toBe(b2bComplaintId);
    expect(session.recordB2bComplaintEvent).toHaveBeenCalledWith(
      facilityUser.id,
      b2bComplaintId,
      'SUBMIT_B2B_COMPLAINT',
      b2bContract,
    );

    // 2. Admin phản hồi tin nhắn lần đầu -> tự chuyển SUBMITTED -> INVESTIGATING
    await service.postComplaintMessage(adminUser, b2bComplaintId, {
      body: 'Nền tảng đã nhận hồ sơ, đề xuất áp dụng phụ thu hạng Bệnh viện tư cao cấp.',
    });
    expect(currentComplaint.status).toBe('INVESTIGATING');
    expect(postedMessages).toHaveLength(1);

    // 3. CSYT trao đổi lại để thống nhất giá chung
    await service.postComplaintMessage(facilityUser, b2bComplaintId, {
      body: 'CSYT đồng ý với phương án phụ thu mới, đề nghị cập nhật bản hợp đồng 2 bên.',
    });
    expect(postedMessages).toHaveLength(2);

    // 4. Admin gửi kết quả giải quyết trực tiếp (không cần facilityReviewedAt)
    await service.resolveComplaint(adminUser, b2bComplaintId, {
      action: 'RESOLVE',
      outcome: 'SERVICE_CORRECTION',
      notes: 'Hai bên đã thống nhất hạng CSYT và mức giá gói, đã cập nhật hợp đồng 2 bên.',
    });
    expect(currentComplaint.status).toBe('RESOLVED');

    // 5. CSYT xác nhận đồng ý & đóng hồ sơ
    await service.resolveComplaint(facilityUser, b2bComplaintId, {
      action: 'CLOSE',
    });
    expect(currentComplaint.status).toBe('CLOSED');
  });
});

describe('PrismaComplaintsSession notification integrity', () => {
  it('recordComplaintEvent(): luôn dùng referenceId = complaintId cho 4 vai trò và loại actorId', async () => {
    const tx = {
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
      notification: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: adminUser.id }]),
      },
    };
    const session = new PrismaComplaintsSession(tx as any);
    const complaintId = '99999999-9999-4999-8999-999999999901';

    await session.recordComplaintEvent(
      familyUser.id,
      complaintId,
      'SUBMIT_INCIDENT_COMPLAINT',
      baseContract,
    );

    expect(tx.notification.createMany).toHaveBeenNthCalledWith(1, {
      data: [
        expect.objectContaining({
          userId: facilityUser.id,
          type: 'COMPLAINT',
          referenceId: complaintId,
        }),
        expect.objectContaining({
          userId: baseContract.doctor!.userId,
          type: 'COMPLAINT',
          referenceId: complaintId,
        }),
      ],
    });
    expect(tx.notification.createMany).toHaveBeenNthCalledWith(2, {
      data: [
        expect.objectContaining({
          userId: adminUser.id,
          type: 'COMPLAINT',
          referenceId: complaintId,
        }),
      ],
    });
    expect(tx.user.findMany).toHaveBeenCalledWith({
      where: { role: 'ADMIN', status: 'ACTIVE', id: { not: familyUser.id } },
      select: { id: true },
    });
  });

  it('recordB2bComplaintEvent(): luôn dùng referenceId = complaintId và loại actorId', async () => {
    const tx = {
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-2' }) },
      notification: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: adminUser.id }]),
      },
    };
    const session = new PrismaComplaintsSession(tx as any);
    const complaintId = '99999999-9999-4999-8999-999999999902';

    await session.recordB2bComplaintEvent(
      facilityUser.id,
      complaintId,
      'SUBMIT_B2B_COMPLAINT',
      {
        id: 'b2b-1',
        contractCode: 'B2B-2026-001',
        facility: {
          userId: facilityUser.id,
          facilityName: 'Bệnh viện Ánh Dương',
        },
      } as any,
    );

    expect(tx.notification.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: adminUser.id,
          type: 'COMPLAINT',
          referenceId: complaintId,
        }),
      ],
    });
  });
});
