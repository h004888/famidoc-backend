import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import {
  createTermsHash,
  todayInVietnam,
} from '../../../core/business/business-helpers';
import { PrismaService } from '../../../core/database/prisma.service';
import { CareChatService } from '../../care-chat/care-chat.service';
import {
  SlotLedgerService,
  type SlotVisitType,
  type SlotWindowName,
} from '../../scheduling/slot-ledger.service';
import { mapTimeToSlotWindow } from '../../encounters/utils/two-slot-schedule.util';
import {
  buildActiveAndHeldWhere,
  computeQuotaMetrics,
  countActiveAndHeldMap,
} from '../pricing/doctor-quota.helper';
import type {
  CloseIncidentDoctorResumedDto,
  DoctorHandoverDecisionDto,
  EscalateIncidentDto,
  FamilyIncidentChoiceDto,
  FamilyReplacementDecisionDto,
  ProposeReplacementDoctorDto,
  TerminateIncidentContractDto,
  WithdrawReplacementProposalDto,
} from '../dtos/doctor-continuity-decision.dto';
import {
  OPEN_INCIDENT_STATUSES,
  type ListDoctorIncidentsQueryDto,
} from '../dtos/list-doctor-incidents-query.dto';
export { OPEN_INCIDENT_STATUSES };
import type {
  ReportDoctorIncidentDto,
  UpdateDoctorAvailabilityDto,
} from '../dtos/report-doctor-incident.dto';
import { resolveAvatarUrl } from '../../../shared/utils/avatar-url.util';
import { StorageService } from '../../../core/services/storage.service';
import {
  cancelPendingProfileRevisions,
  deleteStoredFilesQuietly,
} from '../../doctors/utils/profile-revision-cancel.util';
import {
  ContractErrorCode,
  DoctorIncidentErrorCode,
} from '../../../core/constants/error-codes.constant';
import { BaseApiException } from '../../../core/exceptions/api.exception';
import { PrismaContractsSession } from '../repositories/impl/contracts.repository.impl';
import { terminateContractInSession } from '../utils/contract-termination.util';

export const FAMILY_CHOICE_WINDOW_HOURS = 24;
export const FAMILY_CHOICE_REMINDER_HOURS = 6;
export const FACILITY_DEFAULT_SLA_HOURS = 48;

/** Trạng thái còn chờ CSYT/bác sĩ xử lý nên SLA vẫn tính. */
export const SLA_TRACKED_STATUSES = ['OPEN', 'PENDING_DOCTOR_ACCEPT'] as const;

export const INCIDENT_INTERIM_RESCHEDULE_NOTICE =
  'Bác sĩ phụ trách gặp sự cố, lịch sẽ được sắp xếp lại khi có bác sĩ thay thế';

const ONGOING_ENCOUNTER_STATUSES = [
  'ON_THE_WAY',
  'ARRIVED',
  'IN_PROGRESS',
] as const;

const FUTURE_TRANSFERABLE_STATUSES = ['REQUESTED', 'CONFIRMED'] as const;

const CLINICAL_TIER_RANK: Record<string, number> = {
  SENIOR: 3,
  STANDARD: 2,
  JUNIOR: 1,
};

function formatDateIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function inferSlotWindow(
  slotWindow: string | null | undefined,
  scheduledTime: Date | null | undefined,
): SlotWindowName {
  if (
    slotWindow === 'MORNING' ||
    slotWindow === 'AFTERNOON' ||
    slotWindow === 'EVENING'
  ) {
    return slotWindow;
  }
  if (scheduledTime instanceof Date && !Number.isNaN(scheduledTime.getTime())) {
    return mapTimeToSlotWindow(scheduledTime);
  }
  return 'MORNING';
}

function inferVisitType(encounterType: string): SlotVisitType {
  return encounterType === 'TELEHEALTH' ? 'VIDEO' : 'HOME_VISIT';
}

function generateIncidentCode(now: Date, index: number): string {
  const ymd = todayInVietnam(now).toISOString().slice(0, 10).replace(/-/g, '');
  const rand = randomBytes(3).toString('hex').toUpperCase();
  return `INC-${ymd}-${rand}${index + 1}`;
}

function generateReplacementAddendumNumber(now: Date): string {
  const ymd = todayInVietnam(now).toISOString().slice(2, 10).replace(/-/g, '');
  const rand = randomBytes(3).toString('hex').toUpperCase();
  return `PL-BS-${ymd}-${rand}`;
}

function isUnconfirmedCadenceDraft(enc: {
  encounterStatus?: string | null;
  cancelReason?: string | null;
}): boolean {
  if (enc.encounterStatus !== 'REQUESTED') return false;
  const raw = enc.cancelReason ?? '';
  return (
    raw.includes('CADENCE_DRAFT') ||
    raw.includes('AWAITING_FAMILY_CONFIRM') ||
    raw.includes('MANUAL_SLOT_REQUIRED') ||
    raw.includes('Khung dự thảo')
  );
}

function isPrismaUniqueError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  return (
    code === 'P2002' || /23505|duplicate key|unique constraint/i.test(message)
  );
}

function isIncidentCodeUniqueError(error: unknown): boolean {
  const metaTarget = (error as { meta?: { target?: string | string[] } } | null)
    ?.meta?.target;
  const targetStr = Array.isArray(metaTarget)
    ? metaTarget.join(',')
    : typeof metaTarget === 'string'
      ? metaTarget
      : '';
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  return /incident_code|incidentCode/i.test(`${targetStr} ${message}`);
}

function appendHistory(
  existing: unknown,
  entry: Record<string, unknown>,
): Prisma.InputJsonValue {
  const list = Array.isArray(existing) ? existing : [];
  return [...list, entry] as unknown as Prisma.InputJsonValue;
}

