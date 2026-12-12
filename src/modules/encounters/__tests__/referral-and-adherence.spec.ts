import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpsertReferralOrderDto } from '../dtos/referral-and-adherence.dto';
import { MedicalBooksService } from '../services/medical-books.service';

jest.mock('../../../core/business/business-helpers', () => ({
  writeBusinessAudit: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../../core/validation/document-file.validator', () => ({
  DEFAULT_MAX_DOCUMENT_BYTES: 10 * 1024 * 1024,
  validateUploadedDocumentFile: jest.fn(() => ({
    extension: 'pdf',
    contentType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 mock'),
  })),
}));

describe('MedicalBooksService — ReferralOrder & Patient Adherence', () => {
  const doctorActor = { id: 'doc-user-1', role: 'DOCTOR' } as any;
  const familyActor = { id: 'fam-user-1', role: 'FAMILY_REP' } as any;
  const otherFamilyActor = { id: 'fam-user-2', role: 'FAMILY_REP' } as any;

  let tx: any;
  let prisma: any;
  let storage: any;
  let service: MedicalBooksService;

  beforeEach(() => {
    tx = {
      encounter: { findFirst: jest.fn() },
      clinicalEmr: {
        findUnique: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      },
      telehealthConsultNote: { findFirst: jest.fn().mockResolvedValue(null) },
      referralOrder: { upsert: jest.fn(), update: jest.fn() },
      patientDocument: { create: jest.fn() },
      notification: { create: jest.fn().mockResolvedValue({ id: 'notif-1' }) },
    };
    prisma = {
      $transaction: jest.fn((cb: any) => cb(tx)),
      referralOrder: { findUnique: jest.fn(), findMany: jest.fn() },
      clinicalEmr: { findUnique: jest.fn(), findFirst: jest.fn() },
    };
    storage = {
      uploadFile: jest.fn().mockResolvedValue('patients/pat-1/doc-1.pdf'),
      getFile: jest.fn(),
    };
    service = new MedicalBooksService(prisma, storage);
  });

  it('2.1: doctor creates ReferralOrder (ISSUED) and notifies family representative', async () => {
    tx.encounter.findFirst.mockResolvedValue({
      id: 'enc-1',
      encounterStatus: 'IN_PROGRESS',
      contract: { familyUnit: { representativeUserId: 'fam-user-1' } },
    });
    tx.clinicalEmr.findUnique.mockResolvedValue({
      id: 'emr-1',
      referralOrder: null,
    });
    tx.referralOrder.upsert.mockResolvedValue({
      id: 'ref-1',
      referralCode: 'REF-12345678',
      targetFacilityName: 'Khoa Tim mạch - BV Bạch Mai',
      reasonForReferral: 'Siêu âm tim',
      clinicalSummary: 'Đau ngực trái',
      status: 'ISSUED',
      patientProgress: 'PENDING',
    });

    const result = await service.upsertReferralOrder(
      doctorActor,
      'enc-1',
      'pat-1',
      {
        targetFacilityName: 'Khoa Tim mạch - BV Bạch Mai',
        reasonForReferral: 'Siêu âm tim',
        clinicalSummary: 'Đau ngực trái',
      },
    );

    expect(result.status).toBe('ISSUED');
    expect(tx.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'fam-user-1',
          title: 'Có phiếu chỉ định khám thêm mới',
          type: 'REFERRAL_ORDER_ISSUED',
        }),
      }),
    );

    // Khi cập nhật phiếu chỉ định đã tồn tại -> dùng tiêu đề cập nhật thay vì "mới"
    tx.notification.create.mockClear();
    tx.clinicalEmr.findUnique.mockResolvedValue({
      id: 'emr-1',
      referralOrder: { id: 'ref-1', referralCode: 'REF-12345678' },
    });
    await service.upsertReferralOrder(doctorActor, 'enc-1', 'pat-1', {
      targetFacilityName: 'Khoa Tim mạch - BV Bạch Mai',
      reasonForReferral: 'Siêu âm tim Doppler',
      clinicalSummary: 'Đau ngực trái khi gắng sức',
    });
    expect(tx.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'fam-user-1',
          title: 'Phiếu chỉ định khám thêm đã được cập nhật',
          type: 'REFERRAL_ORDER_ISSUED',
        }),
      }),
    );
  });

  it('2.1: throws NotFoundException when ClinicalEmr does not exist yet', async () => {
    tx.encounter.findFirst.mockResolvedValue({
      id: 'enc-1',
      encounterStatus: 'IN_PROGRESS',
      contract: { familyUnit: { representativeUserId: 'fam-user-1' } },
    });
    tx.clinicalEmr.findUnique.mockResolvedValue(null);

    await expect(
      service.upsertReferralOrder(doctorActor, 'enc-1', 'pat-1', {
        targetFacilityName: 'BV',
        reasonForReferral: 'XN',
        clinicalSummary: 'Sốt',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('2.2: family uploads diagnostic result linked to referralOrderId and notifies doctor', async () => {
    prisma.referralOrder.findUnique.mockResolvedValue({
      id: 'ref-1',
      referralCode: 'REF-12345678',
      clinicalEmr: {
        patientId: 'pat-1',
        encounterId: 'enc-1',
        encounter: {
          doctor: { userId: 'doc-user-1' },
          contract: { familyUnit: { representativeUserId: 'fam-user-1' } },
        },
      },
    });
    tx.patientDocument.create.mockResolvedValue({
      id: 'doc-1',
      documentName: 'Ket qua sieu am',
      documentType: 'LAB_RESULT',
      fileUrl: 'patients/pat-1/doc-1.pdf',
      fileSizeKb: 1,
      recordedDate: new Date('2026-12-02T00:00:00Z'),
      uploadedAt: new Date(),
    });
    tx.referralOrder.update.mockResolvedValue({
      id: 'ref-1',
      status: 'RESULT_SUBMITTED',
      patientProgress: 'COMPLETED',
      patientNote: 'Đã khám ngày 02/12',
    });

    const mockFile = {
      originalname: 'sieu-am.pdf',
      buffer: Buffer.from('%PDF'),
      mimetype: 'application/pdf',
    } as any;

    const res = await service.submitReferralResult(
      familyActor,
      'ref-1',
      {
        patientProgress: 'COMPLETED' as any,
        patientNote: 'Đã khám ngày 02/12',
        documentName: 'Ket qua sieu am',
      },
      mockFile,
    );

    expect(tx.patientDocument.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ referralOrderId: 'ref-1' }),
      }),
    );
    expect(res.referral.status).toBe('RESULT_SUBMITTED');
    expect(tx.notification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'doc-user-1',
          type: 'REFERRAL_RESULT_SUBMITTED',
        }),
      }),
    );
  });

  it('2.2: rejects unauthorized family user submitting referral result', async () => {
    prisma.referralOrder.findUnique.mockResolvedValue({
      id: 'ref-1',
      referralCode: 'REF-1',
      clinicalEmr: {
        patientId: 'pat-1',
        encounterId: 'enc-1',
        encounter: {
          doctor: { userId: 'doc-user-1' },
          contract: { familyUnit: { representativeUserId: 'fam-user-1' } },
        },
      },
    });

    await expect(
      service.submitReferralResult(otherFamilyActor, 'ref-1', {
        patientProgress: 'UNABLE_TO_ATTEND' as any,
        patientNote: 'Bận',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('2.3: doctor marks submitted referral as REVIEWED', async () => {
    prisma.referralOrder.findUnique.mockResolvedValue({
      id: 'ref-1',
      clinicalEmr: {
        encounter: {
          doctorId: 'doc-1',
          doctor: { userId: 'doc-user-1' },
        },
      },
    });
    tx.referralOrder.update.mockResolvedValue({
      id: 'ref-1',
      status: 'REVIEWED',
      reviewedByDoctorId: 'doc-1',
    });

    const res = await service.reviewReferralOrder(doctorActor, 'ref-1');
    expect(res.status).toBe('REVIEWED');
  });

  it('3.1: family updates patientAdherence without modifying doctor medicationAdherence', async () => {
    prisma.clinicalEmr.findUnique.mockResolvedValue({
      id: 'emr-1',
      encounter: {
        contract: { familyUnit: { representativeUserId: 'fam-user-1' } },
      },
    });
    tx.clinicalEmr.update.mockResolvedValue({
      id: 'emr-1',
      patientAdherenceStatus: 'FULL',
      patientAdherenceNote: 'Uống đúng giờ',
      patientAdherenceUpdatedAt: new Date(),
    });

    const res = await service.updatePatientAdherence(
      familyActor,
      'enc-1',
      'pat-1',
      {
        patientAdherenceStatus: 'FULL' as any,
        patientAdherenceNote: 'Uống đúng giờ',
      },
    );

    expect(res.patientAdherenceStatus).toBe('FULL');
    expect(tx.clinicalEmr.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({ medicationAdherence: expect.anything() }),
      }),
    );
  });

  it('UpsertReferralOrderDto yêu cầu tối thiểu 5 ký tự sau trim cho cơ sở và lý do chỉ định', async () => {
    const shortDto = plainToInstance(UpsertReferralOrderDto, {
      targetFacilityName: '  BV  ',
      reasonForReferral: '  XN  ',
      clinicalSummary: 'Đau ngực trái khi gắng sức',
    });
    const shortErrors = await validate(shortDto);
    expect(shortErrors.map((e) => e.property).sort()).toEqual([
      'reasonForReferral',
      'targetFacilityName',
    ]);

    const validDto = plainToInstance(UpsertReferralOrderDto, {
      targetFacilityName: 'BV Bạch Mai',
      reasonForReferral: 'Siêu âm tim',
      clinicalSummary: 'Đau ngực trái khi gắng sức',
    });
    const validErrors = await validate(validDto);
    expect(validErrors).toHaveLength(0);
  });
});
