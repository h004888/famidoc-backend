import { DoctorContinuityService } from '../services/doctor-continuity.service';
import type { PrismaService } from '../../../core/database/prisma.service';
import type { SlotLedgerService } from '../../scheduling/slot-ledger.service';
import type { CareChatService } from '../../care-chat/care-chat.service';

describe('DoctorContinuityService -> CareChat handover hook', () => {
  it('appends a SYSTEM handover message on APPROVE and isolates errors', async () => {
    const serialized = {
      id: 'inc-1',
      contractId: 'contract-1',
      replacementDoctor: { id: 'doc-new-1', doctorName: 'BS. Lan' },
    };

    const prisma = {
      $transaction: jest.fn().mockResolvedValue(serialized),
    } as unknown as PrismaService;
    const slotLedger = {} as SlotLedgerService;
    const careChatService = {
      appendSystemMessage: jest.fn().mockResolvedValue(null),
    } as unknown as jest.Mocked<CareChatService>;

    const service = new DoctorContinuityService(
      prisma,
      slotLedger,
      careChatService,
    );

    const res = await service.decideFamilyReplacement(
      { id: 'fam-user-1', role: 'FAMILY_REP' } as never,
      'inc-1',
      { decision: 'APPROVE' } as never,
    );

    expect(res).toEqual(serialized);
    expect(careChatService.appendSystemMessage).toHaveBeenCalledWith(
      'contract-1',
      expect.stringContaining('BS. Lan'),
      'doc-new-1',
    );

    // Nếu appendSystemMessage lỗi, quyết định bàn giao vẫn thành công
    careChatService.appendSystemMessage.mockRejectedValueOnce(
      new Error('chat db down'),
    );
    await expect(
      service.decideFamilyReplacement(
        { id: 'fam-user-1', role: 'FAMILY_REP' } as never,
        'inc-1',
        { decision: 'APPROVE' } as never,
      ),
    ).resolves.toEqual(serialized);
  });
});
