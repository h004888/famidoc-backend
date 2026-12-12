import { HttpStatus } from '@nestjs/common';
import { ContractErrorCode } from '../../../core/constants/error-codes.constant';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import type { SlotLedgerService } from '../../scheduling/slot-ledger.service';
import type {
  ChangeContract,
  ContractsSession,
} from '../repositories/interfaces/contracts.repository.interface';

export interface TerminateContractInSessionParams {
  actor: AuthenticatedUser;
  contractId: string;
  contract: ChangeContract;
  reason: string;
  /** Trạng thái đích của kỳ gia hạn chờ hiệu lực bị hủy theo. */
  childStatus: 'CANCELLED' | 'TERMINATED';
}

/**
 * Nguồn logic chấm dứt hợp đồng duy nhất: gia đình tự hủy, luồng 3 bên và các
 * nhánh chấm dứt từ hồ sơ sự cố bác sĩ. Phải chạy trong transaction của caller.
 */
export async function terminateContractInSession(
  session: ContractsSession,
  { slotLedger }: { slotLedger?: SlotLedgerService },
  {
    actor,
    contractId,
    contract,
    reason,
    childStatus,
  }: TerminateContractInSessionParams,
): Promise<void> {
  if (await session.hasEncounterInProgress(contractId)) {
    throw new BaseApiException({
      errorCode: ContractErrorCode.CONTRACT_HAS_ONGOING_ENCOUNTER,
      message:
        'Hợp đồng đang có lượt khám diễn ra. Vui lòng hoàn tất lượt khám trước khi chấm dứt hợp đồng.',
      status: HttpStatus.CONFLICT,
    });
  }
  // Chấm dứt quyền dịch vụ, giải phóng panel & giữ chỗ; giữ nguyên tiền đã nhận và toàn bộ bệnh án.
  await session.updateContractStatus(contractId, 'TERMINATED', reason);
  await session.cancelUnpaidRights(contractId);
  const tx = session.getTx?.();
  if (tx && slotLedger?.releaseContractHolds) {
    await slotLedger.releaseContractHolds(tx, contractId);
  }
  if (tx?.doctorContinuityIncident?.updateMany) {
    await tx.doctorContinuityIncident.updateMany({
      where: {
        contractId,
        status: {
          in: [
            'OPEN',
            'PENDING_DOCTOR_ACCEPT',
            'PENDING_FAMILY_CONSENT',
            'ESCALATED_NO_REPLACEMENT',
          ],
        },
      },
      data: {
        status: 'CANCELLED',
        resolvedAt: new Date(),
      },
    });
  }
  const childRenewals =
    (await session.findChildRenewalsBySourceId?.(contractId)) ?? [];
  for (const child of childRenewals) {
    if (
      child.contractStatus === 'PENDING_PAYMENT' ||
      child.contractStatus === 'PENDING_ACTIVATION'
    ) {
      await session.updateContractStatus(
        child.id,
        childStatus,
        'Hủy kỳ gia hạn chờ hiệu lực do hợp đồng kỳ hiện tại bị chấm dứt',
      );
      await session.cancelUnpaidRights(child.id);
      if (tx && slotLedger?.releaseContractHolds) {
        await slotLedger.releaseContractHolds(tx, child.id);
      }
      await session.recordChange(
        actor.id,
        child,
        'CANCEL_RENEWAL_ON_SOURCE_TERMINATION',
        child.id,
      );
    }
  }
  if (contract.doctorId) {
    await session.refreshDoctorPanel(contract.doctorId);
  }
}
