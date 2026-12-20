import { MedicalBooksController } from '../controllers/medical-books.controller';
import {
  MedicalBooksService,
  timelineVisitScope,
} from '../services/medical-books.service';

describe('MedicalBooks — phân quyền đọc ADMIN', () => {
  it('MedicalBooksController cho phép ADMIN ở cấp class nhưng giữ nguyên khóa ghi cho DOCTOR/FAMILY_REP', () => {
    const classRoles = Reflect.getMetadata('allowedRoles', MedicalBooksController);
    expect(classRoles).toEqual(
      expect.arrayContaining(['DOCTOR', 'FAMILY_REP', 'HEALTHCARE_FACILITY', 'ADMIN']),
    );

    expect(
      Reflect.getMetadata('allowedRoles', MedicalBooksController.prototype.saveDraft),
    ).toEqual(['DOCTOR']);
    expect(
      Reflect.getMetadata('allowedRoles', MedicalBooksController.prototype.uploadDocument),
    ).toEqual(['FAMILY_REP']);
  });

  it('timelineVisitScope cho ADMIN không lọc theo representativeUserId hay facility.userId', () => {
    const adminActor = { id: 'admin-1', role: 'ADMIN' } as any;
    const scope = timelineVisitScope(adminActor, 'fam-1', 'pat-1', 'ctr-1');
    const serialized = JSON.stringify(scope);
    expect(serialized).not.toContain('representativeUserId');
    expect(serialized).not.toContain('facility');
    expect(serialized).toContain('fam-1');
    expect(serialized).toContain('pat-1');
  });

  it('patientTimeline cho ADMIN trả dữ liệu hợp lệ mà không bị ForbiddenException', async () => {
    const prisma = {
      medicalContract: { findFirst: jest.fn() },
      patient: { findFirst: jest.fn().mockResolvedValue({ id: 'pat-1' }) },
      encounter: { findMany: jest.fn().mockResolvedValue([]) },
      prescription: { findMany: jest.fn().mockResolvedValue([]) },
      referralOrder: { findMany: jest.fn().mockResolvedValue([]) },
      patientDocument: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    } as any;
    const service = new MedicalBooksService(prisma, {} as any);

    const res = await service.patientTimeline(
      { id: 'admin-1', role: 'ADMIN' } as any,
      'fam-1',
      'pat-1',
      { limit: 20, contractId: 'ctr-1' },
    );
    expect(res).toEqual({ items: [], nextCursor: null });
    expect(prisma.patient.findFirst).toHaveBeenCalledTimes(1);
    const whereArg = JSON.stringify(prisma.patient.findFirst.mock.calls[0][0]);
    expect(whereArg).not.toContain('representativeUserId');
  });
});
