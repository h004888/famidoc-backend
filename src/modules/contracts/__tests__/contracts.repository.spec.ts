import { PrismaContractsSession } from '../repositories/impl/contracts.repository.impl';

describe('PrismaContractsSession Documenso & legacy signature helpers', () => {
  function makeMockTx() {
    return {
      contractDocumensoSigner: {
        upsert: jest.fn().mockResolvedValue({ id: 'signer-1' }),
        deleteMany: jest.fn().mockResolvedValue({ count: 4 }),
      },
      contractSignature: {
        deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      medicalContract: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({ id: 'ctr-1' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
      systemConfiguration: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      encounter: {
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      facilitySettlement: {
        count: jest.fn().mockResolvedValue(0),
      },
      invoice: {
        count: jest.fn().mockResolvedValue(0),
      },
      doctor: {
        count: jest.fn().mockResolvedValue(0),
      },
      complaint: {
        count: jest.fn().mockResolvedValue(0),
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({ id: 'audit-1' }),
      },
      notification: {
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    };
  }

  it('saveDocumensoSigners(): bỏ qua mảng rỗng, upsert theo contractId_signerRole và không nuốt lỗi DB', async () => {
    const tx = makeMockTx();
    const session = new PrismaContractsSession(tx as any);

    await session.saveDocumensoSigners([]);
    expect(tx.contractDocumensoSigner.upsert).not.toHaveBeenCalled();

    const rows = [
      {
        contractId: 'ctr-1',
        signerRole: 'FAMILY_REP' as const,
        documensoRecipientId: 101,
        documensoToken: 'tok-1',
        documensoSigningUrl: 'https://sign.famidoc.online/sign/tok-1',
        status: 'PENDING',
        completedAt: null,
      },
    ];
    await session.saveDocumensoSigners(rows);

    expect(tx.contractDocumensoSigner.upsert).toHaveBeenCalledWith({
      where: {
        contractId_signerRole: {
          contractId: 'ctr-1',
          signerRole: 'FAMILY_REP',
        },
      },
      update: {
        documensoRecipientId: 101,
        documensoToken: 'tok-1',
        documensoSigningUrl: 'https://sign.famidoc.online/sign/tok-1',
        status: 'PENDING',
        completedAt: null,
      },
      create: rows[0],
    });

    tx.contractDocumensoSigner.upsert.mockRejectedValueOnce(
      new Error('DB constraint error'),
    );
    await expect(session.saveDocumensoSigners(rows)).rejects.toThrow(
      'DB constraint error',
    );
  });

  it('clearDocumensoState(): xóa signer của hợp đồng và clear documensoEnvelopeId/documensoItemId', async () => {
    const tx = makeMockTx();
    const session = new PrismaContractsSession(tx as any);

    await session.clearDocumensoState('ctr-1');

    expect(tx.contractDocumensoSigner.deleteMany).toHaveBeenCalledWith({
      where: { contractId: 'ctr-1' },
    });
    expect(tx.medicalContract.update).toHaveBeenCalledWith({
      where: { id: 'ctr-1' },
      data: {
        documensoEnvelopeId: null,
        documensoItemId: null,
      },
    });
  });

  it('updateContractDocumensoEnvelope(): lọc theo PENDING_APPROVAL, isDemo=false, documensoEnvelopeId=null và trả về boolean theo count', async () => {
    const tx = makeMockTx();
    const session = new PrismaContractsSession(tx as any);

    const won = await session.updateContractDocumensoEnvelope(
      'ctr-1',
      'env-1',
      'item-1',
    );
    expect(won).toBe(true);
    expect(tx.medicalContract.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'ctr-1',
        documensoEnvelopeId: null,
        contractStatus: 'PENDING_APPROVAL',
        isDemo: false,
      },
      data: {
        documensoEnvelopeId: 'env-1',
        documensoItemId: 'item-1',
      },
    });

    tx.medicalContract.updateMany.mockResolvedValueOnce({ count: 0 });
    const lost = await session.updateContractDocumensoEnvelope(
      'ctr-1',
      'env-2',
      'item-2',
    );
    expect(lost).toBe(false);
  });

  it('clearLegacyNonDocumensoSignatures(): chỉ xóa chữ ký hợp đồng chính có documensoRecipientId IS NULL', async () => {
    const tx = makeMockTx();
    const session = new PrismaContractsSession(tx as any);

    await session.clearLegacyNonDocumensoSignatures('ctr-1');

    expect(tx.contractSignature.deleteMany).toHaveBeenCalledWith({
      where: {
        contractId: 'ctr-1',
        addendumId: null,
        documensoRecipientId: null,
      },
    });
  });

  it('getStaffingTerminationImpact(): dùng đúng trường encounterStatus trên model Encounter (bao gồm PENDING_RECORD & DISPUTED)', async () => {
    const tx = makeMockTx();
    tx.encounter.count.mockResolvedValueOnce(2);
    const session = new PrismaContractsSession(tx as any);

    const result = await session.getStaffingTerminationImpact('fac-1');

    expect(result.openEncounters).toBe(2);
    expect(tx.encounter.count).toHaveBeenCalledWith({
      where: {
        contract: { facilityId: 'fac-1' },
        encounterStatus: {
          in: [
            'REQUESTED',
            'CONFIRMED',
            'IN_PROGRESS',
            'PENDING_RECORD',
            'DISPUTED',
          ],
        },
      },
    });
  });

  it('hasEncounterInProgress(): kiểm tra IN_PROGRESS, PENDING_RECORD và DISPUTED', async () => {
    const tx = makeMockTx();
    tx.encounter.findFirst.mockResolvedValueOnce({ id: 'enc-1' });
    const session = new PrismaContractsSession(tx as any);

    const hasInProgress = await session.hasEncounterInProgress('ctr-1');

    expect(hasInProgress).toBe(true);
    expect(tx.encounter.findFirst).toHaveBeenCalledWith({
      where: {
        contractId: 'ctr-1',
        encounterStatus: { in: ['IN_PROGRESS', 'PENDING_RECORD', 'DISPUTED'] },
      },
      select: { id: true },
    });
  });

  it('findOpenUpgrade(): bao gồm cả PENDING_ACTIVATION ngoài PENDING_APPROVAL, PENDING_PAYMENT, ACTIVE', async () => {
    const tx = makeMockTx();
    const session = new PrismaContractsSession(tx as any);

    await session.findOpenUpgrade('src-1');

    expect(tx.medicalContract.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          upgradedFromId: 'src-1',
          contractStatus: {
            in: [
              'PENDING_DOCTOR_REVIEW',
              'PENDING_APPROVAL',
              'PENDING_PAYMENT',
              'PENDING_ACTIVATION',
              'ACTIVE',
            ],
          },
        },
      }),
    );
  });

  it('getRenewalGraceDays(): mặc định 7 ngày, nhận giá trị >= 7 và ép tối thiểu 7 ngày', async () => {
    const tx = makeMockTx();
    const session = new PrismaContractsSession(tx as any);

    tx.systemConfiguration.findUnique.mockResolvedValueOnce(null);
    await expect((session as any).getRenewalGraceDays()).resolves.toBe(7);

    tx.systemConfiguration.findUnique.mockResolvedValueOnce({
      configValue: '14',
    });
    await expect((session as any).getRenewalGraceDays()).resolves.toBe(14);

    tx.systemConfiguration.findUnique.mockResolvedValueOnce({
      configValue: '3',
    });
    await expect((session as any).getRenewalGraceDays()).resolves.toBe(7);
  });

  it('getMaxOpenContractsPerFamily(): đọc đúng giá trị DB và fallback về 3', async () => {
    const tx = makeMockTx();
    const session = new PrismaContractsSession(tx as any);

    tx.systemConfiguration.findUnique.mockResolvedValueOnce(null);
    await expect(session.getMaxOpenContractsPerFamily()).resolves.toBe(3);

    tx.systemConfiguration.findUnique.mockResolvedValueOnce({
      configValue: '5',
    });
    await expect(session.getMaxOpenContractsPerFamily()).resolves.toBe(5);

    tx.systemConfiguration.findUnique.mockResolvedValueOnce({
      configValue: '0',
    });
    await expect(session.getMaxOpenContractsPerFamily()).resolves.toBe(3);
  });

  it('updateContractStatus(): hỗ trợ CANCELLED, clear holdExpiresAt và hủy lịch hẹn tương lai', async () => {
    const tx = makeMockTx();
    const session = new PrismaContractsSession(tx as any);

    await session.updateContractStatus(
      'ctr-cancel' as any,
      'CANCELLED' as any,
      'Hủy yêu cầu gia hạn',
    );

    expect(tx.medicalContract.update).toHaveBeenCalledWith({
      where: { id: 'ctr-cancel' },
      data: expect.objectContaining({
        contractStatus: 'CANCELLED',
        terminationReason: 'Hủy yêu cầu gia hạn',
        terminatedAt: expect.any(Date),
        holdExpiresAt: null,
        remainingHomeVisits: 0,
        remainingTelehealth: 0,
      }),
    });
    expect(tx.encounter.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          contractId: 'ctr-cancel',
          encounterStatus: { in: ['REQUESTED', 'CONFIRMED'] },
        }),
        data: {
          encounterStatus: 'CANCELLED',
          cancelReason: 'Hủy yêu cầu gia hạn',
        },
      }),
    );
  });

  it('updateContractStatus(): đặt remainingHomeVisits=0 và remainingTelehealth=0 khi chuyển sang TERMINATED', async () => {
    const tx = makeMockTx();
    const session = new PrismaContractsSession(tx as any);

    await session.updateContractStatus(
      'ctr-term',
      'TERMINATED',
      'Gia đình tự hủy gói',
    );

    expect(tx.medicalContract.update).toHaveBeenCalledWith({
      where: { id: 'ctr-term' },
      data: expect.objectContaining({
        contractStatus: 'TERMINATED',
        terminationReason: 'Gia đình tự hủy gói',
        terminatedAt: expect.any(Date),
        holdExpiresAt: null,
        remainingHomeVisits: 0,
        remainingTelehealth: 0,
      }),
    });
  });

  it('findMedicalContractById(): trả về activeChildRenewal mới nhất ở trạng thái PENDING_PAYMENT hoặc PENDING_ACTIVATION', async () => {
    const tx = makeMockTx() as any;
    tx.medicalContract.findUnique = jest.fn().mockResolvedValue({
      id: 'ctr-parent',
      contractStatus: 'ACTIVE',
      upgrades: [
        {
          id: 'child-cancelled',
          contractNumber: 'HD-R1',
          contractStatus: 'CANCELLED',
          startDate: new Date('2027-01-01'),
          endDate: new Date('2028-01-01'),
          holdExpiresAt: null,
          totalAmount: '5000000',
          createdAt: new Date('2026-12-02'),
        },
        {
          id: 'child-pending-pay',
          contractNumber: 'HD-R2',
          contractStatus: 'PENDING_PAYMENT',
          startDate: new Date('2027-01-01'),
          endDate: new Date('2028-01-01'),
          holdExpiresAt: new Date('2026-12-12'),
          totalAmount: '5000000',
          createdAt: new Date('2026-12-01'),
        },
      ],
    });
    const session = new PrismaContractsSession(tx);

    const detail = await session.findMedicalContractById('ctr-parent');
    expect(detail?.activeChildRenewal).toEqual(
      expect.objectContaining({
        id: 'child-pending-pay',
        contractStatus: 'PENDING_PAYMENT',
      }),
    );
  });

  it('getStaffingTerminationImpact(): đếm cả PENDING_ACTIVATION và PAID_PENDING_APPROVAL vào pendingMedicalContracts', async () => {
    const tx = makeMockTx();
    const session = new PrismaContractsSession(tx as any);

    await session.getStaffingTerminationImpact('fac-1');

    expect(tx.medicalContract.count).toHaveBeenCalledWith({
      where: {
        facilityId: 'fac-1',
        contractStatus: {
          in: [
            'PENDING_DOCTOR_REVIEW',
            'PENDING_APPROVAL',
            'PENDING_PAYMENT',
            'PAID_PENDING_APPROVAL',
            'PENDING_ACTIVATION',
          ],
        },
      },
    });
  });

  it('recordChange(): loại actorId khỏi notifyContractParties và tôn trọng skipNotification', async () => {
    const tx = makeMockTx();
    const session = new PrismaContractsSession(tx as any);
    const contract = {
      id: 'ctr-1',
      familyId: 'fam-1',
      contractNumber: 'MC-2026-001',
      familyUnit: { representativeUserId: 'user-family' },
      facility: { userId: 'user-facility' },
      doctor: { userId: 'user-doctor' },
    };

    await session.recordChange('user-doctor', contract as any, 'SIGN', 'ctr-1');

    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
    expect(tx.notification.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: 'user-family',
          type: 'CONTRACT',
          referenceId: 'ctr-1',
        }),
        expect.objectContaining({
          userId: 'user-facility',
          type: 'CONTRACT',
          referenceId: 'ctr-1',
        }),
      ],
    });

    tx.notification.createMany.mockClear();
    await session.recordChange(
      'user-doctor',
      contract as any,
      'ACCEPT_CLINICAL_REVIEW',
      'ctr-1',
      { skipNotification: true },
    );

    expect(tx.auditLog.create).toHaveBeenCalledTimes(2);
    expect(tx.notification.createMany).not.toHaveBeenCalled();
  });
});
