import { ForbiddenException } from '@nestjs/common';
import { MedicalBooksController } from '../controllers/medical-books.controller';
import {
  MedicalBooksService,
  timelineVisitScope,
} from '../services/medical-books.service';

describe('MedicalBooks — phân quyền HEALTHCARE_FACILITY (Task 1 / 1A)', () => {
  it('MedicalBooksController cho phép DOCTOR, FAMILY_REP và HEALTHCARE_FACILITY ở cấp class nhưng giữ nguyên khóa ghi cho DOCTOR/FAMILY_REP', () => {
    const classRoles = Reflect.getMetadata('allowedRoles', MedicalBooksController);
    expect(classRoles).toEqual(
      expect.arrayContaining(['DOCTOR', 'FAMILY_REP', 'HEALTHCARE_FACILITY']),
    );

    const saveDraftRoles = Reflect.getMetadata(
      'allowedRoles',
      MedicalBooksController.prototype.saveDraft,
    );
    expect(saveDraftRoles).toEqual(['DOCTOR']);

    const addDocRoles = Reflect.getMetadata(
      'allowedRoles',
      MedicalBooksController.prototype.uploadDocument,
    );
    expect(addDocRoles).toEqual(['FAMILY_REP']);
  });

  it('timelineVisitScope tách riêng nhánh HEALTHCARE_FACILITY (không rơi vào nhánh FAMILY_REP)', () => {
    const facilityActor = {
      id: 'user-fac-1',
      role: 'HEALTHCARE_FACILITY',
    } as any;
    const scope = timelineVisitScope(
      facilityActor,
      'fam-1',
      'pat-1',
      'ctr-1',
    );
    const serialized = JSON.stringify(scope);
    expect(serialized).toContain('user-fac-1');
    expect(serialized).not.toContain('representativeUserId');
  });

  it('assertFamilyContractOwnership chặn HEALTHCARE_FACILITY nếu hợp đồng thuộc cơ sở khác', async () => {
    const prisma = {
      medicalContract: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'ctr-other',
          familyUnit: { representativeUserId: 'user-fam-1' },
          facility: { userId: 'user-fac-other' },
        }),
      },
      patient: { findFirst: jest.fn() },
    } as any;
    const service = new MedicalBooksService(prisma, {} as any);

    await expect(
      service.patientTimeline(
        { id: 'user-fac-1', role: 'HEALTHCARE_FACILITY' } as any,
        'fam-1',
        'pat-1',
        { contractId: 'ctr-other' },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('patientTimeline cho phép HEALTHCARE_FACILITY xem khi hợp đồng thuộc cơ sở mình', async () => {
    const prisma = {
      medicalContract: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'ctr-own',
          familyUnit: { representativeUserId: 'user-fam-1' },
          facility: { userId: 'user-fac-1' },
        }),
      },
      patient: {
        findFirst: jest.fn().mockResolvedValue({ id: 'pat-1' }),
      },
      encounter: { findMany: jest.fn().mockResolvedValue([]) },
      prescription: { findMany: jest.fn().mockResolvedValue([]) },
      referralOrder: { findMany: jest.fn().mockResolvedValue([]) },
      patientDocument: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    } as any;
    const service = new MedicalBooksService(prisma, {} as any);

    const res = await service.patientTimeline(
      { id: 'user-fac-1', role: 'HEALTHCARE_FACILITY' } as any,
      'fam-1',
      'pat-1',
      { contractId: 'ctr-own' },
    );

    expect(res).toEqual({ items: [], nextCursor: null });
    expect(prisma.patient.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          familyUnit: {
            medicalContracts: { some: { facility: { userId: 'user-fac-1' } } },
          },
        }),
      }),
    );
  });
});
