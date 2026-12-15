import { BadRequestException } from '@nestjs/common';
import {
  EncounterStatus,
  EncounterType,
  EncounterVisitScope,
} from '@prisma/client';
import { EncountersServiceImpl } from '../services/impl/encounters.service.impl';

describe('Video Consultation Booking & Approval Lifecycle', () => {
  const buildService = (
    overrides: Record<string, any> = {},
    ledger?: any,
  ) => {
    const session = {
      findContract: jest.fn(),
      isPatientInContract: jest.fn().mockResolvedValue(true),
      findDoctorByUserId: jest.fn().mockResolvedValue({ id: 'doc-1' }),
      holdTelehealthQuota: jest.fn().mockResolvedValue(undefined),
      releaseTelehealthQuota: jest.fn().mockResolvedValue(undefined),
      commitHeldTelehealthQuota: jest.fn().mockResolvedValue(undefined),
      refundTelehealthQuota: jest.fn().mockResolvedValue(undefined),
      decrementContractQuota: jest.fn().mockResolvedValue(undefined),
      createEncounter: jest.fn().mockImplementation(async (data) => ({
        id: 'enc-1',
        category: 'AD_HOC_ON_DEMAND',
        ...data,
      })),
      findEncounter: jest.fn(),
      updateEncounter: jest.fn().mockImplementation(async (id, data) => ({
        id,
        category: 'AD_HOC_ON_DEMAND',
        encounterType: EncounterType.TELEHEALTH,
        scheduledDate: new Date('2099-12-01T00:00:00.000Z'),
        scheduledTime: new Date('1970-01-01T09:30:00.000Z'),
        ...data,
      })),
      findDoctorOverlappingEncounters: jest.fn().mockResolvedValue([]),
      createAuditLog: jest.fn().mockResolvedValue(undefined),
      createNotification: jest.fn().mockResolvedValue(undefined),
      createNotifications: jest.fn().mockResolvedValue(undefined),
      tx: {
        $executeRaw: jest.fn().mockResolvedValue(1),
        encounter: { count: jest.fn().mockResolvedValue(0) },
      },
      ...overrides,
    };
    const repo = {
      transaction: jest.fn().mockImplementation((fn: any) => fn(session)),
    };
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'user-fam', email: 'fam@example.com', fullName: 'Gia dinh A' },
          { id: 'user-doc', email: 'doc@example.com', fullName: 'BS. Minh' },
        ]),
      },
    };
    const mailer = {
      sendMail: jest.fn().mockResolvedValue({ messageId: 'm1' }),
    };
    return {
      service: new EncountersServiceImpl(
        repo as any,
        ledger,
        prisma as any,
        mailer,
      ),
      session,
      mailer,
    };
  };

  it('cho phép đặt Tư vấn Video mặc định cả hộ, bỏ trống lý do và tạm giữ 1 lượt gói FIXED', async () => {
    const { service, session } = buildService({
      findContract: jest.fn().mockResolvedValue({
        id: 'ctr-1',
        contractStatus: 'ACTIVE',
        doctorId: 'doc-1',
        remainingTelehealth: 3,
        heldTelehealth: 0,
        servicePackage: { videoQuotaPolicy: 'FIXED' },
        familyUnit: { representativeUserId: 'user-fam' },
        doctor: { user: { id: 'user-doc' } },
        members: [{ patientId: 'p-1' }, { patientId: 'p-2' }],
      }),
    });

    const res = await service.createAdHocEncounter(
      { id: 'user-fam', role: 'FAMILY_REP' } as any,
      {
        contractId: 'ctr-1',
        encounterType: EncounterType.TELEHEALTH,
        desiredDate: '2099-12-01',
        slotWindow: 'MORNING',
        quickTags: ['Hỏi thuốc'],
      } as any,
    );

    expect(session.holdTelehealthQuota).toHaveBeenCalledWith('ctr-1');
    expect(session.createEncounter).toHaveBeenCalledWith(
      expect.objectContaining({
        visitScope: EncounterVisitScope.FAMILY,
        slotWindow: 'MORNING',
        encounterStatus: EncounterStatus.REQUESTED,
      }),
    );
    expect(res.displayNotes).toContain('[Hỏi thuốc]');
  });

  it('cho phép gói UNLIMITED đặt lịch ngay cả khi remainingTelehealth === 0', async () => {
    const { service, session } = buildService({
      findContract: jest.fn().mockResolvedValue({
        id: 'ctr-unl',
        contractStatus: 'ACTIVE',
        doctorId: 'doc-1',
        remainingTelehealth: 0,
        heldTelehealth: 0,
        servicePackage: { videoQuotaPolicy: 'UNLIMITED' },
        familyUnit: { representativeUserId: 'user-fam' },
        doctor: { user: { id: 'user-doc' } },
        members: [{ patientId: 'p-1' }],
      }),
    });

    await expect(
      service.createAdHocEncounter(
        { id: 'user-fam', role: 'FAMILY_REP' } as any,
        {
          contractId: 'ctr-unl',
          encounterType: EncounterType.TELEHEALTH,
          desiredDate: '2099-12-01',
          slotWindow: 'AFTERNOON',
        } as any,
      ),
    ).resolves.toBeDefined();
    expect(session.holdTelehealthQuota).not.toHaveBeenCalled();
  });

  it('tạo yêu cầu Tư vấn Video khung Tối 19:00 và giữ ca EVENING trong sổ cái', async () => {
    const ledger = { book: jest.fn().mockResolvedValue(undefined) };
    const { service, session } = buildService(
      {
        findContract: jest.fn().mockResolvedValue({
          id: 'ctr-eve',
          contractStatus: 'ACTIVE',
          doctorId: 'doc-1',
          remainingTelehealth: 3,
          heldTelehealth: 0,
          servicePackage: { videoQuotaPolicy: 'FIXED' },
          familyUnit: { representativeUserId: 'user-fam' },
          doctor: { user: { id: 'user-doc' } },
          members: [{ patientId: 'p-1' }],
        }),
      },
      ledger,
    );

    const res = await service.createAdHocEncounter(
      { id: 'user-fam', role: 'FAMILY_REP' } as any,
      {
        contractId: 'ctr-eve',
        encounterType: EncounterType.TELEHEALTH,
        desiredDate: '2099-12-03',
        slotWindow: 'EVENING',
      } as any,
    );

    expect(res.slotWindow).toBe('EVENING');
    expect(session.createEncounter).toHaveBeenCalledWith(
      expect.objectContaining({ slotWindow: 'EVENING' }),
    );
    expect(ledger.book).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        slotWindow: 'EVENING',
        visitType: 'VIDEO',
        date: '2099-12-03',
      }),
    );
  });

  it('từ chối khung Tối cho Khám tại nhà và không ghi sổ cái', async () => {
    const ledger = { book: jest.fn().mockResolvedValue(undefined) };
    const { service } = buildService(
      {
        findContract: jest.fn().mockResolvedValue({
          id: 'ctr-home',
          contractStatus: 'ACTIVE',
          doctorId: 'doc-1',
          remainingHomeVisits: 3,
          remainingTelehealth: 0,
          heldTelehealth: 0,
          servicePackage: { videoQuotaPolicy: 'FIXED' },
          familyUnit: { representativeUserId: 'user-fam' },
          doctor: { user: { id: 'user-doc' } },
          members: [{ patientId: 'p-1' }],
        }),
      },
      ledger,
    );

    await expect(
      service.createAdHocEncounter(
        { id: 'user-admin', role: 'ADMIN' } as any,
        {
          contractId: 'ctr-home',
          encounterType: EncounterType.HOME_VISIT,
          desiredDate: '2099-12-03',
          slotWindow: 'EVENING',
        } as any,
      ),
    ).rejects.toThrow(/chỉ áp dụng cho Tư vấn Video/);
    expect(ledger.book).not.toHaveBeenCalled();
  });

  it('từ chối khi gói FIXED đã hết lượt khả dụng (remaining - held <= 0)', async () => {
    const { service } = buildService({
      findContract: jest.fn().mockResolvedValue({
        id: 'ctr-empty',
        contractStatus: 'ACTIVE',
        doctorId: 'doc-1',
        remainingTelehealth: 1,
        heldTelehealth: 1,
        servicePackage: { videoQuotaPolicy: 'FIXED' },
        familyUnit: { representativeUserId: 'user-fam' },
        members: [{ patientId: 'p-1' }],
      }),
    });

    await expect(
      service.createAdHocEncounter(
        { id: 'user-fam', role: 'FAMILY_REP' } as any,
        {
          contractId: 'ctr-empty',
          encounterType: EncounterType.TELEHEALTH,
          desiredDate: '2099-12-01',
          slotWindow: 'MORNING',
        } as any,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('cho phép Bác sĩ duyệt 1 chạm từ AWAITING_DOCTOR_REVIEW sang CONFIRMED kèm giờ chốt', async () => {
    const { service, session } = buildService({
      findEncounter: jest.fn().mockResolvedValue({
        id: 'enc-1',
        contractId: 'ctr-1',
        doctorId: 'doc-1',
        encounterType: EncounterType.TELEHEALTH,
        category: 'AD_HOC_ON_DEMAND',
        encounterStatus: EncounterStatus.REQUESTED,
        scheduledDate: new Date('2099-12-01T00:00:00.000Z'),
        scheduledTime: new Date('1970-01-01T08:00:00.000Z'),
        cancelReason:
          '[SCHEDULE_META:{"stage":"AWAITING_DOCTOR_REVIEW"}] Tư vấn',
        participants: [],
        doctor: { doctorName: 'BS A', user: { id: 'user-doc' } },
        contract: {
          remainingTelehealth: 2,
          servicePackage: { videoQuotaPolicy: 'FIXED' },
          familyUnit: {
            representativeUserId: 'user-fam',
            representativeUser: { fullName: 'Tuấn' },
          },
          facility: { user: { id: 'user-fac' }, userId: 'user-fac' },
        },
      }),
    });

    const res = await service.confirmEncounter(
      { id: 'user-doc', role: 'DOCTOR' } as any,
      'enc-1',
      { confirmed: true, confirmedTime: '09:30' } as any,
    );

    expect(session.commitHeldTelehealthQuota).toHaveBeenCalledWith('ctr-1');
    expect(res.encounterStatus).toBe(EncounterStatus.CONFIRMED);
  });

  it('hoàn trả 1 lượt khi Gia đình hủy lịch CONFIRMED trước giờ hẹn >= 2 giờ', async () => {
    const { service, session } = buildService({
      findEncounter: jest.fn().mockResolvedValue({
        id: 'enc-1',
        contractId: 'ctr-1',
        doctorId: 'doc-1',
        encounterType: EncounterType.TELEHEALTH,
        category: 'AD_HOC_ON_DEMAND',
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledDate: new Date('2099-12-01T00:00:00.000Z'),
        scheduledTime: new Date('1970-01-01T09:30:00.000Z'),
        contract: {
          familyUnit: { representativeUserId: 'user-fam' },
        },
      }),
    });

    const res = await service.cancelEncounter(
      { id: 'user-fam', role: 'FAMILY_REP' } as any,
      'enc-1',
      'Gia đình bận đột xuất',
    );

    expect(session.refundTelehealthQuota).toHaveBeenCalledWith('ctr-1');
    expect(res.refunded).toBe(true);
    expect(res.encounterStatus).toBe(EncounterStatus.CANCELLED);
  });

  it('KHÔNG hoàn lượt khi Gia đình hủy lịch CONFIRMED dưới 2 giờ theo giờ Việt Nam (tránh lệch +7h UTC)', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-15T01:00:00.000Z')); // 08:00 VN
    try {
      const { service, session } = buildService({
        findEncounter: jest.fn().mockResolvedValue({
          id: 'enc-1',
          contractId: 'ctr-1',
          doctorId: 'doc-1',
          encounterType: EncounterType.TELEHEALTH,
          category: 'AD_HOC_ON_DEMAND',
          encounterStatus: EncounterStatus.CONFIRMED,
          scheduledDate: new Date('2026-12-15T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T09:00:00.000Z'), // 09:00 VN (còn 1 giờ)
          contract: {
            familyUnit: { representativeUserId: 'user-fam' },
          },
        }),
      });

      const res = await service.cancelEncounter(
        { id: 'user-fam', role: 'FAMILY_REP' } as any,
        'enc-1',
        'Gia đình bận sát giờ',
      );

      expect(session.refundTelehealthQuota).not.toHaveBeenCalled();
      expect(res.refunded).toBe(false);
      expect(res.encounterStatus).toBe(EncounterStatus.CANCELLED);
    } finally {
      jest.useRealTimers();
    }
  });

  it('hoàn trả 1 lượt khi Gia đình hủy lịch CONFIRMED trước >= 2 giờ theo giờ Việt Nam', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-15T01:00:00.000Z')); // 08:00 VN
    try {
      const { service, session } = buildService({
        findEncounter: jest.fn().mockResolvedValue({
          id: 'enc-1',
          contractId: 'ctr-1',
          doctorId: 'doc-1',
          encounterType: EncounterType.TELEHEALTH,
          category: 'AD_HOC_ON_DEMAND',
          encounterStatus: EncounterStatus.CONFIRMED,
          scheduledDate: new Date('2026-12-15T00:00:00.000Z'),
          scheduledTime: new Date('1970-01-01T10:30:00.000Z'), // 10:30 VN (còn 2.5 giờ)
          contract: {
            familyUnit: { representativeUserId: 'user-fam' },
          },
        }),
      });

      const res = await service.cancelEncounter(
        { id: 'user-fam', role: 'FAMILY_REP' } as any,
        'enc-1',
        'Gia đình đổi lịch sớm',
      );

      expect(session.refundTelehealthQuota).toHaveBeenCalledWith('ctr-1');
      expect(res.refunded).toBe(true);
      expect(res.encounterStatus).toBe(EncounterStatus.CANCELLED);
    } finally {
      jest.useRealTimers();
    }
  });

  it('gửi email thông báo khi xác nhận và khi hủy lịch Tư vấn Video', async () => {
    const { service, mailer } = buildService({
      findEncounter: jest.fn().mockResolvedValue({
        id: 'enc-1',
        contractId: 'ctr-1',
        doctorId: 'doc-1',
        encounterType: EncounterType.TELEHEALTH,
        category: 'AD_HOC_ON_DEMAND',
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledDate: new Date('2099-12-01T00:00:00.000Z'),
        scheduledTime: new Date('1970-01-01T09:30:00.000Z'),
        contract: {
          familyUnit: { representativeUserId: 'user-fam' },
        },
        doctor: { user: { id: 'user-doc' } },
      }),
    });

    await service.cancelEncounter(
      { id: 'user-fam', role: 'FAMILY_REP' } as any,
      'enc-1',
      'Gia đình đổi kế hoạch',
    );

    expect(mailer.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'doc@example.com',
        subject: expect.stringContaining('Lịch Tư vấn Video đã được hủy'),
      }),
    );
  });

  it('Admin remindWrapUp: gửi thông báo cho bác sĩ khi ca còn chờ hồ sơ, từ chối ca đã hoàn tất hoặc người không phải Admin', async () => {
    const encounter = {
      id: 'enc-w-1',
      encounterStatus: EncounterStatus.PENDING_RECORD,
      doctor: { user: { id: 'user-doc' } },
    };
    const { service, session } = buildService({
      findEncounter: jest.fn().mockResolvedValue(encounter),
    });
    const res = await service.remindWrapUp(
      { id: 'admin-1', role: 'ADMIN' } as any,
      'enc-w-1',
    );
    expect(res).toEqual({ ok: true });
    expect(session.createNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-doc',
        type: 'ENCOUNTER_WRAP_UP_REMINDER',
        referenceId: 'enc-w-1',
      }),
    );

    const { service: doneSvc } = buildService({
      findEncounter: jest.fn().mockResolvedValue({
        ...encounter,
        encounterStatus: EncounterStatus.COMPLETED,
      }),
    });
    await expect(
      doneSvc.remindWrapUp({ id: 'admin-1', role: 'ADMIN' } as any, 'enc-w-1'),
    ).rejects.toThrow('Chỉ nhắc được các ca khám đang chờ hoàn tất hồ sơ.');
    await expect(
      service.remindWrapUp({ id: 'u', role: 'DOCTOR' } as any, 'enc-w-1'),
    ).rejects.toThrow('Chỉ Quản trị viên');
  });

  it('Admin recoverVideoEncounter: REFUND_ONLY hoàn +1 lượt và RESCHEDULE_MAKEUP tạo buổi Video bù + gửi email cả 2 bên', async () => {
    const baseRecoverEncounter = {
      id: 'enc-err-1',
      contractId: 'ctr-1',
      doctorId: 'doc-1',
      encounterType: EncounterType.TELEHEALTH,
      category: 'AD_HOC_ON_DEMAND',
      visitScope: EncounterVisitScope.FAMILY,
      encounterStatus: EncounterStatus.DISPUTED,
      scheduledDate: new Date('2026-12-10T00:00:00.000Z'),
      scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
      slotWindow: 'MORNING',
      participants: [{ patientId: 'pat-1' }],
      contract: {
        endDate: new Date('2099-12-31T00:00:00.000Z'),
        servicePackage: { videoQuotaPolicy: 'FIXED' },
        familyUnit: { representativeUserId: 'user-fam' },
      },
      doctor: { user: { id: 'user-doc' } },
    };

    const { service: refundSvc, session: refundSess, mailer: refundMail } =
      buildService({
        findEncounter: jest.fn().mockResolvedValue(baseRecoverEncounter),
        tx: {
          auditLog: { findFirst: jest.fn().mockResolvedValue(null) },
        },
      });

    const refundRes: any = await refundSvc.recoverVideoEncounter(
      { id: 'admin-1', role: 'ADMIN' } as any,
      'enc-err-1',
      { mode: 'REFUND_ONLY', reason: 'Lỗi nền tảng LiveKit' },
    );
    expect(refundRes.refunded).toBe(true);
    expect(refundSess.refundTelehealthQuota).toHaveBeenCalledWith('ctr-1');
    expect(refundSess.createAuditLog).toHaveBeenCalledWith(
      'admin-1',
      'RECOVER_VIDEO_REFUND',
      'enc-err-1',
    );
    expect(refundMail.sendMail).toHaveBeenCalledTimes(2);

    const { service: makeupSvc, session: makeupSess, mailer: makeupMail } =
      buildService({
        findEncounter: jest.fn().mockResolvedValue(baseRecoverEncounter),
        tx: {
          auditLog: { findFirst: jest.fn().mockResolvedValue(null) },
        },
      });

    const makeupRes: any = await makeupSvc.recoverVideoEncounter(
      { id: 'admin-1', role: 'ADMIN' } as any,
      'enc-err-1',
      {
        mode: 'RESCHEDULE_MAKEUP',
        reason: 'Hồi buổi khám Video bù cho gia đình',
        targetDate: '2099-12-16',
        slotWindow: 'AFTERNOON',
        scheduledTime: '14:30',
      },
    );
    expect(makeupRes.mode).toBe('RESCHEDULE_MAKEUP');
    expect(makeupRes.makeupEncounter.encounterStatus).toBe(
      EncounterStatus.CONFIRMED,
    );
    expect(makeupSess.createAuditLog).toHaveBeenCalledWith(
      'admin-1',
      'RECOVER_VIDEO_MAKEUP',
      'enc-err-1',
    );
    expect(makeupMail.sendMail).toHaveBeenCalledTimes(2);

    // Chặn hồi lượt lặp lại
    const { service: dupSvc } = buildService({
      findEncounter: jest.fn().mockResolvedValue(baseRecoverEncounter),
      tx: {
        auditLog: { findFirst: jest.fn().mockResolvedValue({ id: 'aud-1' }) },
      },
    });
    await expect(
      dupSvc.recoverVideoEncounter(
        { id: 'admin-1', role: 'ADMIN' } as any,
        'enc-err-1',
        { mode: 'REFUND_ONLY', reason: 'Bấm lần 2' },
      ),
    ).rejects.toThrow(/đã được Admin hồi lượt/i);
  });

  it('chặn đặt ca trong ngày sau mốc chốt của khung (kể cả khi gọi API trực tiếp)', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-15T05:00:00.000Z')); // 12:00 VN, quá mốc 11:30 của khung Sáng
    try {
      const { service } = buildService({
        findContract: jest.fn().mockResolvedValue({
          id: 'ctr-1',
          contractStatus: 'ACTIVE',
          doctorId: 'doc-1',
          remainingTelehealth: 3,
          heldTelehealth: 0,
          servicePackage: { videoQuotaPolicy: 'FIXED' },
          familyUnit: { representativeUserId: 'user-fam' },
          doctor: { user: { id: 'user-doc' } },
          members: [{ patientId: 'p-1' }],
        }),
      });

      await expect(
        service.createAdHocEncounter(
          { id: 'user-fam', role: 'FAMILY_REP' } as any,
          {
            contractId: 'ctr-1',
            encounterType: EncounterType.TELEHEALTH,
            desiredDate: '2026-12-15',
            slotWindow: 'MORNING',
          } as any,
        ),
      ).rejects.toThrow(/quá giờ đặt trong ngày/);
    } finally {
      jest.useRealTimers();
    }
  });

  it('không cho REFUND_ONLY trên ca đã NO_SHOW (tránh hoàn lượt 2 lần)', async () => {
    const { service } = buildService({
      findEncounter: jest.fn().mockResolvedValue({
        id: 'enc-ns-1',
        contractId: 'ctr-1',
        doctorId: 'doc-1',
        encounterType: EncounterType.TELEHEALTH,
        encounterStatus: EncounterStatus.NO_SHOW,
        scheduledDate: new Date('2026-12-10T00:00:00.000Z'),
        scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
        slotWindow: 'MORNING',
        participants: [],
        contract: {
          servicePackage: { videoQuotaPolicy: 'FIXED' },
          familyUnit: { representativeUserId: 'user-fam' },
        },
        doctor: { user: { id: 'user-doc' } },
      }),
    });

    await expect(
      service.recoverVideoEncounter(
        { id: 'admin-1', role: 'ADMIN' } as any,
        'enc-ns-1',
        { mode: 'REFUND_ONLY', reason: 'Hoàn lần hai' },
      ),
    ).rejects.toThrow(/đã được hoàn trước đó/);
  });

  it('bắt buộc nhập lý do khi từ chối Video, hủy lịch hoặc từ chối đổi lịch và lưu lý do vào thông báo/DB', async () => {
    const requestedEnc = {
      id: 'enc-req-1',
      contractId: 'ctr-1',
      doctorId: 'doc-1',
      encounterType: EncounterType.TELEHEALTH,
      category: 'AD_HOC_ON_DEMAND',
      encounterStatus: EncounterStatus.REQUESTED,
      scheduledDate: new Date('2099-12-01T00:00:00.000Z'),
      scheduledTime: new Date('1970-01-01T09:00:00.000Z'),
      contract: {
        familyUnit: { representativeUserId: 'user-fam' },
      },
      doctor: { user: { id: 'user-doc' } },
    };

    const { service: declineEmptySvc } = buildService({
      findEncounter: jest.fn().mockResolvedValue(requestedEnc),
    });
    await expect(
      declineEmptySvc.confirmEncounter(
        { id: 'user-doc', role: 'DOCTOR' } as any,
        'enc-req-1',
        { confirmed: false } as any,
      ),
    ).rejects.toThrow(/lý do từ chối/i);

    const {
      service: declineOkSvc,
      session: declineSession,
      mailer: declineMailer,
    } = buildService({
      findEncounter: jest.fn().mockResolvedValue(requestedEnc),
    });
    await declineOkSvc.confirmEncounter(
      { id: 'user-doc', role: 'DOCTOR' } as any,
      'enc-req-1',
      { confirmed: false, reason: 'Bác sĩ có lịch hội chẩn gấp' } as any,
    );
    expect(declineSession.updateEncounter).toHaveBeenCalledWith(
      'enc-req-1',
      expect.objectContaining({
        encounterStatus: EncounterStatus.CANCELLED,
        cancelReason: 'Bác sĩ có lịch hội chẩn gấp',
      }),
    );
    expect(declineMailer.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'fam@example.com',
        text: expect.stringContaining('Bác sĩ có lịch hội chẩn gấp'),
      }),
    );

    await expect(
      declineEmptySvc.cancelEncounter(
        { id: 'user-fam', role: 'FAMILY_REP' } as any,
        'enc-req-1',
        '   ',
      ),
    ).rejects.toThrow(/lý do hủy lịch/i);

    const { service: rejectReschedSvc } = buildService({
      findEncounter: jest.fn().mockResolvedValue({
        ...requestedEnc,
        encounterStatus: EncounterStatus.CONFIRMED,
      }),
      findRescheduleRequestById: jest.fn().mockResolvedValue({
        id: 'rr-1',
        encounterId: 'enc-req-1',
        status: 'PENDING',
        familyDecision: 'PENDING',
        doctorDecision: 'APPROVED',
        facilityDecision: 'APPROVED',
      }),
      tx: {
        encounterRescheduleRequest: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
      },
    });
    await expect(
      rejectReschedSvc.decideRescheduleRequest(
        { id: 'user-fam', role: 'FAMILY_REP' } as any,
        'enc-req-1',
        'rr-1',
        { decision: 'REJECT' } as any,
      ),
    ).rejects.toThrow(/lý do từ chối yêu cầu đổi lịch/i);
  });
});
