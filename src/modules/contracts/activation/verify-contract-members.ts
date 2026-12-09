import { Prisma } from '@prisma/client';

export interface VerifyContractMembersOptions {
  contractId: string;
  doctorId?: string | null;
  doctorUserId?: string | null;
  now?: Date;
}

/**
 * Tự động đánh dấu VERIFIED cho các bệnh nhân ACTIVE thuộc ContractMember
 * khi hợp đồng chuyển sang trạng thái ACTIVE, giữ nguyên các hồ sơ đã VERIFIED trước đó.
 */
export async function verifyContractMembersOnActivation(
  tx: Prisma.TransactionClient,
  options: VerifyContractMembersOptions,
): Promise<number> {
  const txAny = tx as unknown as {
    patient?: { updateMany?: (args: unknown) => Promise<{ count: number }> };
    doctor?: {
      findUnique?: (
        args: unknown,
      ) => Promise<{ userId?: string | null } | null>;
    };
  };

  if (typeof txAny.patient?.updateMany !== 'function') {
    return 0;
  }

  let verifiedByUserId = options.doctorUserId ?? null;
  if (
    !verifiedByUserId &&
    options.doctorId &&
    typeof txAny.doctor?.findUnique === 'function'
  ) {
    const doc = await tx.doctor.findUnique({
      where: { id: options.doctorId },
      select: { userId: true },
    });
    verifiedByUserId = doc?.userId ?? null;
  }

  const verifiedAt = options.now ?? new Date();

  const result = await tx.patient.updateMany({
    where: {
      status: 'ACTIVE',
      verificationStatus: { not: 'VERIFIED' },
      contractMembers: {
        some: { contractId: options.contractId },
      },
    },
    data: {
      verificationStatus: 'VERIFIED',
      verifiedAt,
      verificationNote: null,
      ...(verifiedByUserId ? { verifiedByUserId } : {}),
    },
  });

  return result?.count ?? 0;
}
