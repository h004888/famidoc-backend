import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import {
  notifyContractParties,
  todayInVietnam,
} from '../../../core/business/business-helpers';
import { moneyToNumber } from '../../../core/database/prisma-transaction';
import { OPEN_CONTRACT_STATUSES } from '../pricing/doctor-quota.helper';
type AddendumTermsDetails = {
  additionalMembers?: number;
  previousMemberCount?: number;
  newMemberCount?: number;
  memberIds?: string[]; // Chỉ để xử lý phụ lục cũ được lập trước khi đổi sang mua theo số lượng.
  familyId?: string;
  facilityId?: string;
  doctorId?: string;
};

function assertAddendumActivationPrerequisites(
  parent: Prisma.MedicalContractGetPayload<{
    include: { familyUnit: true; doctor: true; facility: true };
  }>,
  item: Prisma.ContractAddendumGetPayload<{
    include: {
      signatures: {
        include: { signerUser: { select: { role: true; status: true } } };
      };
      invoices: true;
    };
  }>,
): AddendumTermsDetails {
  if (
    item.status !== 'PENDING_PAYMENT' ||
    parent.contractStatus !== 'ACTIVE' ||
    parent.startDate > todayInVietnam() ||
    parent.endDate <= todayInVietnam()
  )
    throw new ConflictException('Hợp đồng hiện không còn trong thời gian phục vụ');
  if (
    !parent.doctor ||
    parent.doctor.onboardingStatus !== 'ACTIVE' ||
    parent.doctor.facilityId !== parent.facilityId ||
    parent.facility.verificationStatus !== 'ACTIVE' ||
    parent.familyUnit.status !== 'ACTIVE'
  )
    throw new ConflictException(
      'Bác sĩ, cơ sở y tế hoặc gia đình chưa đủ điều kiện phát sinh quyền lợi dịch vụ mới',
    );
  const parties = {
    FAMILY_REP: parent.familyUnit.representativeUserId,
    HEALTHCARE_FACILITY: parent.facility.userId,
    ASSIGNED_DOCTOR: parent.doctor.userId,
  };
  const roles = [
    'FAMILY_REP',
    'ADMIN',
    'HEALTHCARE_FACILITY',
    'ASSIGNED_DOCTOR',
  ] as const;
  if (
    roles.some(
      (role) =>
        !item.signatures.some(
          (s) =>
            s.signerRole === role &&
            s.termsHash === item.termsHash &&
            s.signerUser.status === 'ACTIVE' &&
            (role === 'ADMIN'
              ? s.signerUser.role === 'ADMIN'
              : s.signerUserId === parties[role]),
        ),
    )
  )
    throw new ConflictException(
      'Phụ lục còn thiếu xác nhận bắt buộc',
    );
  if (
    moneyToNumber(item.additionalAmount) > 0 &&
    !item.invoices.some(
      (i) =>
        i.paymentStatus === 'PAID' &&
        i.acceptedTransactionId &&
        moneyToNumber(i.totalPayable) === moneyToNumber(item.additionalAmount),
    )
  )
    throw new ConflictException('Phụ lục cần thanh toán chưa được thanh toán');
  const details = item.termsSnapshot as AddendumTermsDetails;
  if (
    details.familyId !== parent.familyId ||
    details.facilityId !== parent.facilityId ||
    details.doctorId !== parent.doctorId
  )
    throw new ConflictException(
      'Các bên của hợp đồng đã thay đổi sau khi phụ lục được soạn',
    );
  return details;
}

