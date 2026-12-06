import {
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { ContractsServiceImpl } from '../services/impl/contracts.service.impl';

describe('Escrow Four-Step Booking Flow (Preview PDF, Credit Transfer, Refund, SLA 24h)', () => {
  it('previewFourPartyDraftPdf() gọi renderPdf với isDraftPreview=true và không tạo hợp đồng trong DB', async () => {
    const pdfBuffer = Buffer.from('%PDF-1.4 mock draft');
    const pdfRendererMock = {
      renderPdf: jest.fn().mockResolvedValue(pdfBuffer),
    };
    const sessionMock = {
      findFamilyById: jest.fn().mockResolvedValue({
        id: 'fam-1',
        address: 'Hà Nội',
        representativeUser: {
          fullName: 'Bùi Hoài Anh',
          email: 'ha@mail.com',
          phone: '0987654321',
        },
      }),
      findPackage: jest.fn().mockResolvedValue({
        id: 'pkg-1',
        packageName: 'Đồng hành 124',
        packageCode: 'DH124',
        durationMonths: 1,
        includedMembers: 3,
        periodicVisitsQuota: 15,
        telehealthQuota: 15,
        basePrice: 150000,
        additionalMemberMonthlyPrice: 50000,
      }),
      findDoctorById: jest.fn().mockResolvedValue({
        id: 'doc-1',
        doctorName: 'BS. CKI Đinh Văn Thắng',
        facilityId: 'fac-1',
      }),
      findFacilityById: jest.fn().mockResolvedValue({
        id: 'fac-1',
        facilityName: 'Bệnh viện Chợ Rẫy',
      }),
      findFirstActiveAdminUser: jest.fn().mockResolvedValue({
        fullName: 'Admin FamiDoc',
        email: 'admin@famidoc.vn',
      }),
      createMedicalContract: jest.fn(),
    };
    const repoMock = {
      transaction: jest.fn((cb: (s: any) => any) => cb(sessionMock)),
    };

    const service = new ContractsServiceImpl(
      repoMock as any,
      undefined,
      undefined,
      undefined,
      undefined,
      pdfRendererMock as any,
    );

    const result = await service.previewFourPartyDraftPdf(
      { id: 'u-1', role: 'FAMILY_REP', familyUnitId: 'fam-1' } as any,
      {
        packageId: 'pkg-1',
        doctorId: 'doc-1',
        memberCount: 3,
        homeVisitAddress: 'Số 12, Phố ABC, Hà Nội',
      } as any,
    );

    expect(result).toEqual(pdfBuffer);
    expect(pdfRendererMock.renderPdf).toHaveBeenCalledTimes(1);
    expect(pdfRendererMock.renderPdf.mock.calls[0][0]).toContain('BẢN NHÁP');
    expect(sessionMock.createMedicalContract).not.toHaveBeenCalled();
  });

  it('replaceDoctorWithCredit() ném 409 Conflict khi hợp đồng nguồn đã dùng tiền cho hợp đồng thay thế khác (double-spend)', async () => {
    const prismaMock = {
      medicalContract: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'src-1',
          familyId: 'fam-1',
          doctorId: 'doc-1',
          contractStatus: 'APPROVAL_REJECTED',
          familyUnit: { representativeUserId: 'u-1' },
          invoices: [{ id: 'inv-paid-1' }],
          creditTransferTarget: { id: 'target-already-exists' },
          refundRequest: null,
        }),
      },
    };
    const service = new ContractsServiceImpl({ prisma: prismaMock } as any);

    await expect(
      service.replaceDoctorWithCredit(
        { id: 'u-1', role: 'FAMILY_REP' } as any,
        'src-1',
        'doc-2',
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('replaceDoctorWithCredit() chặn IDOR (403), chặn hợp đồng chưa thanh toán (409) và chặn chọn lại đúng BS cũ (400)', async () => {
    const prismaMock = {
      medicalContract: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'src-1',
            familyId: 'fam-other',
            doctorId: 'doc-1',
            contractStatus: 'APPROVAL_REJECTED',
            familyUnit: { representativeUserId: 'u-victim' },
            invoices: [{ id: 'inv-paid-1' }],
            creditTransferTarget: null,
            refundRequest: null,
          })
          .mockResolvedValueOnce({
            id: 'src-unpaid',
            familyId: 'fam-1',
            doctorId: 'doc-1',
            contractStatus: 'APPROVAL_REJECTED',
            familyUnit: { representativeUserId: 'u-1' },
            invoices: [],
            creditTransferTarget: null,
            refundRequest: null,
          })
          .mockResolvedValueOnce({
            id: 'src-same-doc',
            familyId: 'fam-1',
            doctorId: 'doc-1',
            contractStatus: 'APPROVAL_REJECTED',
            familyUnit: { representativeUserId: 'u-1' },
            invoices: [{ id: 'inv-paid-1' }],
            creditTransferTarget: null,
            refundRequest: null,
          }),
      },
    };
    const service = new ContractsServiceImpl({ prisma: prismaMock } as any);

    await expect(
      service.replaceDoctorWithCredit(
        { id: 'u-attacker', role: 'FAMILY_REP' } as any,
        'src-1',
        'doc-2',
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.replaceDoctorWithCredit(
        { id: 'u-1', role: 'FAMILY_REP' } as any,
        'src-unpaid',
        'doc-2',
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      service.replaceDoctorWithCredit(
        { id: 'u-1', role: 'FAMILY_REP' } as any,
        'src-same-doc',
        'doc-1',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('createRefundRequest() tạo yêu cầu hoàn 100% khi có hóa đơn PAID, chặn thiếu thông tin, IDOR và hợp đồng chưa thanh toán', async () => {
    const createdRefund = {
      id: 'rf-1',
      refundCode: 'RF-12345678',
      contractId: 'src-1',
      amountVnd: 150000,
      status: 'PENDING',
    };
    const txMock = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'src-1' }]),
      medicalContract: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'src-1',
            familyId: 'fam-1',
            contractStatus: 'APPROVAL_EXPIRED',
            totalAmount: 150000,
            familyUnit: { representativeUserId: 'u-1' },
            invoices: [{ id: 'inv-paid-1' }],
            creditTransferTarget: null,
            refundRequest: null,
          })
          .mockResolvedValueOnce({
            id: 'src-unpaid',
            familyId: 'fam-1',
            contractStatus: 'APPROVAL_REJECTED',
            totalAmount: 150000,
            familyUnit: { representativeUserId: 'u-1' },
            invoices: [],
            creditTransferTarget: null,
            refundRequest: null,
          })
          .mockResolvedValueOnce({
            id: 'src-other',
            familyId: 'fam-other',
            contractStatus: 'APPROVAL_EXPIRED',
            totalAmount: 150000,
            familyUnit: { representativeUserId: 'u-victim' },
            invoices: [{ id: 'inv-paid-1' }],
            creditTransferTarget: null,
            refundRequest: null,
          }),
      },
      contractRefundRequest: {
        create: jest.fn().mockResolvedValue(createdRefund),
      },
    };
    const prismaMock = {
      $transaction: jest.fn((cb: (tx: any) => any) => cb(txMock)),
      contractRefundRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'rf-1',
          contractId: 'src-other',
          accountNumber: '999999',
          contract: {
            familyId: 'fam-other',
            familyUnit: { representativeUserId: 'u-victim' },
          },
        }),
      },
    };
    const service = new ContractsServiceImpl({ prisma: prismaMock } as any);

    await expect(
      service.createRefundRequest(
        { id: 'u-1', role: 'FAMILY_REP' } as any,
        'src-1',
        { bankName: '', accountNumber: '123', accountHolder: 'ANH' },
      ),
    ).rejects.toThrow(BadRequestException);

    const result = await service.createRefundRequest(
      { id: 'u-1', role: 'FAMILY_REP' } as any,
      'src-1',
      {
        bankName: 'Vietcombank',
        accountNumber: '0011001234567',
        accountHolder: 'bui hoai anh',
      },
    );
    expect(result.status).toBe('PENDING');
    expect(txMock.$queryRaw).toHaveBeenCalledTimes(1);
    expect(txMock.contractRefundRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          amountVnd: 150000,
          accountHolder: 'BUI HOAI ANH',
        }),
      }),
    );

    await expect(
      service.createRefundRequest(
        { id: 'u-1', role: 'FAMILY_REP' } as any,
        'src-unpaid',
        {
          bankName: 'Vietcombank',
          accountNumber: '0011001234567',
          accountHolder: 'bui hoai anh',
        },
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      service.createRefundRequest(
        { id: 'u-attacker', role: 'FAMILY_REP' } as any,
        'src-other',
        {
          bankName: 'Vietcombank',
          accountNumber: '0011001234567',
          accountHolder: 'attacker',
        },
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.getRefundRequest(
        { id: 'u-attacker', role: 'FAMILY_REP' } as any,
        'src-other',
      ),
    ).rejects.toThrow(ForbiddenException);

    const adminRead = await service.getRefundRequest(
      { id: 'u-admin', role: 'ADMIN' } as any,
      'src-other',
    );
    expect(adminRead).toEqual({
      id: 'rf-1',
      contractId: 'src-other',
      accountNumber: '999999',
    });
  });

  it('expireOverdueEscrowApprovals() tự động chuyển các hợp đồng quá hạn 24h sang APPROVAL_EXPIRED', async () => {
    const documensoClientMock = {
      deleteEnvelope: jest.fn().mockResolvedValue(undefined),
    };
    const prismaMock = {
      medicalContract: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'ctr-overdue-1', documensoEnvelopeId: 'env-1' },
          ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };
    const service = new ContractsServiceImpl(
      { prisma: prismaMock } as any,
      undefined,
      undefined,
      documensoClientMock as any,
    );

    const count = await service.expireOverdueEscrowApprovals();
    expect(count).toBe(1);
    expect(prismaMock.medicalContract.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'ctr-overdue-1',
          contractStatus: 'PAID_PENDING_APPROVAL',
          platformSignRetryPending: false,
        }),
        data: expect.objectContaining({
          contractStatus: 'APPROVAL_EXPIRED',
        }),
      }),
    );
    expect(documensoClientMock.deleteEnvelope).toHaveBeenCalledWith('env-1');
  });
});