@Injectable()
export class DoctorContinuityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly slotLedger: SlotLedgerService,
    @Optional() private readonly careChatService?: CareChatService,
    @Optional() private readonly storage?: StorageService,
  ) {}

  async reportIncident(
    actor: AuthenticatedUser,
    dto: ReportDoctorIncidentDto,
    clientIp = 'unknown',
  ) {
    if (!['DOCTOR', 'HEALTHCARE_FACILITY', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Bạn không có quyền báo sự cố bất khả kháng từ phía bác sĩ',
      );
    }

    const now = new Date();
    // SLA 48h của CSYT bắt đầu tính khi gia đình chọn đợi CSYT (hoặc hết 24h tự chuyển).
    // Tại thời điểm báo sự cố, khởi tạo familyChoiceDeadlineAt = now + 24h.
    const slaHours =
      actor.role === 'ADMIN'
        ? (dto.slaHours ?? FACILITY_DEFAULT_SLA_HOURS)
        : FACILITY_DEFAULT_SLA_HOURS;
    const familyChoiceDeadlineAt = new Date(
      now.getTime() + FAMILY_CHOICE_WINDOW_HOURS * 3_600_000,
    );
    const slaDeadlineAt = new Date(
      now.getTime() + (FAMILY_CHOICE_WINDOW_HOURS + slaHours) * 3_600_000,
    );

    return this.prisma.$transaction(async (tx) => {
      const doctor = await this.resolveTargetDoctorForReport(
        tx,
        actor,
        dto.doctorId,
      );

      if (
        (doctor as { onboardingStatus?: string }).onboardingStatus &&
        (doctor as { onboardingStatus?: string }).onboardingStatus !== 'ACTIVE'
      ) {
        throw new BadRequestException(
          'Chỉ có thể báo sự cố bất khả kháng cho bác sĩ đang ở trạng thái hoạt động',
        );
      }

      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM doctors WHERE id=${doctor.id}::uuid FOR UPDATE`;
      }

      if (dto.contractIds !== undefined && dto.contractIds.length === 0) {
        throw new BadRequestException(
          'Danh sách contractIds khi được chỉ định phải có ít nhất 1 hợp đồng',
        );
      }

      const normalizedEvidenceNote = dto.evidenceNote?.trim() || null;

      const activeContracts = await tx.medicalContract.findMany({
        where: {
          doctorId: doctor.id,
          contractStatus: 'ACTIVE',
          ...(dto.contractIds?.length ? { id: { in: dto.contractIds } } : {}),
        },
        include: {
          familyUnit: {
            select: {
              id: true,
              representativeUserId: true,
              representativeUser: { select: { fullName: true } },
            },
          },
          facility: {
            select: { id: true, userId: true, facilityName: true },
          },
        },
      });

      if (
        dto.contractIds?.length &&
        activeContracts.length !== dto.contractIds.length
      ) {
        throw new BadRequestException(
          'Một hoặc nhiều hợp đồng trong contractIds không tồn tại, không thuộc bác sĩ này hoặc không còn hiệu lực',
        );
      }

      if (
        activeContracts.length === 0 &&
        (doctor as { acceptingNewContracts?: boolean }).acceptingNewContracts ===
          false
      ) {
        throw new ConflictException(
          'Bác sĩ đã ở trạng thái tạm ngưng nhận hợp đồng mới',
        );
      }

      const pendingContractCount =
        activeContracts.length === 0 &&
        typeof tx.medicalContract.count === 'function'
          ? await tx.medicalContract.count({
              where: {
                doctorId: doctor.id,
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
            })
          : 0;

      await tx.doctor.update({
        where: { id: doctor.id },
        data: {
          acceptingNewContracts: false,
          unavailableReason: dto.reasonDetail,
          unavailableSince:
            (doctor as { unavailableSince?: Date | null }).unavailableSince ??
            now,
        },
      });

      const ongoingEncounters = await tx.encounter.findMany({
        where: {
          doctorId: doctor.id,
          encounterStatus: { in: [...ONGOING_ENCOUNTER_STATUSES] },
        },
        select: {
          id: true,
          contractId: true,
          encounterStatus: true,
          scheduledDate: true,
          scheduledTime: true,
        },
      });

      const contractIds = activeContracts.map((c) => c.id);
      const existingOpenIncidents = contractIds.length
        ? await tx.doctorContinuityIncident.findMany({
            where: {
              contractId: { in: contractIds },
              status: { in: [...OPEN_INCIDENT_STATUSES] },
            },
            select: { contractId: true, id: true, incidentCode: true },
          })
        : [];
      const openByContractId = new Set(
        existingOpenIncidents.map((item) => item.contractId),
      );

      const createdIncidents: any[] = [];
      const skippedContractIds: string[] = [];

      for (let i = 0; i < activeContracts.length; i += 1) {
        const contract = activeContracts[i];
        if (openByContractId.has(contract.id)) {
          skippedContractIds.push(contract.id);
          continue;
        }

        let incident: any = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const hasSavepoint = typeof tx.$executeRawUnsafe === 'function';
          if (hasSavepoint) {
            await tx.$executeRawUnsafe('SAVEPOINT create_continuity_incident');
          }
          try {
            incident = await tx.doctorContinuityIncident.create({
              data: {
                incidentCode: generateIncidentCode(now, i),
                contractId: contract.id,
                facilityId: contract.facilityId,
                originalDoctorId: doctor.id,
                reportedByUserId: actor.id,
                reportedByRole: actor.role as any,
                reasonCategory: dto.reasonCategory as any,
                reasonDetail: dto.reasonDetail,
                evidenceNote: normalizedEvidenceNote,
                status: 'AWAITING_FAMILY_CHOICE',
                familyChoiceDeadlineAt,
                slaDeadlineAt,
                proposalHistory: [
                  {
                    type: 'INCIDENT_REPORTED',
                    actorUserId: actor.id,
                    actorRole: actor.role,
                    reasonCategory: dto.reasonCategory,
                    reasonDetail: dto.reasonDetail,
                    evidenceNote: normalizedEvidenceNote,
                    familyChoiceDeadlineAt: familyChoiceDeadlineAt.toISOString(),
                    at: now.toISOString(),
                  },
                ] as unknown as Prisma.InputJsonValue,
              },
            });
            if (hasSavepoint) {
              await tx.$executeRawUnsafe(
                'RELEASE SAVEPOINT create_continuity_incident',
              );
            }
            break;
          } catch (error) {
            if (hasSavepoint) {
              await tx.$executeRawUnsafe(
                'ROLLBACK TO SAVEPOINT create_continuity_incident',
              );
            }
            if (isPrismaUniqueError(error)) {
              if (isIncidentCodeUniqueError(error) && attempt < 2) {
                continue;
              }
              throw new ConflictException(
                'Hợp đồng này đã có một hồ sơ sự cố gián đoạn bác sĩ đang mở',
              );
            }
            throw error;
          }
        }
        createdIncidents.push(incident);

        await this.createNotifications(tx, [
          {
            userId: contract.familyUnit.representativeUserId,
            title: 'Thông báo sự cố gián đoạn bác sĩ — Vui lòng chọn hướng xử lý',
            content: `Bác sĩ ${doctor.doctorName} phụ trách hợp đồng ${contract.contractNumber} gặp sự cố bất khả kháng. Gia đình vui lòng chọn trong vòng ${FAMILY_CHOICE_WINDOW_HOURS} giờ: (1) Đợi Cơ sở y tế ${contract.facility.facilityName} đề xuất bác sĩ thay thế, hoặc (2) Hủy hợp đồng. Sau ${FAMILY_CHOICE_WINDOW_HOURS} giờ nếu gia đình chưa chọn, hệ thống sẽ tự động chuyển yêu cầu sang Cơ sở y tế để tìm bác sĩ thay thế. Các lịch hẹn sắp tới sẽ được sắp xếp lại khi có bác sĩ thay thế.`,
            type: 'DOCTOR_INCIDENT_REPORTED',
            referenceId: incident.id,
          },
        ]);
      }

      if (createdIncidents.length > 0) {
        // Chỉ gắn cờ, không hủy: ca đang diễn ra được cảnh báo riêng cho CSYT.
        await tx.encounter.updateMany({
          where: {
            contractId: { in: createdIncidents.map((item) => item.contractId) },
            doctorId: doctor.id,
            scheduledDate: { gte: todayInVietnam(now) },
            encounterStatus: { in: [...FUTURE_TRANSFERABLE_STATUSES] },
          },
          data: {
            needsReschedule: true,
            rescheduleNotice: INCIDENT_INTERIM_RESCHEDULE_NOTICE,
          },
        });
      }

      const adminUsers = await tx.user.findMany({
        where: { role: 'ADMIN', status: 'ACTIVE' },
        select: { id: true },
      });

      const warningText =
        ongoingEncounters.length > 0
          ? ` CẢNH BÁO KHẨN: Bác sĩ hiện có ${ongoingEncounters.length} lượt khám đang diễn ra cần điều phối ngay.`
          : '';

      const notificationsToSend: Array<{
        userId: string;
        title: string;
        content: string;
        type: string;
        referenceId: string | null;
      }> = [];

      const defaultIncidentReferenceId =
        createdIncidents[0]?.id ?? existingOpenIncidents[0]?.id ?? null;

      if (doctor.facility?.userId) {
        notificationsToSend.push({
          userId: doctor.facility.userId,
          title: 'Bác sĩ gặp sự cố bất khả kháng — Cần bố trí thay thế',
          content: `Bác sĩ ${doctor.doctorName} đã tạm ngừng tiếp nhận hợp đồng mới (${dto.reasonDetail}). Có ${createdIncidents.length} hợp đồng đang hiệu lực cần bố trí bác sĩ thay thế trong vòng ${slaHours} giờ.${warningText}`,
          type: 'DOCTOR_INCIDENT_REPORTED',
          referenceId: defaultIncidentReferenceId,
        });
      }

      for (const admin of adminUsers) {
        notificationsToSend.push({
          userId: admin.id,
          title: 'Sự cố gián đoạn bác sĩ cần theo dõi SLA',
          content: `Bác sĩ ${doctor.doctorName} (${doctor.facility?.facilityName ?? 'CSYT'}) phát sinh sự cố bất khả kháng, ảnh hưởng ${createdIncidents.length} hợp đồng đang hiệu lực.${warningText}`,
          type: 'DOCTOR_INCIDENT_REPORTED',
          referenceId: defaultIncidentReferenceId,
        });
      }

      if (actor.id !== doctor.userId) {
        notificationsToSend.push({
          userId: doctor.userId,
          title: 'Đã ghi nhận sự cố tạm ngừng phụ trách hợp đồng',
          content: `${actor.role === 'ADMIN' ? 'Quản trị viên' : 'Cơ sở y tế'} đã ghi nhận sự cố bất khả kháng thay cho bạn (${dto.reasonDetail}). Trạng thái nhận hợp đồng mới đã được tạm dừng và ${createdIncidents.length} hợp đồng đang hiệu lực đang được điều phối bàn giao.`,
          type: 'DOCTOR_INCIDENT_REPORTED',
          referenceId: defaultIncidentReferenceId,
        });
      }

      await this.createNotifications(tx, notificationsToSend);

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'REPORT_DOCTOR_FORCE_MAJEURE_INCIDENT',
          resourceName: 'doctor_continuity_incidents',
          resourceId: createdIncidents[0]?.id ?? doctor.id,
          clientIp,
          details: {
            doctorId: doctor.id,
            reasonCategory: dto.reasonCategory,
            createdIncidentIds: createdIncidents.map((item) => item.id),
            skippedContractIds,
            ongoingEncounterCount: ongoingEncounters.length,
          } as unknown as Prisma.InputJsonValue,
        },
      });

      return {
        doctorId: doctor.id,
        doctorName: doctor.doctorName,
        acceptingNewContracts: false,
        createdCount: createdIncidents.length,
        pendingContractCount,
        createdIncidents,
        skippedContractIds,
        ongoingEncounterWarnings: ongoingEncounters,
      };
    });
  }

  async updateDoctorAvailability(
    actor: AuthenticatedUser,
    doctorId: string,
    dto: UpdateDoctorAvailabilityDto,
    clientIp = 'unknown',
  ) {
    if (!['HEALTHCARE_FACILITY', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ Cơ sở y tế chủ quản hoặc Quản trị viên mới có quyền cập nhật trạng thái sẵn sàng của bác sĩ',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const doctor = await tx.doctor.findUnique({
        where: { id: doctorId },
        include: { facility: { select: { id: true, userId: true } } },
      });
      if (!doctor) {
        throw new NotFoundException('Không tìm thấy hồ sơ bác sĩ');
      }
      if (
        actor.role === 'HEALTHCARE_FACILITY' &&
        doctor.facility.userId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền cập nhật bác sĩ thuộc cơ sở y tế khác',
        );
      }
      if (dto.acceptingNewContracts && doctor.onboardingStatus !== 'ACTIVE') {
        throw new ConflictException(
          'Chỉ có thể mở lại nhận hợp đồng mới cho bác sĩ đang hoạt động',
        );
      }
      if (dto.acceptingNewContracts && tx.doctorContinuityIncident?.count) {
        const openIncidentCount = await tx.doctorContinuityIncident.count({
          where: {
            originalDoctorId: doctor.id,
            status: { in: [...OPEN_INCIDENT_STATUSES] },
          },
        });
        if (openIncidentCount > 0) {
          throw new ConflictException(
            `Không thể mở lại tiếp nhận hợp đồng mới khi bác sĩ vẫn còn ${openIncidentCount} hồ sơ sự cố bất khả kháng chưa được xử lý xong`,
          );
        }
      }

      const normalizedReason = dto.reason?.trim() || null;

      const updated = await tx.doctor.update({
        where: { id: doctor.id },
        data: {
          acceptingNewContracts: dto.acceptingNewContracts,
          unavailableReason: dto.acceptingNewContracts
            ? null
            : (normalizedReason ??
              doctor.unavailableReason ??
              'Tạm ngưng tiếp nhận'),
          unavailableSince: dto.acceptingNewContracts ? null : new Date(),
        },
        select: {
          id: true,
          doctorName: true,
          onboardingStatus: true,
          acceptingNewContracts: true,
          unavailableReason: true,
          unavailableSince: true,
        },
      });

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'UPDATE_DOCTOR_AVAILABILITY',
          resourceName: 'doctors',
          resourceId: doctor.id,
          clientIp,
          details: {
            acceptingNewContracts: dto.acceptingNewContracts,
            reason: normalizedReason,
          } as unknown as Prisma.InputJsonValue,
        },
      });

      return updated;
    });
  }

  async listIncidents(
    actor: AuthenticatedUser,
    query: ListDoctorIncidentsQueryDto,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const now = new Date();

    const where: Prisma.DoctorContinuityIncidentWhereInput = {};
    if (actor.role === 'FAMILY_REP') {
      where.contract = {
        familyUnit: { representativeUserId: actor.id },
      };
    } else if (actor.role === 'HEALTHCARE_FACILITY') {
      where.facility = { userId: actor.id };
    } else if (actor.role === 'DOCTOR') {
      where.OR = [
        { originalDoctor: { userId: actor.id } },
        { proposedDoctor: { userId: actor.id } },
        { replacementDoctor: { userId: actor.id } },
      ];
    } else if (actor.role !== 'ADMIN') {
      throw new ForbiddenException('Không có quyền xem danh sách sự cố bác sĩ');
    }

    if (query.status) {
      where.status = query.status as any;
    }
    if (query.contractId) {
      where.contractId = query.contractId;
    }
    if (query.overdueOnly) {
      if (
        query.status &&
        !(SLA_TRACKED_STATUSES as readonly string[]).includes(query.status)
      ) {
        return {
          items: [],
          total: 0,
          page,
          limit,
          totalPages: 1,
        };
      }
      where.slaDeadlineAt = { lt: now };
      if (!query.status) {
        where.status = {
          in: [...SLA_TRACKED_STATUSES],
        };
      }
    }

    const [total, rows] = await Promise.all([
      this.prisma.doctorContinuityIncident.count({ where }),
      this.prisma.doctorContinuityIncident.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: this.incidentInclude(),
      }),
    ]);

    return {
      items: rows.map((row) => this.serializeIncident(row, now)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async getIncidentDetail(actor: AuthenticatedUser, incidentId: string) {
    const incident = await this.prisma.doctorContinuityIncident.findUnique({
      where: { id: incidentId },
      include: this.incidentInclude(),
    });
    if (!incident) {
      throw new NotFoundException(
        'Không tìm thấy hồ sơ sự cố gián đoạn bác sĩ',
      );
    }

    this.assertIncidentReadAccess(actor, incident);

    const today = todayInVietnam();
    const upcomingEncounters = await this.prisma.encounter.findMany({
      where: {
        contractId: incident.contractId,
        scheduledDate: { gte: today },
        encounterStatus: { in: [...FUTURE_TRANSFERABLE_STATUSES] },
      },
      orderBy: [{ scheduledDate: 'asc' }, { scheduledTime: 'asc' }],
      select: {
        id: true,
        doctorId: true,
        encounterType: true,
        scheduledDate: true,
        scheduledTime: true,
        slotWindow: true,
        encounterStatus: true,
        needsReschedule: true,
        rescheduleNotice: true,
      },
    });

    const conflictEncounters =
      incident.proposedDoctorId &&
      ['PENDING_DOCTOR_ACCEPT', 'PENDING_FAMILY_CONSENT'].includes(
        incident.status,
      ) &&
      upcomingEncounters.length > 0
        ? await this.computeConflictEncounters(
            this.prisma as unknown as Prisma.TransactionClient,
            incident.proposedDoctorId,
            incident.contractId,
            upcomingEncounters,
          )
        : [];
    const conflictEncounterIds = new Set(conflictEncounters.map((c) => c.id));

    return {
      ...this.serializeIncident(incident, new Date()),
      conflictEncounters,
      upcomingEncounters: upcomingEncounters.map((enc) => ({
        id: enc.id,
        encounterType: enc.encounterType,
        scheduledDate: formatDateIso(enc.scheduledDate),
        slotWindow: inferSlotWindow(enc.slotWindow, enc.scheduledTime),
        encounterStatus: enc.encounterStatus,
        needsReschedule: enc.needsReschedule,
        rescheduleNotice: enc.rescheduleNotice,
        willConflictWithProposedDoctor: conflictEncounterIds.has(enc.id),
      })),
    };
  }

  async listCandidateDoctors(actor: AuthenticatedUser, incidentId: string) {
    if (!['HEALTHCARE_FACILITY', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ Cơ sở y tế chủ quản hoặc Quản trị viên mới có quyền xem danh sách bác sĩ thay thế',
      );
    }

    const incident = await this.prisma.doctorContinuityIncident.findUnique({
      where: { id: incidentId },
      include: {
        facility: { select: { id: true, userId: true } },
        originalDoctor: {
          select: { id: true, clinicalTier: true, specialty: true },
        },
      },
    });
    if (!incident) {
      throw new NotFoundException(
        'Không tìm thấy hồ sơ sự cố gián đoạn bác sĩ',
      );
    }
    if (
      actor.role === 'HEALTHCARE_FACILITY' &&
      incident.facility.userId !== actor.id
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền xem ứng viên thay thế của cơ sở y tế khác',
      );
    }

    const today = todayInVietnam();
    const hasActiveStaffing = await this.hasActiveStaffingContract(
      this.prisma,
      incident.facilityId,
      today,
    );
    if (!hasActiveStaffing) {
      return {
        incidentId: incident.id,
        contractId: incident.contractId,
        originalDoctorTier: incident.originalDoctor.clinicalTier,
        totalFutureEncounters: 0,
        candidates: [],
      };
    }

    const doctors = await this.prisma.doctor.findMany({
      where: {
        facilityId: incident.facilityId,
        id: { not: incident.originalDoctorId },
        onboardingStatus: 'ACTIVE',
        acceptingNewContracts: true,
        user: { status: 'ACTIVE' },
      },
      include: {
        user: { select: { avatarUrl: true, phone: true, email: true } },
      },
    });

    const loadMap = await countActiveAndHeldMap(
      this.prisma,
      doctors.map((d) => d.id),
    );

    const upcomingEncounters = await this.prisma.encounter.findMany({
      where: {
        contractId: incident.contractId,
        scheduledDate: { gte: today },
        encounterStatus: { in: [...FUTURE_TRANSFERABLE_STATUSES] },
      },
      orderBy: [{ scheduledDate: 'asc' }, { scheduledTime: 'asc' }],
      select: {
        id: true,
        encounterType: true,
        scheduledDate: true,
        scheduledTime: true,
        slotWindow: true,
        encounterStatus: true,
        cancelReason: true,
      },
    });

    const origTierRank =
      CLINICAL_TIER_RANK[incident.originalDoctor.clinicalTier] ?? 2;

    const eligible: Array<Record<string, unknown>> = [];
    for (const doc of doctors) {
      const activeAndHeldCount =
        loadMap.get(doc.id) ?? doc.activePanelCount ?? 0;
      const quota = computeQuotaMetrics(
        doc.maxPanelCapacity,
        activeAndHeldCount,
      );
      if (quota.isQuotaFull) continue;

      const conflictEncounters =
        upcomingEncounters.length > 0
          ? await this.computeConflictEncounters(
              this.prisma as unknown as Prisma.TransactionClient,
              doc.id,
              incident.contractId,
              upcomingEncounters,
            )
          : [];
      const conflictDates = conflictEncounters.map((enc) => enc.scheduledDate);

      const tierRank = CLINICAL_TIER_RANK[doc.clinicalTier] ?? 2;
      eligible.push({
        id: doc.id,
        doctorName: doc.doctorName,
        academicTitle: doc.academicTitle,
        specialty: doc.specialty,
        experienceYears: doc.experienceYears,
        clinicalTier: doc.clinicalTier,
        ratingAvg: Number(doc.ratingAvg ?? 5),
        totalReviews: doc.totalReviews ?? 0,
        avatarUrl: resolveAvatarUrl(doc.user?.avatarUrl),
        activePanelCount: quota.activeAndHeldCount,
        maxPanelCapacity: quota.maxCapacity,
        remainingSlots: quota.remainingSlots,
        isTierEquivalentOrHigher: tierRank >= origTierRank,
        conflictCount: conflictDates.length,
        conflictDates,
        conflictEncounters,
        totalFutureEncounters: upcomingEncounters.length,
      });
    }

    eligible.sort((a, b) => {
      const tierDiff =
        Number(b.isTierEquivalentOrHigher) - Number(a.isTierEquivalentOrHigher);
      if (tierDiff !== 0) return tierDiff;
      const conflictDiff = Number(a.conflictCount) - Number(b.conflictCount);
      if (conflictDiff !== 0) return conflictDiff;
      return Number(b.remainingSlots) - Number(a.remainingSlots);
    });

    return {
      incidentId: incident.id,
      contractId: incident.contractId,
      originalDoctorTier: incident.originalDoctor.clinicalTier,
      totalFutureEncounters: upcomingEncounters.length,
      candidates: eligible,
    };
  }

  async proposeReplacementDoctor(
    actor: AuthenticatedUser,
    incidentId: string,
    dto: ProposeReplacementDoctorDto,
    clientIp = 'unknown',
  ) {
    if (actor.role !== 'HEALTHCARE_FACILITY') {
      throw new ForbiddenException(
        'Chỉ Cơ sở y tế chủ quản mới có quyền đề xuất bác sĩ thay thế trong cơ sở',
      );
    }

    const now = new Date();
    const normalizedNote = dto.note?.trim() || null;
    return this.prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM doctor_continuity_incidents WHERE id=${incidentId}::uuid FOR UPDATE`;
      }
      const incident = await tx.doctorContinuityIncident.findUnique({
        where: { id: incidentId },
        include: {
          facility: { select: { id: true, userId: true, facilityName: true } },
          contract: {
            select: { id: true, contractNumber: true, contractStatus: true },
          },
        },
      });
      if (!incident) {
        throw new NotFoundException(
          'Không tìm thấy hồ sơ sự cố gián đoạn bác sĩ',
        );
      }
      if (
        actor.role === 'HEALTHCARE_FACILITY' &&
        incident.facility.userId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền đề xuất bác sĩ thay thế cho hợp đồng của cơ sở y tế khác',
        );
      }
      if (incident.status === 'AWAITING_FAMILY_CHOICE') {
        throw new ConflictException(
          'Gia đình chưa chọn hướng xử lý sự cố (đợi CSYT hay hủy hợp đồng), chưa thể đề xuất bác sĩ thay thế',
        );
      }
      if (
        incident.status !== 'OPEN' &&
        incident.status !== 'ESCALATED_NO_REPLACEMENT'
      ) {
        throw new ConflictException(
          'Hồ sơ sự cố không ở trạng thái cho phép đề xuất bác sĩ thay thế mới',
        );
      }
      if (incident.contract.contractStatus !== 'ACTIVE') {
        throw new ConflictException(
          'Hợp đồng không còn hiệu lực nên không thể thay thế bác sĩ',
        );
      }
      if (dto.doctorId === incident.originalDoctorId) {
        throw new BadRequestException(
          'Bác sĩ thay thế phải khác với bác sĩ hiện đang gặp sự cố',
        );
      }

      const candidate = await this.verifyEligibleReplacementDoctor(
        tx,
        dto.doctorId,
        incident.facilityId,
        incident.contractId,
        now,
      );

      const updated = await tx.doctorContinuityIncident.update({
        where: { id: incident.id },
        data: {
          proposedDoctorId: candidate.id,
          proposedByUserId: actor.id,
          proposedAt: now,
          doctorAcceptedAt: null,
          doctorAcceptNote: null,
          familyTermsHash: null,
          status: 'PENDING_DOCTOR_ACCEPT',
          proposalHistory: appendHistory(incident.proposalHistory, {
            type: 'FACILITY_PROPOSED_DOCTOR',
            actorUserId: actor.id,
            actorRole: actor.role,
            proposedDoctorId: candidate.id,
            proposedDoctorName: candidate.doctorName,
            note: normalizedNote,
            at: now.toISOString(),
          }),
        },
        include: this.incidentInclude(),
      });

      await this.createNotifications(tx, [
        {
          userId: candidate.userId,
          title: 'Đề xuất tiếp nhận bàn giao hợp đồng gia đình',
          content: `Cơ sở y tế ${incident.facility.facilityName} đề xuất bạn tiếp nhận thay thế phụ trách hợp đồng ${incident.contract.contractNumber}. Vui lòng xem tóm tắt hồ sơ bệnh án của hộ gia đình và phản hồi Chấp nhận hoặc Từ chối.`,
          type: 'DOCTOR_REPLACEMENT_PROPOSED',
          referenceId: incident.id,
        },
      ]);

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'PROPOSE_REPLACEMENT_DOCTOR',
          resourceName: 'doctor_continuity_incidents',
          resourceId: incident.id,
          clientIp,
          details: {
            contractId: incident.contractId,
            proposedDoctorId: candidate.id,
            note: normalizedNote,
          } as unknown as Prisma.InputJsonValue,
        },
      });

      return this.serializeIncident(updated, now);
    });
  }

  async decideDoctorHandover(
    actor: AuthenticatedUser,
    incidentId: string,
    dto: DoctorHandoverDecisionDto,
    clientIp = 'unknown',
  ) {
    if (actor.role !== 'DOCTOR') {
      throw new ForbiddenException(
        'Chỉ bác sĩ được đề xuất thay thế mới có quyền phản hồi yêu cầu bàn giao',
      );
    }

    const now = new Date();
    const normalizedNote = dto.note?.trim() || null;
    return this.prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM doctor_continuity_incidents WHERE id=${incidentId}::uuid FOR UPDATE`;
      }
      const incident = await tx.doctorContinuityIncident.findUnique({
        where: { id: incidentId },
        include: {
          proposedDoctor: {
            select: {
              id: true,
              userId: true,
              doctorName: true,
              specialty: true,
              clinicalTier: true,
            },
          },
          facility: { select: { id: true, userId: true, facilityName: true } },
          contract: {
            select: {
              id: true,
              contractNumber: true,
              contractStatus: true,
              familyUnit: { select: { representativeUserId: true } },
            },
          },
        },
      });
      if (!incident) {
        throw new NotFoundException(
          'Không tìm thấy hồ sơ sự cố gián đoạn bác sĩ',
        );
      }
      if (incident.status !== 'PENDING_DOCTOR_ACCEPT') {
        throw new ConflictException(
          'Hồ sơ sự cố không đang ở bước chờ bác sĩ thay thế xác nhận',
        );
      }
      if (
        !incident.proposedDoctor ||
        incident.proposedDoctor.userId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không phải bác sĩ được đề xuất thay thế cho hồ sơ sự cố này',
        );
      }
      if (incident.contract.contractStatus !== 'ACTIVE') {
        throw new ConflictException(
          'Hợp đồng không còn hiệu lực nên không thể xử lý bàn giao bác sĩ',
        );
      }

      if (dto.decision === 'REJECT') {
        const updated = await tx.doctorContinuityIncident.update({
          where: { id: incident.id },
          data: {
            proposedDoctorId: null,
            proposedByUserId: null,
            proposedAt: null,
            doctorAcceptedAt: null,
            doctorAcceptNote: normalizedNote,
            familyTermsHash: null,
            status: 'OPEN',
            proposalHistory: appendHistory(incident.proposalHistory, {
              type: 'CANDIDATE_DOCTOR_REJECTED',
              actorUserId: actor.id,
              doctorId: incident.proposedDoctor.id,
              doctorName: incident.proposedDoctor.doctorName,
              note: normalizedNote,
              at: now.toISOString(),
            }),
          },
          include: this.incidentInclude(),
        });

        await this.createNotifications(tx, [
          {
            userId: incident.facility.userId,
            title: 'Bác sĩ được đề xuất đã từ chối nhận bàn giao',
            content: `Bác sĩ ${incident.proposedDoctor.doctorName} đã từ chối tiếp nhận hợp đồng ${incident.contract.contractNumber} (Lý do: ${normalizedNote ?? 'Không nêu'}). Vui lòng đề xuất bác sĩ thay thế khác.`,
            type: 'DOCTOR_REPLACEMENT_REJECTED_BY_DOCTOR',
            referenceId: incident.id,
          },
        ]);

        await tx.auditLog.create({
          data: {
            actorUserId: actor.id,
            action: 'REJECT_REPLACEMENT_HANDOVER',
            resourceName: 'doctor_continuity_incidents',
            resourceId: incident.id,
            clientIp,
            details: {
              proposedDoctorId: incident.proposedDoctor.id,
              note: normalizedNote,
            } as unknown as Prisma.InputJsonValue,
          },
        });

        return this.serializeIncident(updated, now);
      }

      await this.verifyEligibleReplacementDoctor(
        tx,
        incident.proposedDoctor.id,
        incident.facilityId,
        incident.contractId,
        now,
      );

      const familyTermsHash = createTermsHash({
        incidentId: incident.id,
        contractId: incident.contractId,
        originalDoctorId: incident.originalDoctorId,
        proposedDoctorId: incident.proposedDoctor.id,
        doctorAcceptedAt: now.toISOString(),
      });

      const updated = await tx.doctorContinuityIncident.update({
        where: { id: incident.id },
        data: {
          doctorAcceptedAt: now,
          doctorAcceptNote: normalizedNote,
          familyTermsHash,
          status: 'PENDING_FAMILY_CONSENT',
          proposalHistory: appendHistory(incident.proposalHistory, {
            type: 'CANDIDATE_DOCTOR_ACCEPTED',
            actorUserId: actor.id,
            doctorId: incident.proposedDoctor.id,
            doctorName: incident.proposedDoctor.doctorName,
            note: normalizedNote,
            termsHash: familyTermsHash,
            at: now.toISOString(),
          }),
        },
        include: this.incidentInclude(),
      });

      const adminUsers = await tx.user.findMany({
        where: { role: 'ADMIN', status: 'ACTIVE' },
        select: { id: true },
      });

      const proposedDoctorName = incident.proposedDoctor.doctorName;
      await this.createNotifications(tx, [
        {
          userId: incident.contract.familyUnit.representativeUserId,
          title: 'Mời xác nhận đồng thuận bác sĩ thay thế',
          content: `Cơ sở y tế ${incident.facility.facilityName} đề xuất bác sĩ ${proposedDoctorName} (${incident.proposedDoctor.specialty}) tiếp nhận phụ trách hợp đồng ${incident.contract.contractNumber}. Bác sĩ đã sẵn sàng tiếp nhận; vui lòng xem hồ sơ bác sĩ và bấm Đồng ý hoặc Từ chối.`,
          type: 'DOCTOR_REPLACEMENT_AWAITING_FAMILY',
          referenceId: incident.id,
        },
        {
          userId: incident.facility.userId,
          title: 'Bác sĩ thay thế đã chấp nhận bàn giao — Chờ Gia đình đồng ý',
          content: `Bác sĩ ${proposedDoctorName} đã chấp nhận tiếp nhận hợp đồng ${incident.contract.contractNumber}. Hệ thống đã gửi đề xuất sang Đại diện hộ gia đình xác nhận.`,
          type: 'DOCTOR_REPLACEMENT_AWAITING_FAMILY',
          referenceId: incident.id,
        },
        ...adminUsers.map((admin) => ({
          userId: admin.id,
          title: 'Bác sĩ thay thế đã chấp nhận bàn giao — Chờ Gia đình đồng ý',
          content: `Hợp đồng ${incident.contract.contractNumber}: Bác sĩ ${proposedDoctorName} đã đồng ý nhận bàn giao. Đang chờ Gia đình xác nhận.`,
          type: 'DOCTOR_REPLACEMENT_AWAITING_FAMILY',
          referenceId: incident.id,
        })),
      ]);

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'ACCEPT_REPLACEMENT_HANDOVER',
          resourceName: 'doctor_continuity_incidents',
          resourceId: incident.id,
          clientIp,
          details: {
            proposedDoctorId: incident.proposedDoctor.id,
            termsHash: familyTermsHash,
          } as unknown as Prisma.InputJsonValue,
        },
      });

      return this.serializeIncident(updated, now);
    });
  }

  async submitFamilyIncidentChoice(
    actor: AuthenticatedUser,
    incidentId: string,
    dto: FamilyIncidentChoiceDto,
    clientIp = 'unknown',
  ) {
    if (actor.role !== 'FAMILY_REP') {
      throw new ForbiddenException(
        'Chỉ Đại diện hộ gia đình (Bên A) mới có quyền chọn hướng xử lý sự cố',
      );
    }

    const now = new Date();
    const normalizedReason =
      typeof dto.reason === 'string' ? dto.reason.trim() || null : null;

    return this.prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM doctor_continuity_incidents WHERE id=${incidentId}::uuid FOR UPDATE`;
      }
      const incident = await tx.doctorContinuityIncident.findUnique({
        where: { id: incidentId },
        include: {
          contract: {
            include: {
              familyUnit: { select: { id: true, representativeUserId: true } },
            },
          },
          facility: { select: { id: true, userId: true, facilityName: true } },
          originalDoctor: {
            select: {
              id: true,
              userId: true,
              doctorName: true,
              specialty: true,
            },
          },
          proposedDoctor: {
            select: {
              id: true,
              userId: true,
              doctorName: true,
              specialty: true,
            },
          },
        },
      });
      if (!incident) {
        throw new NotFoundException(
          'Không tìm thấy hồ sơ sự cố gián đoạn bác sĩ',
        );
      }
      if (incident.contract.familyUnit.representativeUserId !== actor.id) {
        throw new ForbiddenException(
          'Bạn không phải đại diện hộ gia đình của hợp đồng này',
        );
      }

      if (dto.choice === 'WAIT_FACILITY') {
        if (incident.status !== 'AWAITING_FAMILY_CHOICE') {
          throw new ConflictException(
            'Hồ sơ sự cố không đang ở bước chờ gia đình chọn hướng xử lý',
          );
        }
        const slaDeadlineAt = new Date(
          now.getTime() + FACILITY_DEFAULT_SLA_HOURS * 3_600_000,
        );
        const updated = await tx.doctorContinuityIncident.update({
          where: { id: incident.id },
          data: {
            status: 'OPEN',
            familyChoice: 'WAIT_FACILITY',
            familyChosenAt: now,
            slaDeadlineAt,
            proposalHistory: appendHistory(incident.proposalHistory, {
              type: 'FAMILY_CHOSE_WAIT_FACILITY',
              actorUserId: actor.id,
              slaDeadlineAt: slaDeadlineAt.toISOString(),
              at: now.toISOString(),
            }),
          },
          include: this.incidentInclude(),
        });

        await this.notifyFacilityAndAdminsFamilyWaiting(tx, incident, now);

        await tx.auditLog.create({
          data: {
            actorUserId: actor.id,
            action: 'FAMILY_CHOSE_WAIT_FACILITY',
            resourceName: 'doctor_continuity_incidents',
            resourceId: incident.id,
            clientIp,
            details: {
              contractId: incident.contractId,
              slaDeadlineAt: slaDeadlineAt.toISOString(),
            } as unknown as Prisma.InputJsonValue,
          },
        });

        return this.serializeIncident(updated, now);
      }

      // choice === 'TERMINATE': cho phép hủy ở mọi trạng thái trước khi hoàn tất thay thế
      const cancellableStatuses = [
        'AWAITING_FAMILY_CHOICE',
        'OPEN',
        'PENDING_DOCTOR_ACCEPT',
        'PENDING_FAMILY_CONSENT',
      ];
      if (!cancellableStatuses.includes(incident.status)) {
        throw new ConflictException(
          'Hồ sơ sự cố đã đóng hoặc đã hoàn tất thay thế nên không thể hủy hợp đồng tại bước này',
        );
      }
      if (!normalizedReason) {
        throw new BadRequestException('Vui lòng nêu lý do hủy hợp đồng');
      }

      const withdrawnDoctorId = incident.proposedDoctorId ?? null;
      const withdrawnDoctorName = incident.proposedDoctor?.doctorName ?? null;
      const terminated = await this.terminateContractForIncident(tx, {
        actor,
        incident,
        reason: normalizedReason,
        historyType: 'FAMILY_REJECTED_AND_TERMINATED',
        historyExtra: {
          previousStatus: incident.status,
          autoWithdrawnDoctorId: withdrawnDoctorId,
          autoWithdrawnDoctorName: withdrawnDoctorName,
        },
        incidentData: {
          proposedDoctorId: null,
          proposedByUserId: null,
          proposedAt: null,
          doctorAcceptedAt: null,
          doctorAcceptNote: null,
          familyTermsHash: null,
          familyChoice: 'TERMINATE',
          familyChosenAt: incident.familyChosenAt ?? now,
          familyDecidedAt: now,
          familyDecisionNote: normalizedReason,
        },
        now,
      });

      await this.notifyFamilyTerminatedContract(
        tx,
        incident,
        normalizedReason,
        Boolean(withdrawnDoctorId),
      );

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'FAMILY_TERMINATED_FROM_INCIDENT',
          resourceName: 'doctor_continuity_incidents',
          resourceId: incident.id,
          clientIp,
          details: {
            contractId: incident.contractId,
            previousStatus: incident.status,
            autoWithdrawnDoctorId: withdrawnDoctorId,
            reason: normalizedReason,
          } as unknown as Prisma.InputJsonValue,
        },
      });

      return this.serializeIncident(terminated, now);
    });
  }

  async decideFamilyReplacement(
    actor: AuthenticatedUser,
    incidentId: string,
    dto: FamilyReplacementDecisionDto,
    clientIp = 'unknown',
  ) {
    if (actor.role !== 'FAMILY_REP') {
      throw new ForbiddenException(
        'Chỉ Đại diện hộ gia đình (Bên A) mới có quyền đồng thuận hoặc từ chối bác sĩ thay thế',
      );
    }

    const now = new Date();
    const today = todayInVietnam(now);
    const todayIso = formatDateIso(today);
    const normalizedFamilyReason =
      typeof dto.reason === 'string' ? dto.reason.trim() || null : null;

    let cancelledFiles: string[] = [];
    const result = await this.prisma.$transaction(async (tx) => {
      // Khóa dòng sự cố ngay đầu transaction để chống double-APPROVE / race với escalate
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM doctor_continuity_incidents WHERE id=${incidentId}::uuid FOR UPDATE`;
      }
      const incident = await tx.doctorContinuityIncident.findUnique({
        where: { id: incidentId },
        include: {
          contract: {
            include: {
              familyUnit: { select: { id: true, representativeUserId: true } },
            },
          },
          facility: { select: { id: true, userId: true, facilityName: true } },
          originalDoctor: {
            select: {
              id: true,
              userId: true,
              doctorName: true,
              specialty: true,
            },
          },
          proposedDoctor: {
            select: {
              id: true,
              userId: true,
              doctorName: true,
              specialty: true,
            },
          },
        },
      });
      if (!incident) {
        throw new NotFoundException(
          'Không tìm thấy hồ sơ sự cố gián đoạn bác sĩ',
        );
      }
      if (incident.contract.familyUnit.representativeUserId !== actor.id) {
        throw new ForbiddenException(
          'Bạn không phải đại diện hộ gia đình của hợp đồng này',
        );
      }
      if (incident.status !== 'PENDING_FAMILY_CONSENT') {
        throw new ConflictException(
          'Hồ sơ sự cố không đang ở bước chờ Gia đình đồng thuận bác sĩ thay thế',
        );
      }

      if (dto.decision === 'REJECT' && dto.rejectAction === 'TERMINATE') {
        if (!normalizedFamilyReason) {
          throw new BadRequestException('Vui lòng nêu lý do chấm dứt hợp đồng');
        }
        const terminated = await this.terminateContractForIncident(tx, {
          actor,
          incident,
          reason: normalizedFamilyReason,
          historyType: 'FAMILY_REJECTED_AND_TERMINATED',
          historyExtra: {
            rejectedDoctorId: incident.proposedDoctorId,
            rejectedDoctorName: incident.proposedDoctor?.doctorName ?? null,
          },
          incidentData: {
            familyTermsHash: null,
            familyDecidedAt: now,
            familyDecisionNote: normalizedFamilyReason,
          },
          now,
        });

        await this.notifyFamilyTerminatedContract(
          tx,
          incident,
          normalizedFamilyReason,
          Boolean(incident.proposedDoctor),
        );

        await tx.auditLog.create({
          data: {
            actorUserId: actor.id,
            action: 'FAMILY_REJECT_REPLACEMENT_AND_TERMINATE',
            resourceName: 'doctor_continuity_incidents',
            resourceId: incident.id,
            clientIp,
            details: {
              contractId: incident.contractId,
              rejectedDoctorId: incident.proposedDoctorId,
              reason: normalizedFamilyReason,
            } as unknown as Prisma.InputJsonValue,
          },
        });

        return this.serializeIncident(terminated, now);
      }

      if (dto.decision === 'REJECT') {
        const nextRejectCount = (incident.familyRejectCount ?? 0) + 1;
        const updated = await tx.doctorContinuityIncident.update({
          where: { id: incident.id },
          data: {
            proposedDoctorId: null,
            proposedByUserId: null,
            proposedAt: null,
            doctorAcceptedAt: null,
            doctorAcceptNote: null,
            familyTermsHash: null,
            familyDecidedAt: now,
            familyDecisionNote: normalizedFamilyReason,
            familyRejectCount: nextRejectCount,
            status: 'OPEN',
            proposalHistory: appendHistory(incident.proposalHistory, {
              type: 'FAMILY_REJECTED_REPLACEMENT',
              actorUserId: actor.id,
              rejectedDoctorId: incident.proposedDoctorId,
              rejectedDoctorName: incident.proposedDoctor?.doctorName ?? null,
              reason: normalizedFamilyReason,
              rejectCount: nextRejectCount,
              nextStatus: 'OPEN',
              at: now.toISOString(),
            }),
          },
          include: this.incidentInclude(),
        });

        const adminUsers = await tx.user.findMany({
          where: { role: 'ADMIN', status: 'ACTIVE' },
          select: { id: true },
        });
        const reasonClause = normalizedFamilyReason
          ? ` (Lý do: ${normalizedFamilyReason})`
          : '';
        await this.createNotifications(tx, [
          {
            userId: incident.facility.userId,
            title: 'Gia đình từ chối bác sĩ thay thế được đề xuất',
            content: `Gia đình đã từ chối bác sĩ ${incident.proposedDoctor?.doctorName ?? ''} cho hợp đồng ${incident.contract.contractNumber}${reasonClause} và đề nghị chọn bác sĩ khác.`,
            type: 'DOCTOR_REPLACEMENT_REJECTED_BY_FAMILY',
            referenceId: incident.id,
          },
          ...adminUsers.map((admin) => ({
            userId: admin.id,
            title:
              nextRejectCount >= 3
                ? `Cảnh báo: Gia đình từ chối bác sĩ thay thế lần ${nextRejectCount}`
                : 'Gia đình yêu cầu đề xuất bác sĩ thay thế khác',
            content:
              nextRejectCount >= 3
                ? `Hợp đồng ${incident.contract.contractNumber}: Gia đình đã từ chối bác sĩ thay thế lần thứ ${nextRejectCount}${reasonClause}. Quản trị viên cần phối hợp hỗ trợ trực tiếp.`
                : `Hợp đồng ${incident.contract.contractNumber}: Gia đình từ chối bác sĩ đề xuất${reasonClause}. Đang chờ CSYT đề xuất bác sĩ thay thế.`,
            type: 'DOCTOR_REPLACEMENT_REJECTED_BY_FAMILY',
            referenceId: incident.id,
          })),
        ]);

        await tx.auditLog.create({
          data: {
            actorUserId: actor.id,
            action: 'FAMILY_REJECT_REPLACEMENT_DOCTOR',
            resourceName: 'doctor_continuity_incidents',
            resourceId: incident.id,
            clientIp,
            details: {
              rejectedDoctorId: incident.proposedDoctorId,
              reason: normalizedFamilyReason,
              nextStatus: 'OPEN',
            } as unknown as Prisma.InputJsonValue,
          },
        });

        return this.serializeIncident(updated, now);
      }

      // APPROVE branch
      if (!incident.proposedDoctor || !incident.proposedDoctorId) {
        throw new ConflictException(
          'Không có bác sĩ thay thế đang chờ đồng thuận',
        );
      }
      if (
        !dto.termsHash ||
        !incident.familyTermsHash ||
        dto.termsHash.toLowerCase() !== incident.familyTermsHash.toLowerCase()
      ) {
        throw new ConflictException(
          'Thông tin đề xuất bác sĩ thay thế đã thay đổi, vui lòng tải lại và xác nhận lại',
        );
      }
      if (incident.contract.contractStatus !== 'ACTIVE') {
        throw new ConflictException(
          'Hợp đồng không còn hiệu lực nên không thể hoàn tất thay thế bác sĩ',
        );
      }

      // Khóa hợp đồng và cả 2 bác sĩ theo thứ tự cố định để đảm bảo ACID và tránh deadlock
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM medical_contracts WHERE id=${incident.contractId}::uuid FOR UPDATE`;
        const doctorIdsToLock = [
          incident.originalDoctorId,
          incident.proposedDoctorId,
        ].sort();
        for (const lockDoctorId of doctorIdsToLock) {
          await tx.$queryRaw`SELECT id FROM doctors WHERE id=${lockDoctorId}::uuid FOR UPDATE`;
        }
      }

      const replacementDoctor = await this.verifyEligibleReplacementDoctor(
        tx,
        incident.proposedDoctorId,
        incident.facilityId,
        incident.contractId,
        now,
      );

      await tx.medicalContract.update({
        where: { id: incident.contractId },
        data: { doctorId: replacementDoctor.id },
      });

      // Tách hội thoại chăm sóc khi thay thế bác sĩ do sự cố:
      // khóa hội thoại cũ (chỉ đọc cho gia đình và bác sĩ cũ), mở hội thoại mới cho bác sĩ thay thế.
      if (tx.careConversation?.updateMany) {
        await tx.careConversation.updateMany({
          where: {
            contractId: incident.contractId,
            doctorId: incident.originalDoctorId,
            isReadOnly: false,
          },
          data: {
            isReadOnly: true,
            closedAt: now,
          },
        });
      }
      if (tx.careConversation?.upsert) {
        await tx.careConversation.upsert({
          where: {
            contractId_doctorId: {
              contractId: incident.contractId,
              doctorId: replacementDoctor.id,
            },
          },
          create: {
            contractId: incident.contractId,
            familyId: incident.contract.familyUnit.id,
            doctorId: replacementDoctor.id,
            isReadOnly: false,
          },
          update: {
            isReadOnly: false,
            closedAt: null,
          },
        });
      }

      const [oldDoctorActiveCount, newDoctorActiveCount] = await Promise.all([
        tx.medicalContract.count({
          where: {
            doctorId: incident.originalDoctorId,
            contractStatus: 'ACTIVE',
          },
        }),
        tx.medicalContract.count({
          where: {
            doctorId: replacementDoctor.id,
            contractStatus: 'ACTIVE',
          },
        }),
      ]);

      await Promise.all([
        tx.doctor.update({
          where: { id: incident.originalDoctorId },
          data: { activePanelCount: oldDoctorActiveCount },
        }),
        tx.doctor.update({
          where: { id: replacementDoctor.id },
          data: { activePanelCount: newDoctorActiveCount },
        }),
      ]);

      const addendumTermsSnapshot = {
        type: 'DOCTOR_REPLACEMENT',
        incidentId: incident.id,
        incidentCode: incident.incidentCode,
        reasonCategory: incident.reasonCategory,
        reasonDetail: incident.reasonDetail,
        originalDoctor: {
          id: incident.originalDoctor.id,
          doctorName: incident.originalDoctor.doctorName,
          specialty: incident.originalDoctor.specialty,
        },
        replacementDoctor: {
          id: replacementDoctor.id,
          doctorName: replacementDoctor.doctorName,
          specialty: replacementDoctor.specialty,
        },
        consents: {
          facilityProposedByUserId: incident.proposedByUserId,
          facilityProposedAt: incident.proposedAt?.toISOString() ?? null,
          replacementDoctorAcceptedAt:
            incident.doctorAcceptedAt?.toISOString() ?? null,
          familyApprovedByUserId: actor.id,
          familyApprovedAt: now.toISOString(),
          clientIp,
        },
      };

      const addendum = await tx.contractAddendum.create({
        data: {
          contractId: incident.contractId,
          addendumNumber: generateReplacementAddendumNumber(now),
          addendumType: 'DOCTOR_REPLACEMENT',
          additionalAmount: 0,
          extraHomeVisits: 0,
          extraTelehealth: 0,
          status: 'ACTIVE',
          activatedAt: now,
          termsHash: incident.familyTermsHash!,
          termsSnapshot:
            addendumTermsSnapshot as unknown as Prisma.InputJsonValue,
        },
      });

      // Đồng bộ các lịch hẹn tương lai (REQUESTED / CONFIRMED) và Slot Ledger
      const scheduleSyncSummary = await this.transferContractEncountersAndSlots(
        tx,
        {
          contractId: incident.contractId,
          fromDoctorId: incident.originalDoctorId,
          toDoctorId: replacementDoctor.id,
          today,
          todayIso,
          now,
        },
      );

      // Đồng bộ sang hợp đồng gia hạn PENDING_ACTIVATION (nếu có) gắn với hợp đồng hiện tại
      const pendingChildRenewals =
        (await tx.medicalContract?.findMany?.({
          where: {
            upgradedFromId: incident.contractId,
            contractStatus: 'PENDING_ACTIVATION',
          },
          select: { id: true, doctorId: true },
        })) ?? [];
      for (const childRenewal of pendingChildRenewals) {
        await tx.medicalContract.update({
          where: { id: childRenewal.id },
          data: { doctorId: replacementDoctor.id },
        });
        await this.transferContractEncountersAndSlots(tx, {
          contractId: childRenewal.id,
          fromDoctorId: childRenewal.doctorId ?? incident.originalDoctorId,
          toDoctorId: replacementDoctor.id,
          today,
          todayIso,
          now,
        });
      }

      const updated = await tx.doctorContinuityIncident.update({
        where: { id: incident.id },
        data: {
          replacementDoctorId: replacementDoctor.id,
          familyDecidedAt: now,
          familyDecisionNote: normalizedFamilyReason,
          addendumId: addendum.id,
          status: 'RESOLVED_REPLACED',
          resolvedAt: now,
          scheduleSyncSummary:
            scheduleSyncSummary as unknown as Prisma.InputJsonValue,
          proposalHistory: appendHistory(incident.proposalHistory, {
            type: 'FAMILY_APPROVED_REPLACEMENT',
            actorUserId: actor.id,
            replacementDoctorId: replacementDoctor.id,
            replacementDoctorName: replacementDoctor.doctorName,
            addendumId: addendum.id,
            addendumNumber: addendum.addendumNumber,
            scheduleSyncSummary,
            at: now.toISOString(),
          }),
        },
        include: this.incidentInclude(),
      });

      // Bác sĩ bị thay thế: bản chỉnh sửa hồ sơ đang chờ của họ không còn được xử lý.
      cancelledFiles = await cancelPendingProfileRevisions(
        tx,
        { doctorId: incident.originalDoctorId },
        'Hệ thống tự hủy do bác sĩ đã được thay thế theo sự cố bất khả kháng.',
      );

      const conflictText =
        scheduleSyncSummary.conflictCount > 0
          ? ` Lưu ý: có ${scheduleSyncSummary.conflictCount} lịch hẹn sắp tới bị trùng lịch bác sĩ mới và đã được đánh dấu cần dời lịch.`
          : '';

      const adminUsers = await tx.user.findMany({
        where: { role: 'ADMIN', status: 'ACTIVE' },
        select: { id: true },
      });

      await this.createNotifications(tx, [
        {
          userId: actor.id,
          title: 'Đã hoàn tất thay thế bác sĩ phụ trách hợp đồng',
          content: `Bác sĩ ${replacementDoctor.doctorName} đã chính thức tiếp nhận phụ trách hợp đồng ${incident.contract.contractNumber} theo Phụ lục ${addendum.addendumNumber}. Toàn bộ hồ sơ bệnh án trước đó được bảo toàn.${conflictText}`,
          type: 'DOCTOR_REPLACEMENT_COMPLETED',
          referenceId: incident.id,
        },
        {
          userId: replacementDoctor.userId,
          title: 'Chính thức tiếp nhận phụ trách hợp đồng gia đình',
          content: `Gia đình đã đồng thuận bàn giao hợp đồng ${incident.contract.contractNumber} cho bạn theo Phụ lục ${addendum.addendumNumber}.${conflictText}`,
          type: 'DOCTOR_REPLACEMENT_COMPLETED',
          referenceId: incident.id,
        },
        {
          userId: incident.originalDoctor.userId,
          title: 'Đã hoàn tất bàn giao hợp đồng cho bác sĩ thay thế',
          content: `Hợp đồng ${incident.contract.contractNumber} đã được bàn giao cho bác sĩ ${replacementDoctor.doctorName} theo Phụ lục ${addendum.addendumNumber}.`,
          type: 'DOCTOR_REPLACEMENT_COMPLETED',
          referenceId: incident.id,
        },
        {
          userId: incident.facility.userId,
          title: 'Hoàn tất thay thế bác sĩ cho hợp đồng đang hiệu lực',
          content: `Hợp đồng ${incident.contract.contractNumber} đã chuyển từ bác sĩ ${incident.originalDoctor.doctorName} sang bác sĩ ${replacementDoctor.doctorName} (Phụ lục ${addendum.addendumNumber}).${conflictText}`,
          type: 'DOCTOR_REPLACEMENT_COMPLETED',
          referenceId: incident.id,
        },
        ...adminUsers.map((admin) => ({
          userId: admin.id,
          title: 'Hoàn tất thay thế bác sĩ do sự cố bất khả kháng',
          content: `Hợp đồng ${incident.contract.contractNumber} đã bàn giao thành công sang bác sĩ ${replacementDoctor.doctorName} (${addendum.addendumNumber}).`,
          type: 'DOCTOR_REPLACEMENT_COMPLETED',
          referenceId: incident.id,
        })),
      ]);

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'APPROVE_REPLACEMENT_DOCTOR',
          resourceName: 'doctor_continuity_incidents',
          resourceId: incident.id,
          clientIp,
          details: {
            contractId: incident.contractId,
            originalDoctorId: incident.originalDoctorId,
            replacementDoctorId: replacementDoctor.id,
            addendumId: addendum.id,
            scheduleSyncSummary,
          } as unknown as Prisma.InputJsonValue,
        },
      });

      return this.serializeIncident(updated, now);
    });

    await deleteStoredFilesQuietly(this.storage, cancelledFiles);

    if (
      this.careChatService &&
      dto.decision === 'APPROVE' &&
      result &&
      typeof result === 'object' &&
      'contractId' in result &&
      typeof (result as { contractId?: unknown }).contractId === 'string'
    ) {
      const replacementDoctorObj = (
        result as {
          replacementDoctor?: { id?: string | null; doctorName?: string | null } | null;
        }
      ).replacementDoctor;
      const replacementName =
        replacementDoctorObj?.doctorName?.trim() || 'bác sĩ mới';
      try {
        await this.careChatService.appendSystemMessage(
          (result as { contractId: string }).contractId,
          `Bác sĩ phụ trách đã được chuyển sang ${replacementName}. Cuộc trò chuyện trước đây với bác sĩ cũ được lưu riêng ở chế độ chỉ đọc.`,
          replacementDoctorObj?.id ?? undefined,
        );
      } catch {
        // Giữ nguyên kết quả bàn giao bác sĩ ngay cả khi ghi system message chat thất bại.
      }
    }

    return result;
  }

  async escalateNoReplacement(
    actor: AuthenticatedUser,
    incidentId: string,
    dto: EscalateIncidentDto,
    clientIp = 'unknown',
  ) {
    if (!['HEALTHCARE_FACILITY', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ Cơ sở y tế chủ quản hoặc Quản trị viên mới có quyền xác nhận không có bác sĩ thay thế',
      );
    }

    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      if (typeof tx.$queryRaw === 'function') {
        await tx.$queryRaw`SELECT id FROM doctor_continuity_incidents WHERE id=${incidentId}::uuid FOR UPDATE`;
      }
      const incident = await tx.doctorContinuityIncident.findUnique({
        where: { id: incidentId },
        include: {
          facility: { select: { id: true, userId: true, facilityName: true } },
          contract: {
            select: {
              id: true,
              contractNumber: true,
              familyUnit: { select: { representativeUserId: true } },
            },
          },
        },
      });
      if (!incident) {
        throw new NotFoundException(
          'Không tìm thấy hồ sơ sự cố gián đoạn bác sĩ',
        );
      }
      if (
        actor.role === 'HEALTHCARE_FACILITY' &&
        incident.facility.userId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền thao tác trên hồ sơ sự cố của cơ sở y tế khác',
        );
      }
      if (
        !['OPEN', 'PENDING_DOCTOR_ACCEPT', 'PENDING_FAMILY_CONSENT'].includes(
          incident.status,
        )
      ) {
        throw new ConflictException(
          'Hồ sơ sự cố không ở trạng thái có thể chuyển chờ xử lý không có bác sĩ thay thế',
        );
      }

      const updated = await tx.doctorContinuityIncident.update({
        where: { id: incident.id },
        data: {
          proposedDoctorId: null,
          proposedByUserId: null,
          proposedAt: null,
          doctorAcceptedAt: null,
          doctorAcceptNote: null,
          familyTermsHash: null,
          status: 'ESCALATED_NO_REPLACEMENT',
          proposalHistory: appendHistory(incident.proposalHistory, {
            type: 'ESCALATED_NO_REPLACEMENT',
            actorUserId: actor.id,
            actorRole: actor.role,
            reason: dto.reason,
            at: now.toISOString(),
          }),
        },
        include: this.incidentInclude(),
      });

      const adminUsers = await tx.user.findMany({
        where: { role: 'ADMIN', status: 'ACTIVE' },
        select: { id: true },
      });

      await this.createNotifications(tx, [
        {
          userId: incident.contract.familyUnit.representativeUserId,
          title: 'Thông báo chưa thể bố trí bác sĩ thay thế ngay',
          content: `Cơ sở y tế ${incident.facility.facilityName} hiện chưa bố trí được bác sĩ thay thế phù hợp cho hợp đồng ${incident.contract.contractNumber} (${dto.reason}). Admin FamiDoc đã tiếp nhận hồ sơ: nếu không bố trí được bác sĩ thay thế, Quản trị viên sẽ chấm dứt hợp đồng và thông báo tới gia đình.`,
          type: 'DOCTOR_INCIDENT_ESCALATED',
          referenceId: incident.id,
        },
        ...adminUsers.map((admin) => ({
          userId: admin.id,
          title: 'Khẩn: Không có bác sĩ thay thế cho hợp đồng đang hiệu lực',
          content: `Hợp đồng ${incident.contract.contractNumber} (${incident.facility.facilityName}) đã chuyển trạng thái ESCALATED_NO_REPLACEMENT: ${dto.reason}`,
          type: 'DOCTOR_INCIDENT_ESCALATED',
          referenceId: incident.id,
        })),
      ]);

      await tx.auditLog.create({
        data: {
          actorUserId: actor.id,
          action: 'ESCALATE_NO_REPLACEMENT_DOCTOR',
          resourceName: 'doctor_continuity_incidents',
          resourceId: incident.id,
          clientIp,
          details: {
            contractId: incident.contractId,
            reason: dto.reason,
          } as unknown as Prisma.InputJsonValue,
        },
      });

      return this.serializeIncident(updated, now);
    });
  }

  /**
   * Đóng hồ sơ sự cố về CANCELLED rồi chấm dứt hợp đồng trong cùng transaction.
   * Caller phải khóa dòng hồ sơ sự cố trước khi gọi.
   */
  private async terminateContractForIncident(
    tx: Prisma.TransactionClient,
    params: {
      actor: AuthenticatedUser;
      incident: {
        id: string;
        contractId: string;
        proposalHistory: unknown;
      };
      reason: string;
      historyType:
        'FAMILY_REJECTED_AND_TERMINATED' | 'ADMIN_TERMINATED_NO_REPLACEMENT';
      historyExtra?: Record<string, unknown>;
      incidentData?: Prisma.DoctorContinuityIncidentUncheckedUpdateInput;
      now: Date;
    },
  ) {
    const { actor, incident, reason, now } = params;
    const session = new PrismaContractsSession(tx);
    const contract = await session.findContractForUpdate(incident.contractId);
    if (!contract || contract.contractStatus !== 'ACTIVE') {
      throw new BaseApiException({
        errorCode: ContractErrorCode.CONTRACT_NOT_ACTIVE,
        message: 'Hợp đồng không còn hiệu lực nên không thể chấm dứt',
        status: HttpStatus.CONFLICT,
      });
    }

    const updated = await tx.doctorContinuityIncident.update({
      where: { id: incident.id },
      data: {
        ...params.incidentData,
        status: 'CANCELLED',
        resolvedAt: now,
        proposalHistory: appendHistory(incident.proposalHistory, {
          type: params.historyType,
          actorUserId: actor.id,
          actorRole: actor.role,
          ...params.historyExtra,
          reason,
          at: now.toISOString(),
        }),
      },
      include: this.incidentInclude(),
    });

    await terminateContractInSession(
      session,
      { slotLedger: this.slotLedger },
      {
        actor,
        contractId: incident.contractId,
        contract,
        reason,
        childStatus: 'CANCELLED',
      },
    );
    await session.recordChange(
      actor.id,
      contract,
      params.historyType,
      incident.contractId,
      { skipNotification: true },
    );

    return {
      ...updated,
      contract: { ...updated.contract, contractStatus: 'TERMINATED' },
    };
  }

  async terminateContractFromIncident(
    actor: AuthenticatedUser,
    incidentId: string,
    dto: TerminateIncidentContractDto,
    clientIp = 'unknown',
  ) {
    if (actor.role !== 'ADMIN') {
      throw this.incidentForbidden(
        'Chỉ Quản trị viên mới có quyền chấm dứt hợp đồng từ hồ sơ sự cố',
      );
    }

    const now = new Date();
    const reason = dto.reason.trim();
    return this.prisma.$transaction(async (tx) => {
      const incident = await this.lockIncident(tx, incidentId);
      if (incident.status !== 'ESCALATED_NO_REPLACEMENT') {
        throw this.incidentInvalidStatus(
          'Chỉ chấm dứt hợp đồng được khi hồ sơ đang ở trạng thái chờ xử lý do không có bác sĩ thay thế',
        );
      }

      const terminated = await this.terminateContractForIncident(tx, {
        actor,
        incident,
        reason,
        historyType: 'ADMIN_TERMINATED_NO_REPLACEMENT',
        now,
      });

      const content = `Quản trị viên đã chấm dứt hợp đồng ${incident.contract.contractNumber} do không bố trí được bác sĩ thay thế. Lý do: ${reason}. Các lịch hẹn sắp tới của hợp đồng đã được hủy.`;
      await this.createNotifications(
        tx,
        [
          incident.contract.familyUnit.representativeUserId,
          incident.facility.userId,
          incident.originalDoctor.userId,
        ].map((userId) => ({
          userId,
          title: 'Hợp đồng đã được chấm dứt từ hồ sơ sự cố bác sĩ',
          content,
          type: 'DOCTOR_INCIDENT_CONTRACT_TERMINATED',
          referenceId: incident.id,
        })),
      );

      await this.auditIncident(
        tx,
        actor,
        'ADMIN_TERMINATE_CONTRACT_NO_REPLACEMENT',
        incident.id,
        clientIp,
        { contractId: incident.contractId, reason },
      );

      return this.serializeIncident(terminated, now);
    });
  }

  async withdrawProposal(
    actor: AuthenticatedUser,
    incidentId: string,
    dto: WithdrawReplacementProposalDto,
    clientIp = 'unknown',
  ) {
    if (actor.role !== 'HEALTHCARE_FACILITY') {
      throw this.incidentForbidden(
        'Chỉ Cơ sở y tế chủ quản mới có quyền rút đề xuất bác sĩ thay thế',
      );
    }

    const now = new Date();
    const note = dto.note?.trim() || null;
    return this.prisma.$transaction(async (tx) => {
      const incident = await this.lockIncident(tx, incidentId);
      if (incident.facility.userId !== actor.id) {
        throw this.incidentForbidden(
          'Bạn không có quyền thao tác trên hồ sơ sự cố của cơ sở y tế khác',
        );
      }
      if (incident.status !== 'PENDING_DOCTOR_ACCEPT') {
        throw this.incidentInvalidStatus(
          'Chỉ rút được đề xuất khi bác sĩ được đề xuất chưa phản hồi',
        );
      }

      const updated = await tx.doctorContinuityIncident.update({
        where: { id: incident.id },
        data: {
          proposedDoctorId: null,
          proposedByUserId: null,
          proposedAt: null,
          status: 'OPEN',
          proposalHistory: appendHistory(incident.proposalHistory, {
            type: 'FACILITY_WITHDREW_PROPOSAL',
            actorUserId: actor.id,
            actorRole: actor.role,
            withdrawnDoctorId: incident.proposedDoctorId,
            note,
            at: now.toISOString(),
          }),
        },
        include: this.incidentInclude(),
      });

      if (incident.proposedDoctor) {
        await this.createNotifications(tx, [
          {
            userId: incident.proposedDoctor.userId,
            title: 'Cơ sở y tế đã rút đề xuất bàn giao',
            content: `Cơ sở y tế ${incident.facility.facilityName} đã rút đề xuất bạn tiếp nhận hợp đồng ${incident.contract.contractNumber}. Bạn không cần phản hồi.`,
            type: 'DOCTOR_REPLACEMENT_WITHDRAWN',
            referenceId: incident.id,
          },
        ]);
      }

      await this.auditIncident(
        tx,
        actor,
        'WITHDRAW_REPLACEMENT_PROPOSAL',
        incident.id,
        clientIp,
        {
          contractId: incident.contractId,
          withdrawnDoctorId: incident.proposedDoctorId,
          note,
        },
      );

      return this.serializeIncident(updated, now);
    });
  }

  async closeDoctorResumed(
    actor: AuthenticatedUser,
    incidentId: string,
    dto: CloseIncidentDoctorResumedDto,
    clientIp = 'unknown',
  ) {
    if (!['HEALTHCARE_FACILITY', 'ADMIN'].includes(actor.role)) {
      throw this.incidentForbidden(
        'Chỉ Cơ sở y tế chủ quản hoặc Quản trị viên mới có quyền đóng hồ sơ sự cố',
      );
    }

    const now = new Date();
    const note = dto.note.trim();
    return this.prisma.$transaction(async (tx) => {
      const incident = await this.lockIncident(tx, incidentId);
      if (
        actor.role === 'HEALTHCARE_FACILITY' &&
        incident.facility.userId !== actor.id
      ) {
        throw this.incidentForbidden(
          'Bạn không có quyền thao tác trên hồ sơ sự cố của cơ sở y tế khác',
        );
      }
      if (
        ![
          'AWAITING_FAMILY_CHOICE',
          'OPEN',
          'PENDING_DOCTOR_ACCEPT',
          'ESCALATED_NO_REPLACEMENT',
        ].includes(incident.status)
      ) {
        throw this.incidentInvalidStatus(
          incident.status === 'PENDING_FAMILY_CONSENT'
            ? 'Hồ sơ đang chờ Gia đình đồng thuận. Vui lòng chờ gia đình quyết định trước khi đóng hồ sơ'
            : 'Hồ sơ sự cố đã đóng nên không thể thao tác thêm',
        );
      }

      // Không tự bật lại acceptingNewContracts: mở lại qua thao tác khôi phục riêng.
      const updated = await tx.doctorContinuityIncident.update({
        where: { id: incident.id },
        data: {
          proposedDoctorId: null,
          proposedByUserId: null,
          proposedAt: null,
          status: 'CANCELLED',
          resolvedAt: now,
          proposalHistory: appendHistory(incident.proposalHistory, {
            type: 'CLOSED_DOCTOR_RESUMED',
            actorUserId: actor.id,
            actorRole: actor.role,
            note,
            at: now.toISOString(),
          }),
        },
        include: this.incidentInclude(),
      });

      // Chỉ gỡ cờ do sự cố này gắn, giữ nguyên cờ từ nguyên nhân khác.
      await tx.encounter.updateMany({
        where: {
          contractId: incident.contractId,
          rescheduleNotice: INCIDENT_INTERIM_RESCHEDULE_NOTICE,
        },
        data: { needsReschedule: false, rescheduleNotice: null },
      });

      await this.createNotifications(
        tx,
        [
          incident.contract.familyUnit.representativeUserId,
          incident.originalDoctor.userId,
          ...(incident.proposedDoctor ? [incident.proposedDoctor.userId] : []),
        ].map((userId) => ({
          userId,
          title: 'Hồ sơ sự cố đã đóng — bác sĩ tiếp tục phụ trách',
          content: `Bác sĩ ${incident.originalDoctor.doctorName} đã trở lại và tiếp tục phụ trách hợp đồng ${incident.contract.contractNumber}. Ghi chú: ${note}`,
          type: 'DOCTOR_INCIDENT_CLOSED',
          referenceId: incident.id,
        })),
      );

      await this.auditIncident(
        tx,
        actor,
        'CLOSE_INCIDENT_DOCTOR_RESUMED',
        incident.id,
        clientIp,
        { contractId: incident.contractId, note },
      );

      return this.serializeIncident(updated, now);
    });
  }

  /** Khóa dòng hồ sơ sự cố rồi đọc kèm các bên liên quan. */
  private async lockIncident(tx: Prisma.TransactionClient, incidentId: string) {
    if (typeof tx.$queryRaw === 'function') {
      await tx.$queryRaw`SELECT id FROM doctor_continuity_incidents WHERE id=${incidentId}::uuid FOR UPDATE`;
    }
    const incident = await tx.doctorContinuityIncident.findUnique({
      where: { id: incidentId },
      include: {
        contract: {
          select: {
            id: true,
            contractNumber: true,
            familyUnit: { select: { representativeUserId: true } },
          },
        },
        facility: { select: { id: true, userId: true, facilityName: true } },
        originalDoctor: {
          select: { id: true, userId: true, doctorName: true },
        },
        proposedDoctor: {
          select: { id: true, userId: true, doctorName: true },
        },
      },
    });
    if (!incident) {
      throw new BaseApiException({
        errorCode: DoctorIncidentErrorCode.DOCTOR_INCIDENT_NOT_FOUND,
        message: 'Không tìm thấy hồ sơ sự cố gián đoạn bác sĩ',
        status: HttpStatus.NOT_FOUND,
      });
    }
    return incident;
  }

  private incidentForbidden(message: string) {
    return new BaseApiException({
      errorCode: DoctorIncidentErrorCode.DOCTOR_INCIDENT_PERMISSION_DENIED,
      message,
      status: HttpStatus.FORBIDDEN,
    });
  }

  private incidentInvalidStatus(message: string) {
    return new BaseApiException({
      errorCode: DoctorIncidentErrorCode.DOCTOR_INCIDENT_INVALID_STATUS,
      message,
      status: HttpStatus.CONFLICT,
    });
  }

  private async auditIncident(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedUser,
    action: string,
    incidentId: string,
    clientIp: string,
    details: Record<string, unknown>,
  ) {
    await tx.auditLog.create({
      data: {
        actorUserId: actor.id,
        action,
        resourceName: 'doctor_continuity_incidents',
        resourceId: incidentId,
        clientIp,
        details: details as Prisma.InputJsonValue,
      },
    });
  }

  private async resolveTargetDoctorForReport(
    tx: Prisma.TransactionClient,
    actor: AuthenticatedUser,
    doctorId?: string,
  ) {
    if (actor.role === 'DOCTOR') {
      const doctor = await tx.doctor.findUnique({
        where: { userId: actor.id },
        include: {
          facility: { select: { id: true, userId: true, facilityName: true } },
        },
      });
      if (!doctor) {
        throw new NotFoundException(
          'Không tìm thấy hồ sơ bác sĩ của tài khoản này',
        );
      }
      if (doctorId && doctorId !== doctor.id) {
        throw new ForbiddenException(
          'Bác sĩ chỉ được báo sự cố bất khả kháng cho chính mình',
        );
      }
      return doctor;
    }

    if (!doctorId) {
      throw new BadRequestException(
        'Vui lòng chỉ định doctorId của bác sĩ gặp sự cố',
      );
    }

    const doctor = await tx.doctor.findUnique({
      where: { id: doctorId },
      include: {
        facility: { select: { id: true, userId: true, facilityName: true } },
      },
    });
    if (!doctor) {
      throw new NotFoundException('Không tìm thấy hồ sơ bác sĩ');
    }
    if (
      actor.role === 'HEALTHCARE_FACILITY' &&
      doctor.facility.userId !== actor.id
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền báo sự cố cho bác sĩ thuộc cơ sở y tế khác',
      );
    }
    return doctor;
  }

  private async hasActiveStaffingContract(
    client:
      Pick<Prisma.TransactionClient, 'b2bStaffingContract'> | PrismaService,
    facilityId: string,
    today: Date,
  ): Promise<boolean> {
    if (!client.b2bStaffingContract?.findFirst) {
      return true;
    }
    const staffing = await client.b2bStaffingContract.findFirst({
      where: {
        facilityId,
        status: 'ACTIVE',
        startDate: { lte: today },
        endDate: { gt: today },
      },
      select: { id: true },
    });
    return Boolean(staffing);
  }

  private async transferContractEncountersAndSlots(
    tx: Prisma.TransactionClient,
    params: {
      contractId: string;
      fromDoctorId: string;
      toDoctorId: string;
      today: Date;
      todayIso: string;
      now: Date;
    },
  ) {
    const pastDueEncounters =
      (await tx.encounter.findMany({
        where: {
          contractId: params.contractId,
          scheduledDate: { lt: params.today },
          encounterStatus: { in: [...FUTURE_TRANSFERABLE_STATUSES] },
        },
        select: {
          id: true,
          encounterType: true,
          encounterStatus: true,
          scheduledDate: true,
        },
      })) ?? [];
    let refundedHomeVisits = 0;
    let refundedTelehealth = 0;
    if (pastDueEncounters.length > 0) {
      const pastIds = pastDueEncounters.map((e) => e.id);
      await tx.encounter.updateMany({
        where: { id: { in: pastIds } },
        data: {
          encounterStatus: 'CANCELLED',
          cancelReason:
            'Tự động hủy do đã qua ngày hẹn trong thời gian chờ thay thế bác sĩ; đã hoàn lượt vào gói.',
          needsReschedule: false,
          rescheduleNotice: null,
        },
      });
      if (tx.doctorSlotBooking?.deleteMany) {
        await tx.doctorSlotBooking.deleteMany({
          where: { encounterId: { in: pastIds } },
        });
      }
      for (const enc of pastDueEncounters) {
        if (enc.encounterType === 'HOME_VISIT') refundedHomeVisits += 1;
        else if (enc.encounterType === 'TELEHEALTH') refundedTelehealth += 1;
      }
      if (
        (refundedHomeVisits > 0 || refundedTelehealth > 0) &&
        tx.medicalContract?.update
      ) {
        await tx.medicalContract.update({
          where: { id: params.contractId },
          data: {
            ...(refundedHomeVisits > 0
              ? { remainingHomeVisits: { increment: refundedHomeVisits } }
              : {}),
            ...(refundedTelehealth > 0
              ? { remainingTelehealth: { increment: refundedTelehealth } }
              : {}),
          },
        });
      }
    }

    const futureEncounters = await tx.encounter.findMany({
      where: {
        contractId: params.contractId,
        scheduledDate: { gte: params.today },
        encounterStatus: { in: [...FUTURE_TRANSFERABLE_STATUSES] },
      },
      select: {
        id: true,
        encounterType: true,
        encounterStatus: true,
        cancelReason: true,
        scheduledDate: true,
        scheduledTime: true,
        slotWindow: true,
      },
    });

    if (futureEncounters.length > 0) {
      const futureIds = futureEncounters.map((e) => e.id);
      await tx.encounter.updateMany({
        where: { id: { in: futureIds } },
        data: {
          doctorId: params.toDoctorId,
          needsReschedule: false,
          rescheduleNotice: null,
        },
      });
      if (tx.encounterRescheduleRequest?.updateMany) {
        await tx.encounterRescheduleRequest.updateMany({
          where: {
            encounterId: { in: futureIds },
            status: 'PENDING',
          },
          data: {
            status: 'CANCELLED',
            resolvedAt: params.now,
            facilityNote:
              'Tự động hủy do hoàn tất bàn giao bác sĩ phụ trách mới',
          },
        });
      }
    }

    const slotTransferEncounters = await this.filterSlotHoldingEncounters(
      tx,
      params.contractId,
      params.fromDoctorId,
      futureEncounters,
    );

    const transferResult = await this.slotLedger.transferContractFutureBookings(
      tx,
      {
        contractId: params.contractId,
        fromDoctorId: params.fromDoctorId,
        toDoctorId: params.toDoctorId,
        fromDate: params.todayIso,
        encounters: slotTransferEncounters.map((enc) => ({
          encounterId: enc.id,
          date: formatDateIso(enc.scheduledDate),
          slotWindow: inferSlotWindow(enc.slotWindow, enc.scheduledTime),
          visitType: inferVisitType(enc.encounterType),
        })),
      },
    );

    const slotHoldingIds = new Set(slotTransferEncounters.map((e) => e.id));
    const nonHoldingFutureEncounters = futureEncounters.filter(
      (enc) => !slotHoldingIds.has(enc.id),
    );
    const nonHoldingConflicts =
      nonHoldingFutureEncounters.length > 0
        ? await this.computeConflictEncounters(
            tx,
            params.toDoctorId,
            params.contractId,
            nonHoldingFutureEncounters,
          )
        : [];
    const allConflictIds = Array.from(
      new Set([
        ...transferResult.conflictEncounterIds,
        ...nonHoldingConflicts.map((enc) => enc.id),
      ]),
    );

    if (allConflictIds.length > 0) {
      await tx.encounter.updateMany({
        where: { id: { in: allConflictIds } },
        data: {
          needsReschedule: true,
          rescheduleNotice:
            'Lịch hẹn bị trùng khung giờ với bác sĩ thay thế, vui lòng chọn lại khung giờ phù hợp.',
        },
      });
    }

    return {
      totalFutureEncounters: futureEncounters.length,
      transferredCount: transferResult.transferredEncounterIds.length,
      conflictCount: allConflictIds.length,
      transferredEncounterIds: transferResult.transferredEncounterIds,
      conflictEncounterIds: allConflictIds,
      expiredCancelledCount: pastDueEncounters.length,
      refundedHomeVisits,
      refundedTelehealth,
    };
  }

  private async filterSlotHoldingEncounters<
    T extends {
      id: string;
      encounterStatus?: string | null;
      cancelReason?: string | null;
    },
  >(
    client: Pick<Prisma.TransactionClient, 'doctorSlotBooking'> | PrismaService,
    contractId: string,
    originalDoctorId: string,
    encounters: T[],
  ): Promise<T[]> {
    if (encounters.length === 0) return [];
    if (client.doctorSlotBooking?.findMany) {
      const bookingRows = await client.doctorSlotBooking.findMany({
        where: {
          contractId,
          doctorId: originalDoctorId,
          encounterId: { in: encounters.map((enc) => enc.id) },
        },
        select: { encounterId: true },
      });
      const bookedIds = new Set(
        bookingRows
          .map((row) => row.encounterId)
          .filter((id): id is string => Boolean(id)),
      );
      return encounters.filter(
        (enc) => enc.encounterStatus === 'CONFIRMED' || bookedIds.has(enc.id),
      );
    }
    return encounters.filter((enc) => !isUnconfirmedCadenceDraft(enc));
  }

  private async verifyEligibleReplacementDoctor(
    tx: Prisma.TransactionClient,
    doctorId: string,
    facilityId: string,
    exceptContractId: string,
    now: Date,
  ) {
    const hasActiveStaffing = await this.hasActiveStaffingContract(
      tx,
      facilityId,
      todayInVietnam(now),
    );
    if (!hasActiveStaffing) {
      throw new ConflictException(
        'Cơ sở y tế hiện không có hợp đồng cung ứng nhân sự (B2B) còn hiệu lực nên không thể phân công bác sĩ thay thế',
      );
    }
    const doctor = await tx.doctor.findUnique({
      where: { id: doctorId },
      select: {
        id: true,
        userId: true,
        facilityId: true,
        doctorName: true,
        specialty: true,
        clinicalTier: true,
        onboardingStatus: true,
        acceptingNewContracts: true,
        activePanelCount: true,
        maxPanelCapacity: true,
        user: { select: { status: true } },
      },
    });
    if (!doctor) {
      throw new NotFoundException('Không tìm thấy bác sĩ thay thế');
    }
    if (doctor.facilityId !== facilityId) {
      throw new BadRequestException(
        'Bác sĩ thay thế phải thuộc cùng cơ sở y tế phụ trách hợp đồng',
      );
    }
    if (doctor.onboardingStatus !== 'ACTIVE') {
      throw new BadRequestException(
        'Bác sĩ thay thế chưa ở trạng thái hoạt động',
      );
    }
    if (doctor.user?.status && doctor.user.status !== 'ACTIVE') {
      throw new BadRequestException(
        'Tài khoản bác sĩ thay thế hiện đang bị khóa hoặc tạm ngưng hoạt động',
      );
    }
    if (doctor.acceptingNewContracts === false) {
      throw new ConflictException(
        'Bác sĩ thay thế hiện đang tạm ngừng tiếp nhận hợp đồng mới',
      );
    }

    const activeAndHeldCount = await tx.medicalContract.count({
      where: buildActiveAndHeldWhere(doctor.id, {
        now,
        exceptContractId,
      }),
    });
    const quota = computeQuotaMetrics(
      doctor.maxPanelCapacity,
      activeAndHeldCount,
    );
    if (quota.isQuotaFull) {
      throw new ConflictException(
        `Bác sĩ ${doctor.doctorName} đã đạt giới hạn tối đa hộ gia đình phụ trách (${quota.maxCapacity}/${quota.maxCapacity})`,
      );
    }
    return doctor;
  }

  private assertIncidentReadAccess(actor: AuthenticatedUser, incident: any) {
    if (actor.role === 'ADMIN') return;
    if (
      actor.role === 'HEALTHCARE_FACILITY' &&
      incident.facility?.userId === actor.id
    ) {
      return;
    }
    if (
      actor.role === 'FAMILY_REP' &&
      incident.contract?.familyUnit?.representativeUserId === actor.id
    ) {
      return;
    }
    if (
      actor.role === 'DOCTOR' &&
      (incident.originalDoctor?.userId === actor.id ||
        incident.proposedDoctor?.userId === actor.id ||
        incident.replacementDoctor?.userId === actor.id)
    ) {
      return;
    }
    throw new ForbiddenException(
      'Bạn không có quyền truy cập hồ sơ sự cố gián đoạn bác sĩ này',
    );
  }

  private incidentInclude() {
    return {
      contract: {
        select: {
          id: true,
          contractNumber: true,
          contractStatus: true,
          careGroupName: true,
          isProxyRegistration: true,
          homeVisitAddress: true,
          onSiteContactName: true,
          onSiteContactPhone: true,
          onSiteContactRelation: true,
          startDate: true,
          endDate: true,
          memberCount: true,
          servicePackage: {
            select: { id: true, packageName: true, packageCode: true },
          },
          familyUnit: {
            select: {
              id: true,
              representativeUserId: true,
              homeAddress: true,
              representativeUser: {
                select: { id: true, fullName: true, phone: true, email: true },
              },
            },
          },
        },
      },
      facility: {
        select: {
          id: true,
          userId: true,
          facilityName: true,
          hotline: true,
          address: true,
        },
      },
      originalDoctor: {
        select: {
          id: true,
          userId: true,
          doctorName: true,
          academicTitle: true,
          specialty: true,
          experienceYears: true,
          clinicalTier: true,
          acceptingNewContracts: true,
          user: { select: { avatarUrl: true } },
        },
      },
      proposedDoctor: {
        select: {
          id: true,
          userId: true,
          doctorName: true,
          academicTitle: true,
          specialty: true,
          experienceYears: true,
          clinicalTier: true,
          ratingAvg: true,
          totalReviews: true,
          bio: true,
          user: { select: { avatarUrl: true } },
        },
      },
      replacementDoctor: {
        select: {
          id: true,
          userId: true,
          doctorName: true,
          academicTitle: true,
          specialty: true,
          experienceYears: true,
          clinicalTier: true,
          user: { select: { avatarUrl: true } },
        },
      },
      reportedByUser: {
        select: { id: true, fullName: true, role: true },
      },
      addendum: {
        select: {
          id: true,
          addendumNumber: true,
          addendumType: true,
          status: true,
          activatedAt: true,
          termsHash: true,
          termsSnapshot: true,
        },
      },
    };
  }

  private serializeIncident(incident: any, now: Date) {
    const isSlaTracked = (SLA_TRACKED_STATUSES as readonly string[]).includes(
      incident.status,
    );
    const isOverdue =
      isSlaTracked &&
      incident.slaDeadlineAt instanceof Date &&
      incident.slaDeadlineAt.getTime() < now.getTime();
    return {
      ...incident,
      isOverdue,
      proposedDoctor: incident.proposedDoctor
        ? {
            ...incident.proposedDoctor,
            ratingAvg:
              incident.proposedDoctor.ratingAvg !== undefined
                ? Number(incident.proposedDoctor.ratingAvg)
                : undefined,
          }
        : null,
    };
  }

  private async computeConflictEncounters<
    T extends {
      id: string;
      encounterType: string;
      encounterStatus: string;
      scheduledDate: Date;
      scheduledTime: Date | null;
      slotWindow: string | null;
    },
  >(
    client: Prisma.TransactionClient,
    candidateDoctorId: string,
    contractId: string,
    encounters: T[],
  ) {
    if (encounters.length === 0 || !this.slotLedger?.listOccupied) return [];
    const sortedDates = encounters
      .map((e) => formatDateIso(e.scheduledDate))
      .sort();
    const from = sortedDates[0];
    const to = sortedDates[sortedDates.length - 1];
    const occupied = await this.slotLedger.listOccupied(
      client,
      candidateDoctorId,
      from,
      to,
      { excludeContractId: contractId },
    );
    const occupiedKeys = new Set(
      occupied.map((slot) => `${slot.date}|${slot.slotWindow}`),
    );
    return encounters
      .filter((enc) =>
        occupiedKeys.has(
          `${formatDateIso(enc.scheduledDate)}|${inferSlotWindow(
            enc.slotWindow,
            enc.scheduledTime,
          )}`,
        ),
      )
      .map((enc) => ({
        id: enc.id,
        scheduledDate: formatDateIso(enc.scheduledDate),
        slotWindow: inferSlotWindow(enc.slotWindow, enc.scheduledTime),
        encounterType: enc.encounterType,
        encounterStatus: enc.encounterStatus,
      }));
  }

  private async notifyFacilityAndAdminsFamilyWaiting(
    tx: Prisma.TransactionClient,
    incident: {
      id: string;
      contract: { contractNumber: string };
      facility: { userId: string };
    },
    now: Date,
  ) {
    const adminUsers = await tx.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE' },
      select: { id: true },
    });
    const deadlineText = new Date(
      now.getTime() + FACILITY_DEFAULT_SLA_HOURS * 3_600_000,
    ).toLocaleString('vi-VN');
    await this.createNotifications(tx, [
      {
        userId: incident.facility.userId,
        title: 'Gia đình yêu cầu đề xuất bác sĩ thay thế',
        content: `Hợp đồng ${incident.contract.contractNumber}: Gia đình đã chọn đợi CSYT bố trí bác sĩ thay thế. Vui lòng đề xuất bác sĩ phù hợp trong vòng ${FACILITY_DEFAULT_SLA_HOURS} giờ (hạn: ${deadlineText}).`,
        type: 'DOCTOR_INCIDENT_FAMILY_WAIT',
        referenceId: incident.id,
      },
      ...adminUsers.map((admin) => ({
        userId: admin.id,
        title: 'Gia đình đã chọn đợi CSYT bố trí bác sĩ thay thế',
        content: `Hợp đồng ${incident.contract.contractNumber} đã chuyển sang OPEN; SLA ${FACILITY_DEFAULT_SLA_HOURS} giờ bắt đầu tính.`,
        type: 'DOCTOR_INCIDENT_FAMILY_WAIT',
        referenceId: incident.id,
      })),
    ]);
  }

  private async notifyFamilyTerminatedContract(
    tx: Prisma.TransactionClient,
    incident: {
      id: string;
      contract: { contractNumber: string };
      facility: { userId: string };
      originalDoctor: { userId: string };
      proposedDoctor?: { userId: string } | null;
    },
    reason: string,
    hasWithdrawnProposal: boolean,
  ) {
    const adminUsers = await tx.user.findMany({
      where: { role: 'ADMIN', status: 'ACTIVE' },
      select: { id: true },
    });
    const proposalNote = hasWithdrawnProposal
      ? ' Đề xuất bác sĩ thay thế đang chờ đã được hệ thống tự động rút lại.'
      : '';
    const content = `Gia đình đã chấm dứt hợp đồng ${incident.contract.contractNumber} từ hồ sơ sự cố bác sĩ. Lý do: ${reason}.${proposalNote} Các lịch hẹn sắp tới của hợp đồng đã được hủy.`;
    const recipients = [
      incident.facility.userId,
      ...adminUsers.map((admin) => admin.id),
      incident.originalDoctor.userId,
      ...(incident.proposedDoctor ? [incident.proposedDoctor.userId] : []),
    ];
    await this.createNotifications(
      tx,
      recipients.map((userId) => ({
        userId,
        title: 'Gia đình đã chấm dứt hợp đồng từ hồ sơ sự cố bác sĩ',
        content,
        type: 'DOCTOR_INCIDENT_CONTRACT_TERMINATED',
        referenceId: incident.id,
      })),
    );
  }

  private async createNotifications(
    tx: Prisma.TransactionClient,
    items: Array<{
      userId: string;
      title: string;
      content: string;
      type: string;
      referenceId: string | null;
    }>,
  ) {
    if (!items.length || !tx.notification?.createMany) return;
    const seen = new Set<string>();
    const deduped = items.filter((item) => {
      const key = `${item.userId}|${item.type}|${item.referenceId ?? ''}|${item.title}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (deduped.length > 0) {
      await tx.notification.createMany({ data: deduped });
    }
  }
}