async function resolveActivatedMemberCount(
  tx: Prisma.TransactionClient,
  parent: {
    id: string;
    memberCount: number;
    familyId: string;
    billingSnapshot: Prisma.JsonValue;
  },
  addendumType: string,
  details: AddendumTermsDetails,
): Promise<number> {
  if (addendumType === 'MEMBER_EXTENSION') {
    const terms = parent.billingSnapshot as { members?: { maxCount?: number } };
    const added = details.additionalMembers ?? details.memberIds?.length ?? 0;
    const expectedCount = details.previousMemberCount ?? parent.memberCount;
    const newCount = parent.memberCount + added;
    const requestedMemberIds = Array.isArray(details.memberIds)
      ? Array.from(new Set(details.memberIds.filter(Boolean)))
      : [];

    if (requestedMemberIds.length > 0 && tx.contractMember?.findMany) {
      await tx.$queryRaw`SELECT id FROM family_units WHERE id = ${parent.familyId}::uuid FOR UPDATE`;
      if (tx.patient?.findMany) {
        const activePatients = await tx.patient.findMany({
          where: {
            id: { in: requestedMemberIds },
            familyId: parent.familyId,
            status: 'ACTIVE',
          },
          select: { id: true },
        });
        if (activePatients.length !== requestedMemberIds.length) {
          throw new ConflictException(
            'Một hoặc nhiều thành viên bổ sung không còn ở trạng thái hoạt động trong gia đình',
          );
        }
      }
      const conflicts = await tx.contractMember.findMany({
        where: {
          patientId: { in: requestedMemberIds },
          contractId: { not: parent.id },
          contract: {
            contractStatus: { in: [...OPEN_CONTRACT_STATUSES] },
          },
        },
        select: {
          patientId: true,
          contract: { select: { contractNumber: true } },
        },
      });
      if (conflicts.length > 0) {
        throw new ConflictException(
          'Thành viên bổ sung đang thuộc một hợp đồng chăm sóc khác đang mở',
        );
      }
    }

    const contractMembers = tx.contractMember?.findMany
      ? await tx.contractMember.findMany({
          where: {
            contractId: parent.id,
            patient: { status: 'ACTIVE' },
          },
          select: { patientId: true },
        })
      : [];
    const enrolledIds = new Set(contractMembers.map((m) => m.patientId));
    for (const pid of requestedMemberIds) {
      enrolledIds.add(pid);
    }
    const effectiveMemberCount =
      enrolledIds.size > 0
        ? enrolledIds.size
        : await tx.patient.count({
            where: { familyId: parent.familyId, status: 'ACTIVE' },
          });

    if (
      !Number.isSafeInteger(added) ||
      added < 1 ||
      expectedCount !== parent.memberCount ||
      newCount > (terms.members?.maxCount ?? 6) ||
      newCount < effectiveMemberCount ||
      (details.newMemberCount !== undefined &&
        details.newMemberCount !== newCount)
    )
      throw new ConflictException(
        'Số thành viên gia đình hoặc số người đã mua đã thay đổi trước khi kích hoạt',
      );
    // Chỉ tăng số người đã mua sau khi phụ lục đủ xác nhận và đã trả phụ phí (nếu có).
    return newCount;
  }
  if (addendumType !== 'QUOTA_EXPANSION')
    throw new ConflictException('Gia hạn phải tạo hợp đồng mới');
  return parent.memberCount;
}

// Dùng chung cho phụ lục đã trả tiền và phụ lục thêm người miễn phí trong hạn mức có sẵn.
export async function activateAddendumRights(
  tx: Prisma.TransactionClient,
  contractId: string,
  addendumId: string,
) {
  await tx.$queryRaw`SELECT id FROM medical_contracts WHERE id=${contractId}::uuid FOR UPDATE`;
  const parent = await tx.medicalContract.findUniqueOrThrow({
    where: { id: contractId },
    include: {
      familyUnit: true,
      doctor: true,
      facility: true,
    },
  });
  const item = await tx.contractAddendum.findUniqueOrThrow({
    where: { id: addendumId },
    include: {
      signatures: {
        include: { signerUser: { select: { role: true, status: true } } },
      },
      invoices: true,
    },
  });
  if (item.contractId !== contractId)
    throw new ConflictException('Phụ lục thuộc về hợp đồng khác');
  if (item.status === 'ACTIVE') return item;
  const details = assertAddendumActivationPrerequisites(parent, item);
  const memberCount = await resolveActivatedMemberCount(
    tx,
    parent,
    item.addendumType,
    details,
  );
  // Chỉ cộng quyền lợi đúng một lần; trạng thái ACTIVE và quota cùng commit với nhau.
  await tx.medicalContract.update({
    where: { id: contractId },
    data: {
      memberCount,
      remainingHomeVisits: { increment: item.extraHomeVisits },
      remainingTelehealth: { increment: item.extraTelehealth },
    },
  });
  if (
    item.addendumType === 'MEMBER_EXTENSION' &&
    Array.isArray(details.memberIds) &&
    details.memberIds.length > 0 &&
    tx.contractMember?.createMany
  ) {
    const uniqueAddedIds = Array.from(new Set(details.memberIds.filter(Boolean)));
    await tx.contractMember.createMany({
      data: uniqueAddedIds.map((patientId) => ({
        contractId,
        patientId,
        addedByAddendumId: item.id,
      })),
      skipDuplicates: true,
    });
    if (tx.patient?.findFirst) {
      const addedSelf = await tx.patient.findFirst({
        where: {
          id: { in: uniqueAddedIds },
          relationshipToHead: { equals: 'SELF', mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (addedSelf) {
        await tx.medicalContract.update({
          where: { id: contractId },
          data: { isProxyRegistration: false },
        });
      }
    }
  }
  const updated = await tx.contractAddendum.update({
    where: { id: item.id },
    data: { status: 'ACTIVE', activatedAt: new Date() },
  });
  await notifyContractParties(
    tx,
    parent,
    'Phụ lục đã có hiệu lực',
    'Phụ lục đã đủ xác nhận và nghĩa vụ thanh toán, quyền lợi đã được cập nhật.',
    'ADDENDUM_ACTIVE',
  );
  await tx.auditLog.create({
    data: {
      action: 'ACTIVATE_CONTRACT_ADDENDUM',
      resourceName: 'contract_addenda',
      resourceId: item.id,
      clientIp: 'system',
    },
  });
  return updated;
}
