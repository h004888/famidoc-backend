import { effectiveContractEnd } from '../../../contracts/pricing/contract-makeup-grace';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../../../../core/auth/authenticated-request';
import { isValidHomeVisitAddress } from '../../../../core/business/business-helpers';
import { PrismaService } from '../../../../core/database/prisma.service';
import {
  dispatchNotificationEmailsSafely,
  type MailerSenderLike,
  type NotificationEmailItem,
} from '../../../../core/mailer/notification-email.helper';
import {
  AuthErrorCode,
  AutoScheduleErrorCode,
  ContractErrorCode,
  DoctorErrorCode,
  EncounterRecordErrorCode,
  ValidationErrorCode,
  ValidationIssue,
} from '../../../../core/constants/error-codes.constant';

const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
import {
  BaseApiException,
  ResourceNotFoundException,
} from '../../../../core/exceptions/api.exception';
import {
  ENCOUNTERS_REPOSITORY_TOKEN,
  type EncountersSession,
  type IEncountersRepository,
} from '../../repositories/interfaces/encounters.repository.interface';
import type { IEncountersService } from '../interfaces/encounters.service.interface';
import type { CreatePeriodicEncounterDto } from '../../dtos/create-periodic-encounter.dto';
import type { CreateAdHocEncounterDto } from '../../dtos/create-adhoc-encounter.dto';
import type { FinalizeEncounterDto } from '../../dtos/finalize-encounter.dto';
import type { ConfirmEncounterDto } from '../../dtos/confirm-encounter.dto';
import type { RequestRescheduleDto } from '../../dtos/request-reschedule.dto';
import type { DecideRescheduleRequestDto } from '../../dtos/decide-reschedule-request.dto';
import type { ListEncountersQueryDto } from '../../dtos/list-encounters-query.dto';
import type { CompleteEncounterDto } from '../../dtos/complete-encounter.dto';
import type { UpdateParticipantAttendanceDto } from '../../dtos/update-participant-attendance.dto';
import type { RecoverVideoEncounterDto } from '../../dtos/recover-video-encounter.dto';
import {
  computeHomeVisitDeadlines,
  isRecordOverdue,
} from '../../utils/encounter-session-window.util';
import {
  EncounterCategory,
  EncounterStatus,
  EncounterType,
  EncounterVisitScope,
  Prisma,
  RescheduleDecision,
} from '@prisma/client';
import {
  computeRescheduleUsage,
  DOCTOR_RESCHEDULE_LIMIT,
  enrichEncounterWithScheduleMeta,
  FAMILY_RESCHEDULE_LIMIT,
  parseEncounterScheduleMeta,
  serializeEncounterScheduleMeta,
} from '../../utils/encounter-schedule-meta.util';
import {
  evaluateSlotWindowAvailability,
  formatSlotWindowLabel,
  getSlotWindowBounds,
  getSlotWindowShortLabel,
  getSameDayLastStartMinutes,
  isDayOffDate,
  isVideoOnlySlotWindow,
  listWorkingDaysInRange,
  mapTimeToSlotWindow,
  slotWindowToScheduledTime,
  type SlotEncounterSummary,
} from '../../utils/two-slot-schedule.util';
import {
  assertHomeVisitArrivalConfirmed,
  throwVisitRecordLocked,
} from '../../utils/visit-day.util';
import { AutoScheduleFirstVisitService } from './auto-schedule-first-visit.service';
import {
  SlotLedgerService,
  type OccupiedSlot,
  type SlotWindowName,
} from '../../../scheduling/slot-ledger.service';

export type SlotReasonCode =
  | 'AVAILABLE'
  | 'TAKEN'
  | 'OWN_VISIT'
  | 'FAMILY_SAME_DAY'
  | 'DAY_OFF'
  | 'PAST'
  | 'OUT_OF_CONTRACT';

export function buildShiftStatus(
  dayIso: string,
  slotWindow: SlotWindowName,
  occupiedMap: Map<string, OccupiedSlot>,
  ctx: {
    todayIso: string;
    isDayOff: boolean;
    dayOffReason?: string | null;
    isOutOfContract: boolean;
    contractId?: string;
    familyBusyDays: Set<string>;
    /** Các khung trong HÔM NAY vẫn còn đặt được (chỉ dùng cho Tư vấn Video). */
    openTodayWindows?: ReadonlySet<SlotWindowName>;
  },
): {
  available: boolean;
  reasonCode: SlotReasonCode;
  label: string;
  reason: string | null;
} {
  if (ctx.isOutOfContract) {
    return {
      available: false,
      reasonCode: 'OUT_OF_CONTRACT',
      label: 'Ngoài hạn hợp đồng',
      reason: 'Ngoài hạn hợp đồng',
    };
  }
  const isOpenToday =
    dayIso === ctx.todayIso &&
    Boolean(ctx.openTodayWindows?.has(slotWindow));
  if (dayIso <= ctx.todayIso && !isOpenToday) {
    return {
      available: false,
      reasonCode: 'PAST',
      label: 'Đã qua',
      reason: 'Đã qua',
    };
  }
  if (ctx.isDayOff) {
    return {
      available: false,
      reasonCode: 'DAY_OFF',
      label: 'Ngày nghỉ',
      reason: ctx.dayOffReason ?? 'Ngày nghỉ',
    };
  }
  const occ = occupiedMap.get(`${dayIso}:${slotWindow}`);
  if (occ) {
    if (ctx.contractId && occ.contractId === ctx.contractId) {
      return {
        available: false,
        reasonCode: 'OWN_VISIT',
        label: 'Lịch của bạn',
        reason: 'Lịch của bạn',
      };
    }
    return {
      available: false,
      reasonCode: 'TAKEN',
      label: 'Đã có lịch',
      reason: 'Đã có lịch',
    };
  }
  if (ctx.familyBusyDays.has(dayIso)) {
    return {
      available: false,
      reasonCode: 'FAMILY_SAME_DAY',
      label: 'Gia đình đã có lượt trong ngày',
      reason: 'Gia đình đã có lượt trong ngày',
    };
  }
  return {
    available: true,
    reasonCode: 'AVAILABLE',
    label: 'Còn trống',
    reason: null,
  };
}

export const APPOINTMENT_DURATION_MINUTES = 45;
const CADENCE_CANDIDATE_SLOTS = [
  '08:30:00',
  '09:30:00',
  '10:30:00',
  '14:00:00',
  '15:00:00',
  '16:00:00',
];

export function parseDateOnly(dateStr: string): Date {
  const parts = dateStr.split('-');
  if (parts.length !== 3)
    throw new BadRequestException('Định dạng ngày không hợp lệ (yêu cầu YYYY-MM-DD)');
  const [y, m, d] = parts.map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
}

export function parseTimeToDate(timeStr: string): Date {
  const parts = timeStr.split(':');
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = parts[2] ? Number(parts[2]) : 0;
  if (
    isNaN(h) ||
    isNaN(m) ||
    isNaN(s) ||
    h < 0 ||
    h > 23 ||
    m < 0 ||
    m > 59 ||
    s < 0 ||
    s > 59
  ) {
    throw new BadRequestException('Định dạng giờ không hợp lệ');
  }
  return new Date(Date.UTC(1970, 0, 1, h, m, s, 0));
}

function normalizeMilestoneDate(rawDate: Date, endDate?: Date): Date {
  const d = new Date(
    Date.UTC(
      rawDate.getUTCFullYear(),
      rawDate.getUTCMonth(),
      rawDate.getUTCDate(),
      0,
      0,
      0,
      0,
    ),
  );
  if (endDate) {
    const endMidnight = new Date(
      Date.UTC(
        endDate.getUTCFullYear(),
        endDate.getUTCMonth(),
        endDate.getUTCDate(),
        0,
        0,
        0,
        0,
      ),
    );
    if (d.getTime() >= endMidnight.getTime()) {
      d.setTime(endMidnight.getTime() - 24 * 60 * 60 * 1000);
    }
  }
  if (d.getUTCDay() === 0) {
    const monday = new Date(d.getTime() + 24 * 60 * 60 * 1000);
    if (endDate) {
      const endMidnight = new Date(
        Date.UTC(
          endDate.getUTCFullYear(),
          endDate.getUTCMonth(),
          endDate.getUTCDate(),
          0,
          0,
          0,
          0,
        ),
      );
      if (monday.getTime() >= endMidnight.getTime()) {
        return new Date(d.getTime() - 24 * 60 * 60 * 1000);
      }
    }
    return monday;
  }
  return d;
}

export function calculateCadenceDates(
  startDate: Date,
  durationMonths: number,
  quota: number,
  endDate?: Date,
): Date[] {
  if (quota <= 0) return [];
  const startMidnight = new Date(
    Date.UTC(
      startDate.getUTCFullYear(),
      startDate.getUTCMonth(),
      startDate.getUTCDate(),
      0,
      0,
      0,
      0,
    ),
  );
  const rawEnd = endDate
    ? new Date(
        Date.UTC(
          endDate.getUTCFullYear(),
          endDate.getUTCMonth(),
          endDate.getUTCDate(),
          0,
          0,
          0,
          0,
        ),
      )
    : (() => {
        const d = new Date(startMidnight);
        d.setUTCMonth(d.getUTCMonth() + Math.max(1, durationMonths));
        return d;
      })();

  const effectiveSpreadStart =
    durationMonths >= 2 && quota <= durationMonths
      ? (() => {
          const d1 = new Date(startMidnight);
          d1.setUTCMonth(d1.getUTCMonth() + 1);
          return d1.getTime() < rawEnd.getTime() ? d1 : startMidnight;
        })()
      : startMidnight;

  const workingDays = listWorkingDaysInRange(effectiveSpreadStart, rawEnd);
  if (workingDays.length === 0) {
    return Array.from({ length: quota }, () =>
      normalizeMilestoneDate(startMidnight, rawEnd),
    );
  }

  if (quota === 1) {
    if (durationMonths >= 2) {
      return [workingDays[0]];
    }
    const idx =
      workingDays.length >= 3
        ? Math.floor(workingDays.length / 2)
        : workingDays.length - 1;
    return [workingDays[idx]];
  }

  const results: Date[] = [];
  if (workingDays.length >= quota) {
    // Rải đều trên các ngày làm việc trong [startDate, endDate), tránh trùng ngày
    for (let i = 0; i < quota; i++) {
      const remainingToPick = quota - i;
      const minIdx =
        i === 0
          ? 0
          : Math.max(
              0,
              results.length > 0
                ? workingDays.indexOf(results[results.length - 1]) + 1
                : 0,
            );
      const maxIdx = workingDays.length - remainingToPick;
      const idealIdx = Math.round((i * (workingDays.length - 1)) / (quota - 1));
      const clampedIdx = Math.max(minIdx, Math.min(maxIdx, idealIdx));
      results.push(workingDays[clampedIdx]);
    }
    return results;
  }

  for (let i = 0; i < quota; i++) {
    const idx = Math.min(
      workingDays.length - 1,
      Math.floor((i * workingDays.length) / quota),
    );
    results.push(workingDays[idx]);
  }
  return results;
}

export function combineDateAndTime(
  dateObj: Date,
  timeObj: Date | string,
): Date {
  const d = new Date(dateObj);
  let h = 0,
    m = 0,
    s = 0;
  if (typeof timeObj === 'string') {
    const parts = timeObj.split(':').map(Number);
    h = parts[0] || 0;
    m = parts[1] || 0;
    s = parts[2] || 0;
  } else if (timeObj instanceof Date) {
    h = timeObj.getUTCHours();
    m = timeObj.getUTCMinutes();
    s = timeObj.getUTCSeconds();
  }
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m, s),
  );
}

export function getTimeWindowMinutes(timeObj: Date | string): number {
  if (typeof timeObj === 'string') {
    const [h, m] = timeObj.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  }
  return timeObj.getUTCHours() * 60 + timeObj.getUTCMinutes();
}

const SCHEDULE_EMAIL_NOTIFICATION_TYPES = new Set([
  'ENCOUNTER_ADHOC_REQUESTED',
  'ENCOUNTER_CONFIRMED',
  'ENCOUNTER_CANCELLED',
  'ENCOUNTER_FINALIZED_BY_DOCTOR',
  'ENCOUNTER_PROPOSED',
  'ENCOUNTER_RESCHEDULE_REQUESTED',
  'ENCOUNTER_RESCHEDULE_APPROVED',
  'ENCOUNTER_RESCHEDULE_REJECTED',
  'ENCOUNTER_RESCHEDULE_WITHDRAWN',
  'ENCOUNTER_CADENCE_CONFIRMED',
]);

@Injectable()
export class EncountersServiceImpl implements IEncountersService {
  private readonly logger = new Logger(EncountersServiceImpl.name);

  constructor(
    @Inject(ENCOUNTERS_REPOSITORY_TOKEN)
    private readonly repository: IEncountersRepository,
    @Inject(SlotLedgerService)
    private readonly slotLedger?: SlotLedgerService,
    @Optional()
    private readonly prisma?: PrismaService,
    @Optional()
    @Inject('MAILER_SERVICE')
    private readonly mailer?: MailerSenderLike,
  ) {}

  private async runNotifiedTransaction<T>(
    work: (session: EncountersSession) => Promise<T>,
  ): Promise<T> {
    const emailQueue: NotificationEmailItem[] = [];
    const enqueue = (item: Prisma.NotificationUncheckedCreateInput) => {
      if (!item?.userId || !SCHEDULE_EMAIL_NOTIFICATION_TYPES.has(item.type)) {
        return;
      }
      emailQueue.push({
        userId: item.userId,
        title: item.title,
        content: item.content,
        type: item.type,
        referenceId: item.referenceId ?? null,
      });
    };

    const result = await this.repository.transaction(async (rawSession) => {
      const wrappedSession = Object.create(rawSession) as EncountersSession;
      wrappedSession.createNotification = async (data) => {
        enqueue(data);
        return rawSession.createNotification(data);
      };
      wrappedSession.createNotifications = async (items) => {
        for (const item of items) enqueue(item);
        return rawSession.createNotifications(items);
      };
      return work(wrappedSession);
    });

    await dispatchNotificationEmailsSafely({
      mailer: this.mailer,
      prisma: this.prisma,
      logger: this.logger,
      items: emailQueue,
    });
    return result;
  }

  private async validatePeriodicEncounterRequest(
    session: EncountersSession,
    actor: AuthenticatedUser,
    dto: CreatePeriodicEncounterDto,
  ) {
    const contract = await session.findContract(dto.contractId);
    if (!contract) throw new NotFoundException('Không tìm thấy hợp đồng khám chữa bệnh');
    if (contract.contractStatus !== 'ACTIVE') {
      throw new BadRequestException(
        'Hợp đồng chưa hiệu lực nên không thể lên lịch khám',
      );
    }

    let doctorId = contract.doctorId;
    if (actor.role === 'DOCTOR') {
      const doc = await session.findDoctorByUserId(actor.id);
      if (!doc) throw new NotFoundException('Không tìm thấy hồ sơ bác sĩ');
      if (contract.doctorId && contract.doctorId !== doc.id) {
        throw new ForbiddenException(
          'Bạn không phải bác sĩ phụ trách hợp đồng này',
        );
      }
      doctorId = doc.id;
    }
    if (!doctorId) {
      throw new BadRequestException('Hợp đồng chưa có bác sĩ phụ trách');
    }

    const requestedPatientIds = await this.resolveCoveredPatientIds(
      session,
      dto,
      contract.id,
    );

    const visitScope =
      dto.visitScope ??
      (requestedPatientIds.length === 1
        ? EncounterVisitScope.INDIVIDUAL
        : EncounterVisitScope.FAMILY);

    const participantIds =
      requestedPatientIds.length > 0
        ? requestedPatientIds
        : visitScope === EncounterVisitScope.FAMILY
          ? contract.members.map((m) => m.patientId)
          : [];

    // Check quota
    if (
      dto.encounterType === EncounterType.HOME_VISIT &&
      contract.remainingHomeVisits <= 0
    ) {
      throw new BadRequestException(
        'Hợp đồng đã hết lượt khám tại nhà cho khám định kỳ',
      );
    }
    if (
      dto.encounterType === EncounterType.TELEHEALTH &&
      contract.remainingTelehealth <= 0
    ) {
      throw new BadRequestException(
        'Hợp đồng đã hết lượt khám video cho khám định kỳ',
      );
    }

    return { contract, doctorId, visitScope, participantIds };
  }

  async createPeriodicEncounter(
    actor: AuthenticatedUser,
    dto: CreatePeriodicEncounterDto,
  ) {
    if (!['DOCTOR', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ bác sĩ phụ trách hoặc Quản trị viên mới được lập lịch khám định kỳ',
      );
    }

    return this.repository.transaction(async (session) => {
      const { contract, doctorId, visitScope, participantIds } =
        await this.validatePeriodicEncounterRequest(session, actor, dto);

      const scheduledDate = parseDateOnly(dto.scheduledDate);
      const scheduledTime = parseTimeToDate(dto.scheduledTime);

      const encounter = await session.createEncounter({
        contractId: contract.id,
        doctorId,
        encounterType: dto.encounterType,
        category: EncounterCategory.PERIODIC_ROUTINE,
        visitScope,
        scheduledDate,
        scheduledTime,
        encounterStatus: EncounterStatus.REQUESTED,
        cancelReason: serializeEncounterScheduleMeta(
          { stage: 'AWAITING_FAMILY_CONFIRM' },
          dto.notes ?? null,
        ),
        ...(participantIds.length > 0
          ? {
              participants: {
                create: participantIds.map((patientId) => ({ patientId })),
              },
            }
          : {}),
      });

      const periodicTx = (
        session as unknown as { tx?: Prisma.TransactionClient }
      ).tx;
      if (periodicTx && this.slotLedger) {
        await this.slotLedger.book(periodicTx, {
          doctorId,
          contractId: contract.id,
          date: dto.scheduledDate,
          slotWindow:
            Number.parseInt(dto.scheduledTime.split(':')[0] || '8', 10) >= 12
              ? 'AFTERNOON'
              : 'MORNING',
          visitType:
            dto.encounterType === EncounterType.TELEHEALTH
              ? 'VIDEO'
              : 'HOME_VISIT',
          encounterId: encounter.id,
        });
      }

      await session.createAuditLog(
        actor.id,
        'CREATE_PERIODIC_ENCOUNTER',
        encounter.id,
      );

      await session.createNotification({
        userId: contract.familyUnit.representativeUserId,
        title: 'Lịch khám định kỳ mới được đề xuất',
        content: `Bác sĩ đã đề xuất lịch khám định kỳ cho ngày ${dto.scheduledDate} lúc ${dto.scheduledTime}. Vui lòng xác nhận.`,
        type: 'ENCOUNTER_PROPOSED',
        referenceId: encounter.id,
      });

      return enrichEncounterWithScheduleMeta(encounter);
    });
  }

  private async validateAdHocEncounterRequest(
    session: EncountersSession,
    actor: AuthenticatedUser,
    dto: CreateAdHocEncounterDto,
  ) {
    const contract = await session.findContract(dto.contractId);
    if (!contract) throw new NotFoundException('Không tìm thấy hợp đồng khám chữa bệnh');
    if (contract.contractStatus !== 'ACTIVE') {
      throw new BadRequestException('Hợp đồng chưa có hiệu lực');
    }
    if (
      actor.role === 'FAMILY_REP' &&
      contract.familyUnit.representativeUserId !== actor.id
    ) {
      throw new ForbiddenException(
        'Bạn không phải người đại diện của hợp đồng này',
      );
    }

    if (
      dto.encounterType === EncounterType.HOME_VISIT &&
      actor.role === 'FAMILY_REP'
    ) {
      throw new BadRequestException(
        'Lịch khám tại nhà được hệ thống tự động sắp xếp theo gói dịch vụ. Gia đình chỉ có thể đặt lịch Tư vấn Video trực tuyến.',
      );
    }

    const videoPolicy = contract.servicePackage?.videoQuotaPolicy ?? 'FIXED';
    if (dto.encounterType === EncounterType.TELEHEALTH) {
      const held =
        (contract as unknown as { heldTelehealth?: number }).heldTelehealth ??
        0;
      if (
        videoPolicy === 'FIXED' &&
        contract.remainingTelehealth - held <= 0
      ) {
        throw new BadRequestException(
          'Hạn ngạch Tư vấn Video khả dụng của hợp đồng đã hết',
        );
      }
    }

    const requestedPatientIds = await this.resolveCoveredPatientIds(
      session,
      dto,
      contract.id,
    );
    const visitScope =
      dto.visitScope ??
      (dto.encounterType === EncounterType.TELEHEALTH &&
      requestedPatientIds.length === 0
        ? EncounterVisitScope.FAMILY
        : requestedPatientIds.length === 1
          ? EncounterVisitScope.INDIVIDUAL
          : EncounterVisitScope.FAMILY);
    if (
      requestedPatientIds.length === 0 &&
      visitScope !== EncounterVisitScope.FAMILY
    ) {
      throw new BadRequestException(
        'Cần ít nhất một người bệnh (patientId) cho buổi khám phát sinh',
      );
    }
    const participantIds =
      requestedPatientIds.length > 0
        ? requestedPatientIds
        : contract.members.map((m) => m.patientId);
    if (!contract.doctorId) {
      throw new BadRequestException(
        'Hợp đồng này chưa có bác sĩ phụ trách',
      );
    }

    const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
    if (
      tx &&
      typeof (tx as { $executeRaw?: unknown }).$executeRaw === 'function'
    ) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${contract.doctorId}))`;
    }

    return { contract, doctorId: contract.doctorId, videoPolicy, visitScope, participantIds, tx };
  }

  async createAdHocEncounter(
    actor: AuthenticatedUser,
    dto: CreateAdHocEncounterDto,
  ) {
    if (!['FAMILY_REP', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ người đại diện gia đình hoặc Quản trị viên mới được gửi yêu cầu khám phát sinh',
      );
    }

    return this.runNotifiedTransaction(async (session) => {
      const {
        contract,
        doctorId,
        videoPolicy,
        visitScope,
        participantIds,
        tx,
      } = await this.validateAdHocEncounterRequest(session, actor, dto);

      const resolvedSlotWindow: SlotWindowName = dto.slotWindow
        ? dto.slotWindow
        : (() => {
            const hour = dto.desiredTime
              ? Number.parseInt(dto.desiredTime.split(':')[0] || '8', 10)
              : Number.NaN;
            if (Number.isFinite(hour) && hour >= 19) return 'EVENING';
            if (Number.isFinite(hour) && hour >= 12) return 'AFTERNOON';
            return 'MORNING';
          })();
      if (
        isVideoOnlySlotWindow(resolvedSlotWindow) &&
        dto.encounterType !== EncounterType.TELEHEALTH
      ) {
        throw new BadRequestException(
          'Khung Tối (19:00 - 22:00) chỉ áp dụng cho Tư vấn Video, không áp dụng cho Khám tại nhà.',
        );
      }
      const vnNowForCutoff = new Date(Date.now() + 7 * 60 * 60 * 1000);
      const todayIsoForCutoff = vnNowForCutoff.toISOString().slice(0, 10);
      const nowVnMinutesForCutoff =
        vnNowForCutoff.getUTCHours() * 60 + vnNowForCutoff.getUTCMinutes();
      if (
        dto.desiredDate === todayIsoForCutoff &&
        nowVnMinutesForCutoff > getSameDayLastStartMinutes(resolvedSlotWindow)
      ) {
        throw new BadRequestException(
          `Đã quá giờ đặt trong ngày cho khung ${getSlotWindowShortLabel(resolvedSlotWindow)}. Vui lòng chọn ngày hoặc khung khác.`,
        );
      }
      const resolvedDesiredTime =
        dto.desiredTime ??
        (resolvedSlotWindow === 'MORNING'
          ? '08:00:00'
          : resolvedSlotWindow === 'EVENING'
            ? '19:00:00'
            : '13:30:00');

      const scheduledDate = parseDateOnly(dto.desiredDate);
      const scheduledTime = parseTimeToDate(resolvedDesiredTime);

      if (dto.encounterType === EncounterType.TELEHEALTH && tx) {
        const openRequested = await tx.encounter.count({
          where: {
            contractId: contract.id,
            encounterType: EncounterType.TELEHEALTH,
            encounterStatus: EncounterStatus.REQUESTED,
          },
        });
        if (openRequested >= 2) {
          throw new BadRequestException(
            'Hợp đồng đã có tối đa 2 yêu cầu Tư vấn Video đang chờ duyệt.',
          );
        }
      }

      if (
        tx &&
        this.slotLedger &&
        typeof this.slotLedger.listContractBusyDates === 'function'
      ) {
        const busyDates = await this.slotLedger.listContractBusyDates(
          tx,
          contract.id,
          dto.desiredDate,
          dto.desiredDate,
        );
        if (busyDates.includes(dto.desiredDate)) {
          throw new ConflictException(
            'Hợp đồng chăm sóc này đã có 1 lượt khám trong ngày này (quy tắc tối đa 1 lượt/ngày/hợp đồng)',
          );
        }
      }

      const tagPrefix =
        dto.quickTags && dto.quickTags.length > 0
          ? `[${dto.quickTags.join(', ')}] `
          : '';
      const rawReason = dto.reason?.trim() || '';
      const displayReason =
        `${tagPrefix}${rawReason}`.trim() ||
        'Tư vấn sức khỏe gia đình theo nhu cầu';

      const now = new Date();
      // combineDateAndTime coi giờ VN như UTC → trừ 7h để ra mốc UTC thật.
      const slotStartMs =
        combineDateAndTime(scheduledDate, scheduledTime).getTime() -
        7 * 60 * 60 * 1000;
      if (
        dto.encounterType === EncounterType.TELEHEALTH &&
        slotStartMs < now.getTime()
      ) {
        throw new BadRequestException(
          'Giờ Tư vấn Video đã chọn đã qua. Vui lòng chọn khung giờ khác.',
        );
      }
      const slaDeadlineMs = Math.min(
        now.getTime() + 12 * 60 * 60 * 1000,
        slotStartMs - 2 * 60 * 60 * 1000,
      );
      // Ca đặt trong ngày: bác sĩ có thể duyệt đến sát giờ gọi.
      const expiresAt = new Date(
        slaDeadlineMs > now.getTime() + 15 * 60 * 1000
          ? slaDeadlineMs
          : slotStartMs,
      );

      if (
        dto.encounterType === EncounterType.TELEHEALTH &&
        videoPolicy === 'FIXED'
      ) {
        await session.holdTelehealthQuota(contract.id);
      }

      const encounter = await session.createEncounter({
        contractId: contract.id,
        doctorId,
        encounterType: dto.encounterType,
        category: EncounterCategory.AD_HOC_ON_DEMAND,
        visitScope,
        scheduledDate,
        scheduledTime,
        slotWindow: resolvedSlotWindow,
        quickTags: dto.quickTags ?? [],
        expiresAt,
        encounterStatus: EncounterStatus.REQUESTED,
        cancelReason: serializeEncounterScheduleMeta(
          { stage: 'AWAITING_DOCTOR_REVIEW', slotWindow: resolvedSlotWindow },
          displayReason,
        ),
        ...(participantIds.length > 0
          ? {
              participants: {
                create: participantIds.map((patientId) => ({ patientId })),
              },
            }
          : {}),
      });

      if (tx && this.slotLedger) {
        await this.slotLedger.book(tx, {
          doctorId,
          contractId: contract.id,
          date: dto.desiredDate,
          slotWindow: resolvedSlotWindow,
          visitType:
            dto.encounterType === EncounterType.TELEHEALTH
              ? 'VIDEO'
              : 'HOME_VISIT',
          encounterId: encounter.id,
        });
      }

      await session.createAuditLog(
        actor.id,
        'CREATE_ADHOC_ENCOUNTER',
        encounter.id,
      );

      // Notify attending doctor
      if (contract.doctor?.user?.id) {
        const ctxTag = this.formatEncounterNotifContext(contract, true);
        const vnDate = this.formatVnDateShort(dto.desiredDate);
        await session.createNotification({
          userId: contract.doctor.user.id,
          title: 'Yêu cầu Tư vấn Video mới từ gia đình',
          content: `${ctxTag}Hộ gia đình yêu cầu Tư vấn Video ngày ${vnDate} (Khung ${getSlotWindowShortLabel(resolvedSlotWindow)}). Nội dung: ${displayReason}`,
          type: 'ENCOUNTER_ADHOC_REQUESTED',
          referenceId: encounter.id,
        });
      }

      return enrichEncounterWithScheduleMeta(encounter);
    });
  }

  async finalizeEncounter(
    actor: AuthenticatedUser,
    encounterId: string,
    dto: FinalizeEncounterDto,
  ) {
    if (!['DOCTOR', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ bác sĩ phụ trách hoặc Quản trị viên mới được chốt lịch khám',
      );
    }

    return this.repository.transaction(async (session) => {
      const encounter = await session.findEncounter(encounterId);
      if (!encounter) throw new NotFoundException('Không tìm thấy buổi khám');

      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc || doc.id !== encounter.doctorId) {
          throw new ForbiddenException(
            'Bạn không phải bác sĩ phụ trách buổi khám này',
          );
        }
      }

      const existingMeta = parseEncounterScheduleMeta(encounter);
      const updateData: Prisma.EncounterUncheckedUpdateInput = {
        cancelReason: serializeEncounterScheduleMeta(
          {
            stage: 'AWAITING_FAMILY_CONFIRM',
            ...(existingMeta.milestoneIndex !== null
              ? { milestoneIndex: existingMeta.milestoneIndex }
              : {}),
            ...(existingMeta.totalMilestones !== null
              ? { totalMilestones: existingMeta.totalMilestones }
              : {}),
          },
          dto.doctorNotes ?? existingMeta.displayNotes,
        ),
      };
      if (dto.encounterType) updateData.encounterType = dto.encounterType;
      if (dto.scheduledDate)
        updateData.scheduledDate = parseDateOnly(dto.scheduledDate);
      if (dto.scheduledTime)
        updateData.scheduledTime = parseTimeToDate(dto.scheduledTime);

      const updated = await session.updateEncounter(encounterId, updateData);
      await session.createAuditLog(
        actor.id,
        'FINALIZE_ENCOUNTER_SCHEDULE',
        encounterId,
      );

      // Notify family to review and confirm
      await session.createNotification({
        userId: encounter.contract.familyUnit.representativeUserId,
        title: 'Lịch khám đã được bác sĩ chốt',
        content: `Bác sĩ đã chốt phương án khám. Vui lòng xác nhận để hoàn tất đồng bộ lịch.`,
        type: 'ENCOUNTER_FINALIZED_BY_DOCTOR',
        referenceId: encounter.id,
      });

      return enrichEncounterWithScheduleMeta(updated);
    });
  }

  private normalizeRequiredReason(
    raw: string | undefined | null,
    errorMessage: string,
  ): string {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (clean.length < 3) {
      throw new BadRequestException(errorMessage);
    }
    return clean;
  }

  private async declineRequestedTelehealthEncounter(
    session: EncountersSession,
    actorId: string,
    encounter: any,
    reason?: string,
  ) {
    const cleanReason = this.normalizeRequiredReason(
      reason,
      'Vui lòng nhập lý do từ chối lịch Tư vấn Video (tối thiểu 3 ký tự)',
    );
    const declined = await session.updateEncounter(encounter.id, {
      encounterStatus: EncounterStatus.CANCELLED,
      cancelReason: cleanReason,
    });
    await session.releaseTelehealthQuota(encounter.contractId);
    const declineTx = (
      session as unknown as { tx?: Prisma.TransactionClient }
    ).tx;
    if (declineTx && this.slotLedger) {
      await this.slotLedger.releaseEncounter(declineTx, encounter.id);
    }
    await session.createAuditLog(
      actorId,
      'DECLINE_TELEHEALTH_ENCOUNTER',
      encounter.id,
    );
    await session.createNotification({
      userId: encounter.contract.familyUnit.representativeUserId,
      title: 'Bác sĩ từ chối lịch Tư vấn Video',
      content: `Bác sĩ chưa thể nhận lịch Tư vấn Video ngày ${encounter.scheduledDate.toISOString().slice(0, 10)}. Lý do: ${cleanReason}. Lượt tạm giữ đã được hoàn lại.`,
      type: 'ENCOUNTER_CANCELLED',
      referenceId: encounter.id,
    });
    return declined;
  }

  private async notifyEncounterConfirmedParties(
    session: EncountersSession,
    encounter: any,
  ): Promise<void> {
    const targetDateStr = encounter.scheduledDate.toISOString().slice(0, 10);
    const targetDateVn = this.formatVnDateShort(targetDateStr);
    const isTelehealthConfirmed =
      encounter.encounterType === EncounterType.TELEHEALTH;
    const visitTypeLabel = isTelehealthConfirmed
      ? 'Tư vấn Video'
      : 'Khám tại nhà';
    const ctxTag = this.formatEncounterNotifContext(
      encounter.contract,
      isTelehealthConfirmed,
    );
    const notifications: Prisma.NotificationUncheckedCreateInput[] = [
      {
        userId: encounter.contract.familyUnit.representativeUserId,
        title: 'Lịch khám đã được xác nhận',
        content: `${ctxTag}Lịch ${visitTypeLabel} ngày ${targetDateVn} đã xác nhận thành công. Hệ thống sẽ nhắc bạn trước 24h và 2h.`,
        type: 'ENCOUNTER_CONFIRMED',
        referenceId: encounter.id,
      },
    ];

    if (encounter.doctor.user?.id) {
      const patientLabel =
        encounter.participants.length > 0
          ? encounter.participants.map((p: any) => p.patient.fullName).join(', ')
          : `hộ gia đình (${encounter.contract.familyUnit.representativeUser.fullName})`;
      notifications.push({
        userId: encounter.doctor.user.id,
        title: 'Gia đình đã xác nhận lịch khám',
        content: `${ctxTag}Lịch ${visitTypeLabel} ngày ${targetDateVn} cho ${patientLabel} đã được xác nhận thành công.`,
        type: 'ENCOUNTER_CONFIRMED',
        referenceId: encounter.id,
      });
    }

    if (
      encounter.encounterType !== EncounterType.TELEHEALTH &&
      encounter.contract.facility.user?.id
    ) {
      notifications.push({
        userId: encounter.contract.facility.userId,
        title: 'Đồng bộ lịch khám gia đình',
        content: `${ctxTag}Bác sĩ ${encounter.doctor.doctorName} có lịch khám tại nhà đã xác nhận vào ngày ${targetDateVn}.`,
        type: 'ENCOUNTER_CONFIRMED',
        referenceId: encounter.id,
      });
    }

    await session.createNotifications(notifications);
  }

  async confirmEncounter(
    actor: AuthenticatedUser,
    encounterId: string,
    dto: ConfirmEncounterDto,
  ) {
    if (!['FAMILY_REP', 'DOCTOR', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ người đại diện gia đình, bác sĩ phụ trách hoặc Quản trị viên mới được xác nhận lịch',
      );
    }

    return this.runNotifiedTransaction(async (session) => {
      const encounter = await session.findEncounter(encounterId);
      if (!encounter) throw new NotFoundException('Không tìm thấy buổi khám');
      if (encounter.encounterStatus === EncounterStatus.CONFIRMED) {
        throw new ConflictException('Buổi khám đã được xác nhận');
      }

      if (
        actor.role === 'FAMILY_REP' &&
        encounter.contract.familyUnit.representativeUserId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền xác nhận buổi khám này',
        );
      }
      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc || doc.id !== encounter.doctorId) {
          throw new ForbiddenException(
            'Bạn không phải bác sĩ phụ trách buổi khám này',
          );
        }
      }

      if (!dto.confirmed) {
        if (
          actor.role === 'DOCTOR' &&
          encounter.encounterType === EncounterType.TELEHEALTH &&
          encounter.encounterStatus === EncounterStatus.REQUESTED
        ) {
          return this.declineRequestedTelehealthEncounter(
            session,
            actor.id,
            encounter,
            dto.reason,
          );
        }
        throw new BadRequestException(
          'Để đề xuất thời gian khác, vui lòng dùng chức năng đổi lịch',
        );
      }

      const parsedStage = parseEncounterScheduleMeta(encounter).scheduleStage;
      const isDoctorDirectApprove =
        (actor.role === 'DOCTOR' || actor.role === 'ADMIN') &&
        encounter.encounterType === EncounterType.TELEHEALTH &&
        parsedStage === 'AWAITING_DOCTOR_REVIEW';

      if (parsedStage !== 'AWAITING_FAMILY_CONFIRM' && !isDoctorDirectApprove) {
        throw new BadRequestException(
          parsedStage === 'CADENCE_DRAFT'
            ? 'Bác sĩ chưa hoàn tất rà soát và chốt khung lịch định kỳ này'
            : 'Lịch khám chưa ở trạng thái chờ xác nhận',
        );
      }

      const contractQuota = encounter.contract as unknown as {
        remainingHomeVisits?: number;
        remainingTelehealth?: number;
        servicePackage?: { videoQuotaPolicy?: string | null } | null;
      };
      if (
        encounter.encounterType === EncounterType.HOME_VISIT &&
        typeof contractQuota.remainingHomeVisits === 'number' &&
        contractQuota.remainingHomeVisits <= 0
      ) {
        throw new BadRequestException(
          'Hợp đồng đã hết lượt khám tại nhà còn lại',
        );
      }
      const videoPolicy =
        contractQuota.servicePackage?.videoQuotaPolicy ?? 'FIXED';
      if (
        encounter.encounterType === EncounterType.TELEHEALTH &&
        videoPolicy === 'FIXED' &&
        typeof contractQuota.remainingTelehealth === 'number' &&
        contractQuota.remainingTelehealth <= 0
      ) {
        throw new BadRequestException(
          'Hợp đồng đã hết lượt tư vấn Telehealth còn lại',
        );
      }

      const resolvedTime = dto.confirmedTime
        ? parseTimeToDate(dto.confirmedTime)
        : encounter.scheduledTime;

      // Check for conflicts with other confirmed/in-progress encounters on the platform
      const conflictResult = await this.checkEncounterSlotConflict(
        session,
        encounter.doctorId,
        encounter.scheduledDate,
        resolvedTime,
        encounter.id,
      );

      if (conflictResult.hasConflict) {
        throw new ConflictException(conflictResult.reason);
      }

      // No conflict -> Save finalized schedule and synchronize across all three parties
      if (encounter.encounterType === EncounterType.TELEHEALTH) {
        await session.commitHeldTelehealthQuota(encounter.contractId);
      } else {
        await session.decrementContractQuota(
          encounter.contractId,
          encounter.encounterType,
        );
      }

      const confirmedEncounter = await session.updateEncounter(encounterId, {
        encounterStatus: EncounterStatus.CONFIRMED,
        scheduledTime: resolvedTime,
        confirmedAt: new Date(),
      });

      await session.createAuditLog(actor.id, 'CONFIRM_ENCOUNTER', encounterId);
      await this.notifyEncounterConfirmedParties(session, encounter);

      return enrichEncounterWithScheduleMeta(confirmedEncounter);
    });
  }

  async cancelEncounter(
    actor: AuthenticatedUser,
    encounterId: string,
    reason?: string,
  ) {
    if (!['FAMILY_REP', 'DOCTOR', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException('Bạn không có quyền hủy lịch khám này');
    }
    const cleanReason = this.normalizeRequiredReason(
      reason,
      'Vui lòng nhập lý do hủy lịch khám (tối thiểu 3 ký tự)',
    );

    return this.runNotifiedTransaction(async (session) => {
      const encounter = await session.findEncounter(encounterId);
      if (!encounter) throw new NotFoundException('Không tìm thấy buổi khám');

      if (
        actor.role === 'FAMILY_REP' &&
        encounter.contract.familyUnit.representativeUserId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền hủy buổi khám này',
        );
      }
      if (
        actor.role === 'FAMILY_REP' &&
        (encounter.contract as { contractStatus?: string })?.contractStatus ===
          'PENDING_ACTIVATION'
      ) {
        throw new ConflictException(
          'Hợp đồng gia hạn chưa đến ngày có hiệu lực, không thể hủy từng buổi khám.',
        );
      }
      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc || doc.id !== encounter.doctorId) {
          throw new ForbiddenException(
            'Bạn không phải bác sĩ phụ trách buổi khám này',
          );
        }
      }

      if (
        encounter.encounterStatus === EncounterStatus.COMPLETED ||
        encounter.encounterStatus === EncounterStatus.CANCELLED
      ) {
        throw new ConflictException(
          'Buổi khám đã hoàn thành hoặc đã hủy trước đó',
        );
      }

      if (encounter.encounterType === EncounterType.HOME_VISIT) {
        throw new ConflictException(
          'Lịch khám tại nhà cố định không thể hủy, vui lòng sử dụng chức năng đề xuất đổi lịch.',
        );
      }

      const isTelehealth = encounter.encounterType === EncounterType.TELEHEALTH;
      let refunded = false;

      if (isTelehealth) {
        if (encounter.encounterStatus === EncounterStatus.REQUESTED) {
          await session.releaseTelehealthQuota(encounter.contractId);
          refunded = true;
        } else if (encounter.encounterStatus === EncounterStatus.CONFIRMED) {
          // combineDateAndTime coi giờ VN như UTC → trừ 7h để ra mốc UTC thật.
          const scheduledMs =
            combineDateAndTime(
              encounter.scheduledDate,
              encounter.scheduledTime,
            ).getTime() -
            7 * 60 * 60 * 1000;
          const hoursUntil = (scheduledMs - Date.now()) / (60 * 60 * 1000);
          if (actor.role !== 'FAMILY_REP' || hoursUntil >= 2) {
            await session.refundTelehealthQuota(encounter.contractId);
            refunded = true;
          }
        }
      }

      const updated = await session.updateEncounter(encounterId, {
        encounterStatus: EncounterStatus.CANCELLED,
        needsReschedule: false,
        rescheduleNotice: null,
        cancelReason: cleanReason,
      });
      const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
      if (tx && this.slotLedger) {
        await this.slotLedger.releaseEncounter(tx, encounterId);
      }
      await session.createAuditLog(actor.id, 'CANCEL_ENCOUNTER', encounterId);
      if (isTelehealth) {
        const cancelNotifications: Prisma.NotificationUncheckedCreateInput[] = [];
        const targetDateStr = encounter.scheduledDate.toISOString().slice(0, 10);
        const vnDate = this.formatVnDateShort(targetDateStr);
        const reasonNote = ` Lý do: ${cleanReason}.`;
        const familyRepId = encounter.contract?.familyUnit?.representativeUserId;
        const doctorUserId = encounter.doctor?.user?.id;
        if (familyRepId && actor.role !== 'FAMILY_REP') {
          cancelNotifications.push({
            userId: familyRepId,
            title: 'Lịch Tư vấn Video đã bị hủy',
            content: `Lịch Tư vấn Video ngày ${vnDate} đã bị hủy.${refunded ? ' Lượt khám đã được hoàn lại vào hợp đồng.' : ''}${reasonNote}`,
            type: 'ENCOUNTER_CANCELLED',
            referenceId: encounterId,
          });
        }
        if (doctorUserId && actor.role !== 'DOCTOR') {
          cancelNotifications.push({
            userId: doctorUserId,
            title: 'Lịch Tư vấn Video đã được hủy',
            content: `Hộ gia đình/Quản trị viên đã hủy lịch Tư vấn Video ngày ${vnDate}.${reasonNote}`,
            type: 'ENCOUNTER_CANCELLED',
            referenceId: encounterId,
          });
        }
        if (cancelNotifications.length > 0) {
          await session.createNotifications(cancelNotifications);
        }
      }
      return { ...enrichEncounterWithScheduleMeta(updated), refunded };
    });
  }

  private reconcileHomeVisitStatus(
    hasDoctorCompleted: boolean,
    hasFamilyConfirmed: boolean,
  ): EncounterStatus {
    if (hasDoctorCompleted && hasFamilyConfirmed) {
      return EncounterStatus.COMPLETED;
    }
    if (!hasDoctorCompleted && hasFamilyConfirmed) {
      return 'PENDING_RECORD' as EncounterStatus;
    }
    return EncounterStatus.CONFIRMED;
  }

  async confirmArrival(actor: AuthenticatedUser, encounterId: string) {
    if (!['FAMILY_REP', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ đại diện gia đình hoặc quản trị viên mới có thể xác nhận bác sĩ đã đến khám.',
      );
    }
    return this.repository.transaction(async (session) => {
      const encounter = await session.findEncounter(encounterId);
      if (!encounter) throw new NotFoundException('Không tìm thấy ca khám.');
      if (
        actor.role === 'FAMILY_REP' &&
        encounter.contract.familyUnit.representativeUserId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền xác nhận ca khám này.',
        );
      }
      if (
        (encounter.contract as { contractStatus?: string })?.contractStatus &&
        (encounter.contract as { contractStatus?: string }).contractStatus !==
          'ACTIVE'
      ) {
        throw new ConflictException(
          'Hợp đồng chưa ở trạng thái hiệu lực (ACTIVE), chưa thể bắt đầu buổi khám.',
        );
      }
      if (encounter.encounterType !== EncounterType.HOME_VISIT) {
        const msg =
          'Chỉ áp dụng xác nhận bác sĩ đến khám cho lịch khám tại nhà.';
        throw new BaseApiException({
          errorCode: EncounterRecordErrorCode.ENCOUNTER_TYPE_INVALID,
          status: HttpStatus.BAD_REQUEST,
          message: msg,
          detail: msg,
          conditions: [
            {
              code: EncounterRecordErrorCode.ENCOUNTER_TYPE_INVALID,
              condition: 'Ca khám phải là lịch khám tại nhà (HOME_VISIT)',
              message: msg,
            },
          ],
        });
      }
      const statusStr = String(encounter.encounterStatus);
      if (statusStr !== 'CONFIRMED') {
        const msg = 'Ca khám không ở trạng thái có thể xác nhận.';
        throw new BaseApiException({
          errorCode: EncounterRecordErrorCode.ENCOUNTER_INVALID_STATUS,
          status: HttpStatus.CONFLICT,
          message: msg,
          detail: msg,
          conditions: [
            {
              code: EncounterRecordErrorCode.ENCOUNTER_INVALID_STATUS,
              condition: 'Ca khám phải ở trạng thái đã xác nhận (CONFIRMED)',
              message: msg,
            },
          ],
        });
      }
      const now = new Date();
      const deadlines = computeHomeVisitDeadlines({
        scheduledDate: encounter.scheduledDate,
        scheduledTime: encounter.scheduledTime,
        slotWindow: encounter.slotWindow,
        cancelReason: encounter.cancelReason,
      });
      if (now.getTime() < deadlines.sessionStartAt.getTime()) {
        const msg = 'Chưa đến khung giờ ca khám, chưa thể xác nhận bác sĩ đến.';
        throw new BaseApiException({
          errorCode: EncounterRecordErrorCode.VISIT_NOT_STARTED,
          status: HttpStatus.BAD_REQUEST,
          message: msg,
          detail: msg,
          conditions: [
            {
              code: EncounterRecordErrorCode.VISIT_NOT_STARTED,
              condition:
                'Thời điểm hiện tại phải nằm trong khung giờ của ca khám',
              message: msg,
            },
          ],
        });
      }
      const hasDoctorCompleted = Boolean((encounter as any).doctorCompletedAt);
      const nextStatus = this.reconcileHomeVisitStatus(
        hasDoctorCompleted,
        true,
      );
      const updated = await session.updateEncounter(encounter.id, {
        encounterStatus: nextStatus,
        familyConfirmedArrivalAt: now,
      } as Prisma.EncounterUncheckedUpdateInput);
      await session.createAuditLog(
        actor.id,
        'FAMILY_CONFIRMED_ARRIVAL',
        encounter.id,
      );
      if (encounter.doctor.user?.id) {
        const contractMeta = encounter.contract as {
          careGroupName?: string | null;
          contractNumber?: string | null;
          homeVisitAddress?: string | null;
        };
        const groupName = contractMeta?.careGroupName?.trim() || '';
        const contractCode = contractMeta?.contractNumber?.trim() || '';
        const contractLabel =
          groupName && contractCode
            ? `${groupName} · #${contractCode}`
            : groupName || contractCode;
        const visitAddress = contractMeta?.homeVisitAddress?.trim() || '';
        const addressSegment = visitAddress
          ? ` (Địa chỉ: ${visitAddress})`
          : '';
        const titleSuffix = contractLabel ? ` (${contractLabel})` : '';
        const contentPrefix = contractLabel ? `[${contractLabel}] ` : '';
        await session.createNotification({
          userId: encounter.doctor.user.id,
          title: `Gia đình đã xác nhận bác sĩ có mặt${titleSuffix}`,
          content: hasDoctorCompleted
            ? `${contentPrefix}Đại diện gia đình đã xác nhận bạn có mặt tại nhà${addressSegment} và hồ sơ khám đã hoàn tất.`
            : `${contentPrefix}Đại diện gia đình đã xác nhận bạn có mặt tại nhà${addressSegment}. Vui lòng hoàn tất ghi bệnh án và đơn thuốc.`,
          type: 'ENCOUNTER_ARRIVAL_CONFIRMED',
          referenceId: encounter.id,
        });
      }
      return updated;
    });
  }

  private assertCompleteHomeVisitEligible(encounter: any): void {
    if (encounter.encounterType !== EncounterType.HOME_VISIT) {
      const msg =
        'Chỉ áp dụng hoàn tất cấp hộ gia đình cho lịch khám tại nhà.';
      throw new BaseApiException({
        errorCode: EncounterRecordErrorCode.ENCOUNTER_TYPE_INVALID,
        status: HttpStatus.BAD_REQUEST,
        message: msg,
        detail: msg,
        conditions: [
          {
            code: EncounterRecordErrorCode.ENCOUNTER_TYPE_INVALID,
            condition: 'Ca khám phải là lịch khám tại nhà (HOME_VISIT)',
            message: msg,
          },
        ],
      });
    }
    const statusStr = String(encounter.encounterStatus);
    if (
      ['CANCELLED', 'NO_SHOW', 'DISPUTED', 'COMPLETED'].includes(statusStr)
    ) {
      throwVisitRecordLocked(
        'Ca khám đã hoàn tất hoặc bị khóa/hủy, không thể hoàn tất lại.',
      );
    }
    assertHomeVisitArrivalConfirmed(encounter);

    const pendingParticipants = (encounter.participants ?? []).filter(
      (p: any) => p.attendanceStatus === 'PLANNED',
    );
    if (pendingParticipants.length > 0) {
      const msg = `Còn ${pendingParticipants.length} thành viên chưa điểm danh (có mặt hoặc vắng).`;
      throw new BaseApiException({
        errorCode: EncounterRecordErrorCode.ATTENDANCE_PENDING,
        status: HttpStatus.BAD_REQUEST,
        message: msg,
        detail: msg,
        conditions: [
          {
            code: EncounterRecordErrorCode.ATTENDANCE_PENDING,
            condition:
              'Tất cả thành viên phải được điểm danh có mặt hoặc vắng trước khi hoàn tất ca khám',
            message: msg,
          },
        ],
      });
    }

    const presentUnfinalized = (encounter.participants ?? []).filter(
      (p: any) => p.attendanceStatus === 'PRESENT',
    );
    if (presentUnfinalized.length > 0) {
      const msg = `Còn ${presentUnfinalized.length} thành viên có mặt nhưng chưa khám và chốt hồ sơ.`;
      throw new BaseApiException({
        errorCode: EncounterRecordErrorCode.VISIT_RECORD_NOT_FINALIZED,
        status: HttpStatus.CONFLICT,
        message: msg,
        detail: msg,
        conditions: [
          {
            code: EncounterRecordErrorCode.VISIT_RECORD_NOT_FINALIZED,
            condition:
              'Mọi thành viên có mặt phải được khám và chốt hồ sơ trước khi hoàn tất ca khám',
            message: msg,
          },
        ],
      });
    }

    const examinedParticipants = (encounter.participants ?? []).filter(
      (p: any) => p.attendanceStatus === 'EXAMINED',
    );
    if (examinedParticipants.length === 0) {
      const msg =
        'Cần ít nhất 1 thành viên được khám và chốt hồ sơ trước khi hoàn tất ca khám.';
      throw new BaseApiException({
        errorCode: EncounterRecordErrorCode.VISIT_RECORD_NOT_FINALIZED,
        status: HttpStatus.CONFLICT,
        message: msg,
        detail: msg,
        conditions: [
          {
            code: EncounterRecordErrorCode.VISIT_RECORD_NOT_FINALIZED,
            condition: 'Phải có ít nhất 1 thành viên đã khám và chốt hồ sơ',
            message: msg,
          },
        ],
      });
    }
    const finalizedPatientIds = new Set(
      (encounter.clinicalEmrs ?? [])
        .filter((emr: any) => emr.isFinalized)
        .map((emr: any) => emr.patientId),
    );
    const missingFinalized = examinedParticipants.some(
      (p: any) => !finalizedPatientIds.has(p.patientId),
    );
    if (missingFinalized) {
      const msg = 'Vẫn còn thành viên tham gia khám chưa được chốt hồ sơ.';
      throw new BaseApiException({
        errorCode: EncounterRecordErrorCode.VISIT_RECORD_NOT_FINALIZED,
        status: HttpStatus.CONFLICT,
        message: msg,
        detail: msg,
        conditions: [
          {
            code: EncounterRecordErrorCode.VISIT_RECORD_NOT_FINALIZED,
            condition:
              'Tất cả thành viên đã khám phải có hồ sơ lâm sàng đã chốt',
            message: msg,
          },
        ],
      });
    }
  }

  async completeEncounter(
    actor: AuthenticatedUser,
    encounterId: string,
    dto: CompleteEncounterDto,
  ) {
    if (!['DOCTOR', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ bác sĩ phụ trách hoặc quản trị viên mới có thể hoàn tất ca khám.',
      );
    }
    return this.repository.transaction(async (session) => {
      const encounter = await session.findEncounter(encounterId);
      if (!encounter) throw new NotFoundException('Không tìm thấy ca khám.');
      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc || doc.id !== encounter.doctorId) {
          throw new ForbiddenException(
            'Bạn không phải bác sĩ phụ trách ca khám này.',
          );
        }
      }
      this.assertCompleteHomeVisitEligible(encounter);

      const now = new Date();
      const deadlines = computeHomeVisitDeadlines({
        scheduledDate: encounter.scheduledDate,
        scheduledTime: encounter.scheduledTime,
        slotWindow: encounter.slotWindow,
        cancelReason: encounter.cancelReason,
      });
      const overdue =
        isRecordOverdue(deadlines, now) ||
        Boolean((encounter as any).recordOverdueAt);
      const trimmedReason = dto?.lateCompletionReason?.trim() || '';
      if (overdue && !trimmedReason) {
        const msg = 'Vui lòng nhập lý do nộp hồ sơ trễ.';
        throw new BaseApiException({
          errorCode: EncounterRecordErrorCode.LATE_COMPLETION_REASON_REQUIRED,
          status: HttpStatus.BAD_REQUEST,
          message: msg,
          detail: msg,
          conditions: [
            {
              code: EncounterRecordErrorCode.LATE_COMPLETION_REASON_REQUIRED,
              condition:
                'Bắt buộc nhập lý do nộp hồ sơ trễ khi hoàn tất sau 23:59 ngày khám',
              message: msg,
            },
          ],
        });
      }

      const nextStatus = EncounterStatus.COMPLETED;

      const updateData: Record<string, unknown> = {
        doctorCompletedAt: now,
        encounterStatus: nextStatus,
        needsReschedule: false,
        rescheduleNotice: null,
      };
      if (overdue) {
        updateData.lateCompletionReason = trimmedReason;
        updateData.recordOverdueAt = (encounter as any).recordOverdueAt ?? now;
      }

      const updated = await session.updateEncounter(
        encounter.id,
        updateData as Prisma.EncounterUncheckedUpdateInput,
      );

      await session.createAuditLog(
        actor.id,
        'COMPLETE_HOME_VISIT_ENCOUNTER',
        encounter.id,
      );

      await session.createNotification({
        userId: encounter.contract.familyUnit.representativeUserId,
        title: 'Buổi khám đã hoàn tất',
        content:
          'Bác sĩ đã hoàn tất toàn bộ buổi khám và bệnh án. Bạn có thể xem lại sổ khám và gửi đánh giá bác sĩ.',
        type: 'ENCOUNTER_COMPLETED',
        referenceId: encounter.id,
      });

      return updated;
    });
  }

  async updateParticipantAttendance(
    actor: AuthenticatedUser,
    encounterId: string,
    patientId: string,
    dto: UpdateParticipantAttendanceDto,
  ) {
    if (!['DOCTOR', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ bác sĩ phụ trách hoặc quản trị viên mới có thể cập nhật trạng thái tham gia.',
      );
    }
    return this.repository.transaction(async (session) => {
      const encounter = await session.findEncounter(encounterId);
      if (!encounter) throw new NotFoundException('Không tìm thấy ca khám.');
      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc || doc.id !== encounter.doctorId) {
          throw new ForbiddenException(
            'Bạn không phải bác sĩ phụ trách ca khám này.',
          );
        }
      }
      if (
        ['DISPUTED', 'NO_SHOW', 'CANCELLED', 'COMPLETED'].includes(
          String(encounter.encounterStatus),
        )
      ) {
        throwVisitRecordLocked(
          'Ca khám đã kết thúc hoặc bị khóa, không thể đổi điểm danh.',
        );
      }
      assertHomeVisitArrivalConfirmed(encounter);
      if (typeof session.isPatientInContract === 'function') {
        const inContract = await session.isPatientInContract(
          patientId,
          encounter.contractId,
        );
        if (!inContract) {
          throw new BadRequestException(
            'Thành viên không thuộc danh sách đang theo dõi trong hợp đồng của ca khám này.',
          );
        }
      }
      const txForAttendance = (
        session as unknown as { tx?: Prisma.TransactionClient }
      ).tx;
      const existingParticipant = (encounter.participants ?? []).find(
        (p: any) => p.patientId === patientId,
      );
      if (txForAttendance?.contractMember?.findFirst) {
        const enrolled = await txForAttendance.contractMember.findFirst({
          where: {
            contractId: encounter.contractId,
            patientId,
          },
          select: { patientId: true },
        });
        if (!enrolled) {
          throw new NotFoundException(
            'Thành viên không thuộc phạm vi hợp đồng của buổi khám này.',
          );
        }
      } else {
        const contractMembers = (
          encounter.contract as {
            members?: Array<{ patientId?: string }>;
          }
        )?.members;
        if (
          Array.isArray(contractMembers) &&
          !contractMembers.some((m) => m.patientId === patientId)
        ) {
          throw new NotFoundException(
            'Thành viên không thuộc phạm vi hợp đồng của buổi khám này.',
          );
        }
      }
      const existingEmr = (encounter.clinicalEmrs ?? []).find(
        (emr: any) => emr.patientId === patientId,
      );
      if (
        existingEmr?.isFinalized ||
        existingParticipant?.attendanceStatus === 'EXAMINED'
      ) {
        const msg =
          'Thành viên đã chốt hồ sơ khám, không thể thay đổi trạng thái tham gia.';
        throw new BaseApiException({
          errorCode: EncounterRecordErrorCode.VISIT_RECORD_LOCKED,
          status: HttpStatus.CONFLICT,
          message: msg,
          detail: msg,
          conditions: [
            {
              code: EncounterRecordErrorCode.VISIT_RECORD_LOCKED,
              condition:
                'Thành viên chưa ở trạng thái đã khám (EXAMINED) và chưa chốt hồ sơ khám',
              message: msg,
            },
          ],
        });
      }
      if (typeof session.upsertParticipantAttendance !== 'function') {
        throw new BadRequestException(
          'Không hỗ trợ cập nhật trạng thái tham gia.',
        );
      }
      const absenceReason =
        dto.attendanceStatus === 'ABSENT'
          ? (dto.absenceReason?.trim() ?? null)
          : null;
      return session.upsertParticipantAttendance(
        encounterId,
        patientId,
        dto.attendanceStatus,
        absenceReason,
      );
    });
  }

  private async authorizeRescheduleEncounter(
    session: EncountersSession,
    actor: AuthenticatedUser,
    encounterId: string,
  ) {
    const encounter = await session.findEncounter(encounterId);
    if (!encounter) throw new NotFoundException('Không tìm thấy buổi khám');

    const canRescheduleConflictedRequested =
      encounter.encounterStatus === EncounterStatus.REQUESTED &&
      Boolean((encounter as { needsReschedule?: boolean }).needsReschedule);
    if (
      encounter.encounterStatus !== EncounterStatus.CONFIRMED &&
      !canRescheduleConflictedRequested
    ) {
      throw new BadRequestException(
        'Chỉ buổi khám đã được xác nhận mới có thể đổi lịch',
      );
    }

    if (
      actor.role === 'FAMILY_REP' &&
      encounter.contract.familyUnit.representativeUserId !== actor.id
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền đổi lịch buổi khám này',
      );
    }
    if (
      actor.role === 'FAMILY_REP' &&
      (encounter.contract as { contractStatus?: string })?.contractStatus ===
        'PENDING_ACTIVATION' &&
      !Boolean((encounter as { needsReschedule?: boolean }).needsReschedule)
    ) {
      throw new ConflictException(
        'Hợp đồng gia hạn chưa đến ngày có hiệu lực, không thể đổi lịch khám trừ khi cần dời lịch do thay đổi bác sĩ.',
      );
    }
    if (actor.role === 'DOCTOR') {
      const doc = await session.findDoctorByUserId(actor.id);
      if (!doc || doc.id !== encounter.doctorId) {
        throw new ForbiddenException(
          'Bạn không phải bác sĩ phụ trách buổi khám này',
        );
      }
    }
    if (actor.role === 'HEALTHCARE_FACILITY') {
      const fac = await session.findFacilityByUserId(actor.id);
      if (!fac || fac.id !== encounter.contract.facilityId) {
        throw new ForbiddenException(
          'Bạn không phải cơ sở y tế của buổi khám này',
        );
      }
      await this.assertFacilityHasOperationalB2bContract(session, fac.id);
    }

    return encounter;
  }

  private async assertFacilityHasOperationalB2bContract(
    session: EncountersSession,
    facilityId: string,
  ): Promise<void> {
    const hasContract =
      await session.hasOperationalStaffingContract(facilityId);
    if (!hasContract) {
      throw new BaseApiException({
        errorCode: AuthErrorCode.AUTH_FORBIDDEN,
        status: HttpStatus.FORBIDDEN,
        message:
          'Cơ sở y tế chưa có hợp đồng B2B hiệu lực để truy cập phân hệ lịch khám.',
      });
    }
  }

  private async validateRescheduleWindowAndContract(
    session: EncountersSession,
    actorId: string,
    encounter: any,
    dto: RequestRescheduleDto,
    now: Date,
  ) {
    // BR-1: Báo trước ít nhất 1 ngày (trước 20:00 tối hôm trước ngày khám cũ theo giờ VN UTC+7).
    // Miễn trừ hạn 20:00 đối với ngày khám cũ khi lịch đang gắn cờ needsReschedule=true
    // do xung đột khung giờ phát sinh từ bàn giao bác sĩ thay thế bất khả kháng.
    const isForcedReplacementReschedule = Boolean(
      (encounter as { needsReschedule?: boolean }).needsReschedule,
    );
    const deadlineUtc = new Date(
      Date.UTC(
        encounter.scheduledDate.getUTCFullYear(),
        encounter.scheduledDate.getUTCMonth(),
        encounter.scheduledDate.getUTCDate() - 1,
        13, // 20:00 UTC+7 = 13:00 UTC
        0,
        0,
        0,
      ),
    );

    if (
      !isForcedReplacementReschedule &&
      now.getTime() > deadlineUtc.getTime()
    ) {
      throw new BadRequestException(
        'Yêu cầu đổi lịch phải được gửi trước 20:00 tối hôm trước ngày khám cũ.',
      );
    }

    const proposedDate = parseDateOnly(dto.proposedDate);
    const proposedTime = parseTimeToDate(dto.proposedTime);

    // BR-1 áp dụng cho cả ngày mới: Không cho chọn quá khứ, không cho chọn hôm nay, và sau 20:00 không cho chọn ngày mai
    const proposedDeadlineUtc = new Date(
      Date.UTC(
        proposedDate.getUTCFullYear(),
        proposedDate.getUTCMonth(),
        proposedDate.getUTCDate() - 1,
        13, // 20:00 UTC+7 = 13:00 UTC
        0,
        0,
        0,
      ),
    );
    if (now.getTime() > proposedDeadlineUtc.getTime()) {
      throw new BadRequestException(
        'Không thể đổi lịch vào ngày hôm nay hoặc quá khứ (ngày mới phải đặt trước 20:00 tối hôm trước).',
      );
    }
    const dayOff = isDayOffDate(proposedDate);
    if (dayOff.isDayOff) {
      throw new BadRequestException(
        dayOff.reason || 'Ngày đã chọn là ngày nghỉ',
      );
    }

    const contractStart = encounter.contract?.startDate
      ? new Date(
          Date.UTC(
            encounter.contract.startDate.getUTCFullYear(),
            encounter.contract.startDate.getUTCMonth(),
            encounter.contract.startDate.getUTCDate(),
            0,
            0,
            0,
            0,
          ),
        )
      : null;
    const contractEndSource = encounter.contract
      ? effectiveContractEnd(encounter.contract)
      : null;
    const contractEnd = contractEndSource
      ? new Date(
          Date.UTC(
            contractEndSource.getUTCFullYear(),
            contractEndSource.getUTCMonth(),
            contractEndSource.getUTCDate(),
            0,
            0,
            0,
            0,
          ),
        )
      : null;

    if (contractStart && proposedDate.getTime() < contractStart.getTime()) {
      throw new BadRequestException(
        'Ngày đề xuất đổi lịch nằm trước ngày bắt đầu hiệu lực của hợp đồng.',
      );
    }
    if (contractEnd && proposedDate.getTime() >= contractEnd.getTime()) {
      throw new BadRequestException(
        'Ngày đề xuất đổi lịch vượt quá thời hạn hiệu lực của gói chăm sóc.',
      );
    }

    return { proposedDate, proposedTime };
  }

  private async assertRescheduleSlotAvailable(
    session: EncountersSession,
    tx: Prisma.TransactionClient | undefined,
    encounter: any,
    dto: RequestRescheduleDto,
    proposedDate: Date,
    proposedTime: Date,
  ) {
    const targetSlot = mapTimeToSlotWindow(proposedTime);
    if (tx && this.slotLedger) {
      const occupied = await this.slotLedger.listOccupied(
        tx,
        encounter.doctorId,
        dto.proposedDate,
        dto.proposedDate,
        { excludeContractId: encounter.contractId },
      );
      if (occupied.some((s) => s.slotWindow === targetSlot)) {
        throw new ConflictException({
          code: 'SLOT_TAKEN',
          message: 'Ca này vừa có người đặt, vui lòng chọn ca khác',
          date: dto.proposedDate,
          slotWindow: targetSlot,
        });
      }
    }

    if (
      tx &&
      this.slotLedger &&
      typeof this.slotLedger.listContractBusyDates === 'function'
    ) {
      const contractBusyDates = await this.slotLedger.listContractBusyDates(
        tx,
        encounter.contractId,
        dto.proposedDate,
        dto.proposedDate,
        { excludeEncounterId: encounter.id },
      );
      if (contractBusyDates.includes(dto.proposedDate)) {
        throw new ConflictException(
          'Hợp đồng chăm sóc này đã có 1 lượt khám khác trong ngày này (quy tắc tối đa 1 lượt/ngày/hợp đồng)',
        );
      }
    }

    const isHomeVisit = encounter.encounterType === EncounterType.HOME_VISIT;
    if (tx) {
      // BR-2 (Soft-lock) & BR-5 (Cho phép đổi khung trong cùng 1 ngày bằng cách loại trừ encounter.id)
      const [dayEncounters, pendingSoftLocks] = await Promise.all([
        tx.encounter.findMany({
          where: {
            doctorId: encounter.doctorId,
            scheduledDate: proposedDate,
            id: { not: encounter.id },
            encounterStatus: {
              in: [
                EncounterStatus.REQUESTED,
                EncounterStatus.CONFIRMED,
                EncounterStatus.ON_THE_WAY,
                EncounterStatus.ARRIVED,
                EncounterStatus.IN_PROGRESS,
              ],
            },
          },
          select: {
            contractId: true,
            encounterType: true,
            scheduledTime: true,
            contract: { select: { familyId: true } },
          },
        }),
        tx.encounterRescheduleRequest.findMany({
          where: {
            status: 'PENDING',
            proposedDate,
            encounter: {
              doctorId: encounter.doctorId,
              id: { not: encounter.id },
            },
          },
          select: {
            proposedTime: true,
            encounter: { select: { encounterType: true } },
          },
        }),
      ]);

      // Kiểm tra trùng ngày theo từng hợp đồng (contractId), không chặn 2 hợp đồng độc lập cùng tài khoản khám cùng ngày.
      const sameContractDayConflict = dayEncounters.some(
        (e) => e.contractId === encounter.contractId,
      );
      if (sameContractDayConflict) {
        throw new ConflictException(
          'Hợp đồng chăm sóc này đã có 1 lượt khám khác trong ngày này (quy tắc tối đa 1 lượt/ngày/hợp đồng)',
        );
      }

      const softLockConflict = pendingSoftLocks.some(
        (r) => mapTimeToSlotWindow(r.proposedTime) === targetSlot,
      );
      if (softLockConflict) {
        throw new ConflictException({
          code: 'SLOT_TAKEN',
          message:
            'Khung giờ này đang được tạm giữ chờ xác nhận đổi lịch, vui lòng chọn ca khác',
          date: dto.proposedDate,
          slotWindow: targetSlot,
        });
      }

      if (isHomeVisit && !this.slotLedger) {
        const combinedSlots: SlotEncounterSummary[] = [
          ...dayEncounters.map((e) => ({
            encounterType: e.encounterType,
            scheduledTime: e.scheduledTime,
          })),
        ];

        const slotCheck = evaluateSlotWindowAvailability(
          targetSlot,
          combinedSlots,
        );
        if (!slotCheck.available) {
          throw new ConflictException(
            slotCheck.reason ||
              'Khung giờ này Bác sĩ đã kín hoặc đang được tạm giữ chờ xác nhận',
          );
        }
      }
    } else if (!this.slotLedger) {
      const conflict = await this.checkEncounterSlotConflict(
        session,
        encounter.doctorId,
        proposedDate,
        proposedTime,
        encounter.id,
      );
      if (conflict.hasConflict) {
        throw new ConflictException(conflict.reason);
      }
    }
  }

  private formatVnDateShort(dateOrIso: Date | string): string {
    const iso =
      dateOrIso instanceof Date
        ? dateOrIso.toISOString().slice(0, 10)
        : String(dateOrIso).slice(0, 10);
    return iso.split('-').reverse().join('/');
  }

  private formatEncounterNotifContext(
    contract: any,
    isTelehealth?: boolean,
  ): string {
    const groupName = contract?.careGroupName?.trim();
    const repName = contract?.familyUnit?.representativeUser?.fullName?.trim();
    const code = contract?.contractNumber?.trim();
    const party = groupName || repName;
    const partyPart =
      party && code ? `${party} · #${code}` : party || (code ? `#${code}` : '');
    const tags: string[] = [];
    if (partyPart) tags.push(`[${partyPart}]`);
    if (typeof isTelehealth === 'boolean') {
      tags.push(isTelehealth ? '[Tư vấn Video]' : '[Khám tại nhà]');
    }
    return tags.length > 0 ? `${tags.join(' ')} ` : '';
  }

  private formatRescheduleSlotLabel(
    isTelehealth: boolean,
    dateStr: string,
    timeStr: string,
  ): string {
    const vnDate = this.formatVnDateShort(dateStr);
    if (isTelehealth) {
      return `lúc ${timeStr.slice(0, 5)} ngày ${vnDate}`;
    }
    const windowText = formatSlotWindowLabel(
      mapTimeToSlotWindow(timeStr),
    );
    return `${windowText} ngày ${vnDate}`;
  }

  private buildRescheduleRequestNotifications(
    encounter: any,
    dto: RequestRescheduleDto,
    requestedByRole: 'DOCTOR' | 'HEALTHCARE_FACILITY' | 'FAMILY_REP',
    isTelehealth: boolean,
  ): Prisma.NotificationUncheckedCreateInput[] {
    const targetSlotText = this.formatRescheduleSlotLabel(
      isTelehealth,
      dto.proposedDate,
      dto.proposedTime,
    );
    const ctxTag = this.formatEncounterNotifContext(
      encounter.contract,
      isTelehealth,
    );
    const notifications: Prisma.NotificationUncheckedCreateInput[] = [];
    if (requestedByRole === 'FAMILY_REP') {
      if (encounter.doctor.user?.id) {
        notifications.push({
          userId: encounter.doctor.user.id,
          title: 'Gia đình yêu cầu đổi lịch khám',
          content: `${ctxTag}Gia đình đề xuất đổi sang ${targetSlotText}. Lý do: ${dto.rescheduleReason}`,
          type: 'ENCOUNTER_RESCHEDULE_REQUESTED',
          referenceId: encounter.id,
        });
      }
    } else {
      notifications.push({
        userId: encounter.contract.familyUnit.representativeUserId,
        title:
          requestedByRole === 'HEALTHCARE_FACILITY'
            ? 'Cơ sở y tế đề xuất đổi lịch khám'
            : 'Bác sĩ yêu cầu đổi lịch khám',
        content: `${ctxTag}${requestedByRole === 'HEALTHCARE_FACILITY' ? 'Cơ sở y tế' : 'Bác sĩ'} đề xuất đổi sang ${targetSlotText}. Lý do: ${dto.rescheduleReason}`,
        type: 'ENCOUNTER_RESCHEDULE_REQUESTED',
        referenceId: encounter.id,
      });
    }

    if (
      !isTelehealth &&
      requestedByRole !== 'HEALTHCARE_FACILITY' &&
      encounter.contract.facility.user?.id
    ) {
      notifications.push({
        userId: encounter.contract.facility.user.id,
        title: 'Thông báo đồng bộ: Có yêu cầu đổi lịch khám mới',
        content: `${ctxTag}${requestedByRole === 'FAMILY_REP' ? 'Gia đình' : 'Bác sĩ'} vừa đề xuất đổi lịch khám sang ${targetSlotText} (đang chờ bên còn lại xác nhận).`,
        type: 'ENCOUNTER_RESCHEDULE_REQUESTED',
        referenceId: encounter.id,
      });
    }

    return notifications;
  }

  async requestReschedule(
    actor: AuthenticatedUser,
    encounterId: string,
    dto: RequestRescheduleDto,
  ) {
    if (
      !['FAMILY_REP', 'DOCTOR', 'HEALTHCARE_FACILITY', 'ADMIN'].includes(
        actor.role,
      )
    ) {
      throw new ForbiddenException(
        'Chỉ người đại diện gia đình, bác sĩ phụ trách, cơ sở y tế hoặc Quản trị viên mới được yêu cầu đổi lịch',
      );
    }

    return this.runNotifiedTransaction(async (session) => {
      const encounter = await this.authorizeRescheduleEncounter(
        session,
        actor,
        encounterId,
      );

      const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
      if (tx) {
        await this.expireStaleRescheduleRequests(tx);
        if (
          typeof (tx as { $executeRaw?: unknown }).$executeRaw === 'function'
        ) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${encounter.doctorId}))`;
        }
      }

      // Giới hạn đổi lịch đã duyệt: Gia đình tối đa 3 lần, Bác sĩ tối đa 2 lần (miễn nếu cần dời do bàn giao bác sĩ)
      const isForcedReplacement = Boolean(
        (encounter as { needsReschedule?: boolean }).needsReschedule,
      );
      if (
        !isForcedReplacement &&
        (actor.role === 'FAMILY_REP' || actor.role === 'DOCTOR')
      ) {
        const usage =
          typeof tx?.encounterRescheduleRequest?.count === 'function'
            ? {
                familyUsed: await tx.encounterRescheduleRequest.count({
                  where: {
                    encounterId,
                    status: 'APPROVED',
                    requestedByRole: 'FAMILY_REP',
                  },
                }),
                doctorUsed: await tx.encounterRescheduleRequest.count({
                  where: {
                    encounterId,
                    status: 'APPROVED',
                    requestedByRole: 'DOCTOR',
                  },
                }),
              }
            : computeRescheduleUsage(
                (
                  encounter as {
                    rescheduleRequests?: Array<{
                      requestedByRole?: string | null;
                      status?: string | null;
                    }>;
                  }
                ).rescheduleRequests,
              );

        if (
          actor.role === 'FAMILY_REP' &&
          usage.familyUsed >= FAMILY_RESCHEDULE_LIMIT
        ) {
          throw new ConflictException(
            `Gia đình đã sử dụng hết lượt đổi lịch cho buổi khám này (tối đa ${FAMILY_RESCHEDULE_LIMIT} lần).`,
          );
        }
        if (actor.role === 'DOCTOR' && usage.doctorUsed >= DOCTOR_RESCHEDULE_LIMIT) {
          throw new ConflictException(
            `Bác sĩ đã sử dụng hết lượt đổi lịch cho ca khám này (tối đa ${DOCTOR_RESCHEDULE_LIMIT} lần).`,
          );
        }
      }

      const existingPending =
        await session.findPendingRescheduleRequestByEncounter(encounterId);
      if (existingPending) {
        throw new ConflictException(
          'Buổi khám này đang có 1 yêu cầu đổi lịch chờ phản hồi',
        );
      }

      const now = new Date();
      const { proposedDate, proposedTime } =
        await this.validateRescheduleWindowAndContract(
          session,
          actor.id,
          encounter,
          dto,
          now,
        );

      await this.assertRescheduleSlotAvailable(
        session,
        tx,
        encounter,
        dto,
        proposedDate,
        proposedTime,
      );

      const isTelehealth = encounter.encounterType === EncounterType.TELEHEALTH;
      const requestedByRole =
        actor.role === 'DOCTOR'
          ? 'DOCTOR'
          : actor.role === 'HEALTHCARE_FACILITY'
            ? 'HEALTHCARE_FACILITY'
            : 'FAMILY_REP';
      const request = await session.createRescheduleRequest({
        encounterId: encounter.id,
        requestedByRole,
        requestedByUserId: actor.id,
        proposedDate,
        proposedTime,
        reason: dto.rescheduleReason,
        familyDecision:
          requestedByRole === 'FAMILY_REP'
            ? RescheduleDecision.APPROVED
            : RescheduleDecision.PENDING,
        familyDecidedBy: requestedByRole === 'FAMILY_REP' ? actor.id : null,
        familyDecidedAt: requestedByRole === 'FAMILY_REP' ? now : null,
        doctorDecision:
          requestedByRole === 'DOCTOR' ||
          requestedByRole === 'HEALTHCARE_FACILITY'
            ? RescheduleDecision.APPROVED
            : RescheduleDecision.PENDING,
        doctorDecidedBy:
          requestedByRole === 'DOCTOR' ||
          requestedByRole === 'HEALTHCARE_FACILITY'
            ? actor.id
            : null,
        doctorDecidedAt:
          requestedByRole === 'DOCTOR' ||
          requestedByRole === 'HEALTHCARE_FACILITY'
            ? now
            : null,
        facilityDecision:
          requestedByRole === 'HEALTHCARE_FACILITY' || isTelehealth
            ? RescheduleDecision.APPROVED
            : RescheduleDecision.PENDING,
        facilityDecidedBy:
          requestedByRole === 'HEALTHCARE_FACILITY' ? actor.id : null,
        facilityDecidedAt:
          requestedByRole === 'HEALTHCARE_FACILITY' || isTelehealth
            ? now
            : null,
        status: 'PENDING',
      });

      await session.createAuditLog(actor.id, 'REQUEST_RESCHEDULE', request.id);

      const notifications = this.buildRescheduleRequestNotifications(
        encounter,
        dto,
        requestedByRole,
        isTelehealth,
      );
      await session.createNotifications(notifications);
      return request;
    });
  }

  private buildRescheduleDecisionPatch(
    actor: AuthenticatedUser,
    request: any,
    dto: DecideRescheduleRequestDto,
    now: Date,
    resolvedNote?: string | null,
  ): Prisma.EncounterRescheduleRequestUncheckedUpdateInput {
    const decisionEnum =
      dto.decision === 'APPROVE'
        ? RescheduleDecision.APPROVED
        : RescheduleDecision.REJECTED;
    const noteValue =
      resolvedNote ??
      (dto.note ?? dto.rejectionReason)?.trim() ??
      null;
    const updateData: Prisma.EncounterRescheduleRequestUncheckedUpdateInput = {};

    if (actor.role === 'FAMILY_REP') {
      if (request.familyDecision !== RescheduleDecision.PENDING) {
        throw new ConflictException('Quyết định của gia đình đã được ghi nhận');
      }
      updateData.familyDecision = decisionEnum;
      updateData.familyDecidedBy = actor.id;
      updateData.familyDecidedAt = now;
      updateData.familyNote = noteValue;
    } else if (actor.role === 'DOCTOR') {
      if (request.doctorDecision !== RescheduleDecision.PENDING) {
        throw new ConflictException('Quyết định của bác sĩ đã được ghi nhận');
      }
      updateData.doctorDecision = decisionEnum;
      updateData.doctorDecidedBy = actor.id;
      updateData.doctorDecidedAt = now;
      updateData.doctorNote = noteValue;
    } else {
      // ADMIN override: resolve pending side(s)
      if (request.familyDecision === RescheduleDecision.PENDING) {
        updateData.familyDecision = decisionEnum;
        updateData.familyDecidedBy = actor.id;
        updateData.familyDecidedAt = now;
        updateData.familyNote = noteValue;
      }
      if (request.doctorDecision === RescheduleDecision.PENDING) {
        updateData.doctorDecision = decisionEnum;
        updateData.doctorDecidedBy = actor.id;
        updateData.doctorDecidedAt = now;
        updateData.doctorNote = noteValue;
      }
    }
    return updateData;
  }

  private async rejectRescheduleRequest(
    session: EncountersSession,
    actorId: string,
    encounter: any,
    requestId: string,
    updateData: Prisma.EncounterRescheduleRequestUncheckedUpdateInput,
    now: Date,
    rejectReason?: string | null,
  ) {
    updateData.status = 'REJECTED';
    updateData.resolvedAt = now;
    const rejected = await session.updateRescheduleRequest(
      requestId,
      updateData,
    );
    await session.createAuditLog(
      actorId,
      'REJECT_RESCHEDULE_REQUEST',
      requestId,
    );

    const isTelehealth = encounter.encounterType === EncounterType.TELEHEALTH;
    const rejectTag = this.formatEncounterNotifContext(
      encounter.contract,
      isTelehealth,
    );
    const reasonSuffix = rejectReason?.trim()
      ? ` Lý do: ${rejectReason.trim()}.`
      : '';
    const notifications: Prisma.NotificationUncheckedCreateInput[] = [];
    const familyRepUserId = encounter.contract.familyUnit.representativeUserId;
    if (familyRepUserId && familyRepUserId !== actorId) {
      notifications.push({
        userId: familyRepUserId,
        title: 'Yêu cầu đổi lịch đã bị từ chối',
        content: `${rejectTag}Yêu cầu đổi lịch không được chấp thuận.${reasonSuffix} Lịch khám cũ vẫn được giữ nguyên.`,
        type: 'ENCOUNTER_RESCHEDULE_REJECTED',
        referenceId: encounter.id,
      });
    }
    if (encounter.doctor.user?.id && encounter.doctor.user.id !== actorId) {
      notifications.push({
        userId: encounter.doctor.user.id,
        title: 'Yêu cầu đổi lịch đã bị từ chối',
        content: `${rejectTag}Yêu cầu đổi lịch không được chấp thuận.${reasonSuffix} Lịch khám cũ vẫn được giữ nguyên.`,
        type: 'ENCOUNTER_RESCHEDULE_REJECTED',
        referenceId: encounter.id,
      });
    }
    if (
      !isTelehealth &&
      encounter.contract.facility.user?.id &&
      encounter.contract.facility.user.id !== actorId
    ) {
      notifications.push({
        userId: encounter.contract.facility.user.id,
        title: 'Thông báo đồng bộ: Yêu cầu đổi lịch bị từ chối',
        content: `${rejectTag}Yêu cầu đổi lịch khám của ${encounter.doctor.doctorName} không được chấp thuận.${reasonSuffix} Lịch khám cũ vẫn được giữ nguyên.`,
        type: 'ENCOUNTER_RESCHEDULE_REJECTED',
        referenceId: encounter.id,
      });
    }
    if (notifications.length > 0) {
      await session.createNotifications(notifications);
    }
    return rejected;
  }

  async decideRescheduleRequest(
    actor: AuthenticatedUser,
    encounterId: string,
    requestId: string,
    dto: DecideRescheduleRequestDto,
  ) {
    if (actor.role === 'HEALTHCARE_FACILITY') {
      throw new ForbiddenException(
        'Việc quyết định đổi lịch do bác sĩ và gia đình trực tiếp thực hiện; cơ sở y tế chỉ theo dõi các cập nhật đồng bộ.',
      );
    }
    if (!['FAMILY_REP', 'DOCTOR', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Bạn không có quyền xem xét yêu cầu đổi lịch',
      );
    }
    const rejectReason =
      dto.decision === 'REJECT'
        ? this.normalizeRequiredReason(
            dto.note ?? dto.rejectionReason,
            'Vui lòng nhập lý do từ chối yêu cầu đổi lịch (tối thiểu 3 ký tự)',
          )
        : dto.note?.trim() || null;

    return this.runNotifiedTransaction(async (session) => {
      if (actor.role === 'HEALTHCARE_FACILITY') {
        const fac = await session.findFacilityByUserId(actor.id);
        if (!fac) {
          throw new NotFoundException('Không tìm thấy hồ sơ cơ sở y tế');
        }
        await this.assertFacilityHasOperationalB2bContract(session, fac.id);
      }
      const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
      if (tx) {
        await this.expireStaleRescheduleRequests(tx);
      }

      const encounter = await session.findEncounter(encounterId);
      if (!encounter) throw new NotFoundException('Không tìm thấy buổi khám');

      const request = await session.findRescheduleRequestById(requestId);
      if (!request || request.encounterId !== encounterId) {
        throw new NotFoundException('Không tìm thấy yêu cầu đổi lịch');
      }
      if (request.status !== 'PENDING') {
        throw new ConflictException(
          'Yêu cầu đổi lịch đã được xử lý hoặc đã tự động hết hạn sau 24 giờ',
        );
      }

      if (
        actor.role === 'FAMILY_REP' &&
        encounter.contract.familyUnit.representativeUserId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền quyết định yêu cầu đổi lịch này',
        );
      }
      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc || doc.id !== encounter.doctorId) {
          throw new ForbiddenException(
            'Bạn không phải bác sĩ phụ trách buổi khám này',
          );
        }
      }

      const now = new Date();
      const updateData = this.buildRescheduleDecisionPatch(
        actor,
        request,
        dto,
        now,
        rejectReason,
      );

      if (dto.decision === 'REJECT') {
        return this.rejectRescheduleRequest(
          session,
          actor.id,
          encounter,
          request.id,
          updateData,
          now,
          rejectReason,
        );
      }

      const nextFamily =
        (updateData.familyDecision as RescheduleDecision | undefined) ??
        request.familyDecision;
      const nextDoctor =
        (updateData.doctorDecision as RescheduleDecision | undefined) ??
        request.doctorDecision;

      const bilateralApproved =
        nextFamily === RescheduleDecision.APPROVED &&
        nextDoctor === RescheduleDecision.APPROVED;

      if (!bilateralApproved) {
        const partial = await session.updateRescheduleRequest(
          request.id,
          updateData,
        );
        await session.createAuditLog(
          actor.id,
          'PARTIAL_APPROVE_RESCHEDULE',
          request.id,
        );
        return partial;
      }

      const targetSlotWindow = mapTimeToSlotWindow(request.proposedTime);
      if (tx && this.slotLedger) {
        await this.slotLedger.move(tx, encounter.id, {
          date: request.proposedDate.toISOString().slice(0, 10),
          slotWindow: targetSlotWindow,
        });
      } else {
        // Both Family & Doctor agreed -> Verify slot is still free on platform
        const conflict = await this.checkEncounterSlotConflict(
          session,
          encounter.doctorId,
          request.proposedDate,
          request.proposedTime,
          encounter.id,
        );
        if (conflict.hasConflict) {
          throw new ConflictException(conflict.reason);
        }
      }

      await session.updateEncounter(encounter.id, {
        scheduledDate: request.proposedDate,
        scheduledTime: request.proposedTime,
        slotWindow: targetSlotWindow,
        rescheduleCount: { increment: 1 },
        needsReschedule: false,
        rescheduleNotice: null,
        reminder24hSentAt: null,
        reminder2hSentAt: null,
        reminder30mOverdueSentAt: null,
      });

      updateData.facilityDecision = RescheduleDecision.APPROVED;
      updateData.status = 'APPROVED';
      updateData.resolvedAt = now;
      const approved = await session.updateRescheduleRequest(
        request.id,
        updateData,
      );
      await session.createAuditLog(
        actor.id,
        'APPROVE_RESCHEDULE_REQUEST',
        request.id,
      );

      const newDateStr = request.proposedDate.toISOString().slice(0, 10);
      const newTimeStr = request.proposedTime.toISOString().slice(11, 16);
      const isTelehealth = encounter.encounterType === EncounterType.TELEHEALTH;
      const newSlotText = this.formatRescheduleSlotLabel(
        isTelehealth,
        newDateStr,
        newTimeStr,
      );
      const approvedTag = this.formatEncounterNotifContext(
        encounter.contract,
        isTelehealth,
      );
      const notifications: Prisma.NotificationUncheckedCreateInput[] = [];
      const familyRepUserId = encounter.contract.familyUnit.representativeUserId;
      if (familyRepUserId && familyRepUserId !== actor.id) {
        notifications.push({
          userId: familyRepUserId,
          title: 'Đổi lịch khám thành công',
          content: `${approvedTag}Lịch khám đã được cập nhật sang ${newSlotText}.`,
          type: 'ENCOUNTER_RESCHEDULE_APPROVED',
          referenceId: encounter.id,
        });
      }
      if (encounter.doctor.user?.id && encounter.doctor.user.id !== actor.id) {
        notifications.push({
          userId: encounter.doctor.user.id,
          title: 'Đổi lịch khám thành công',
          content: `${approvedTag}Lịch khám đã được cập nhật sang ${newSlotText}.`,
          type: 'ENCOUNTER_RESCHEDULE_APPROVED',
          referenceId: encounter.id,
        });
      }
      if (
        !isTelehealth &&
        encounter.contract.facility.user?.id &&
        encounter.contract.facility.user.id !== actor.id
      ) {
        notifications.push({
          userId: encounter.contract.facility.user.id,
          title: 'Đồng bộ lịch khám: Đã đổi giờ thành công',
          content: `${approvedTag}Lịch khám của ${encounter.doctor.doctorName} đã được Gia đình và Bác sĩ thống nhất chuyển sang ${newSlotText}.`,
          type: 'ENCOUNTER_RESCHEDULE_APPROVED',
          referenceId: encounter.id,
        });
      }
      if (notifications.length > 0) {
        await session.createNotifications(notifications);
      }
      return approved;
    });
  }

  private async resolveContractScopeFilter(
    session: EncountersSession,
    actor: AuthenticatedUser,
    contractId?: string,
    includeChildRenewals?: boolean,
  ): Promise<string | { in: string[] } | undefined> {
    if (!contractId) return undefined;
    if (!includeChildRenewals) return contractId;
    const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
    const children =
      (await tx?.medicalContract?.findMany?.({
        where: {
          upgradedFromId: contractId,
          contractStatus: 'PENDING_ACTIVATION',
          ...(actor.role === 'FAMILY_REP'
            ? { familyUnit: { representativeUserId: actor.id } }
            : {}),
        },
        select: { id: true },
      })) ?? [];
    if (children.length === 0) return contractId;
    return { in: [contractId, ...children.map((c) => c.id)] };
  }

  async getPendingRescheduleRequests(
    actor: AuthenticatedUser,
    contractId?: string,
    includeChildRenewals?: boolean,
  ) {
    return this.repository.transaction(async (session) => {
      if (actor.role === 'HEALTHCARE_FACILITY') {
        const fac = await session.findFacilityByUserId(actor.id);
        if (!fac) {
          throw new NotFoundException('Không tìm thấy hồ sơ cơ sở y tế');
        }
        await this.assertFacilityHasOperationalB2bContract(session, fac.id);
      }
      const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
      if (tx) {
        await this.expireStaleRescheduleRequests(tx);
      }
      const scopedContractId = await this.resolveContractScopeFilter(
        session,
        actor,
        contractId,
        includeChildRenewals,
      );
      const contractFilter = scopedContractId
        ? { contractId: scopedContractId }
        : {};
      if (actor.role === 'FAMILY_REP') {
        return session.findPendingRescheduleRequests({
          encounter: {
            contract: { familyUnit: { representativeUserId: actor.id } },
            ...contractFilter,
          },
        });
      }
      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc) throw new NotFoundException('Không tìm thấy hồ sơ bác sĩ');
        return session.findPendingRescheduleRequests({
          encounter: { doctorId: doc.id, ...contractFilter },
        });
      }
      if (actor.role === 'HEALTHCARE_FACILITY') {
        const fac = await session.findFacilityByUserId(actor.id);
        if (!fac) throw new NotFoundException('Không tìm thấy hồ sơ cơ sở y tế');
        await this.assertFacilityHasOperationalB2bContract(session, fac.id);
        return session.findPendingRescheduleRequests({
          encounter: {
            contract: { facilityId: fac.id },
            ...contractFilter,
          },
        });
      }
      return session.findPendingRescheduleRequests(
        scopedContractId ? { encounter: { contractId: scopedContractId } } : {},
      );
    });
  }

  async getDoctorTimetable(
    actor: AuthenticatedUser,
    query: ListEncountersQueryDto,
  ) {
    if (!['DOCTOR', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ bác sĩ hoặc Quản trị viên mới được xem lịch làm việc của bác sĩ',
      );
    }

    return this.repository.transaction(async (session) => {
      let doctorId: string | undefined;
      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc) throw new NotFoundException('Không tìm thấy hồ sơ bác sĩ');
        doctorId = doc.id;
      }

      const where: Prisma.EncounterWhereInput = {
        ...(doctorId ? { doctorId } : {}),
        ...(query.contractId ? { contractId: query.contractId } : {}),
        ...(query.status ? { encounterStatus: query.status } : {}),
        ...(query.category ? { category: query.category } : {}),
        ...(query.encounterType ? { encounterType: query.encounterType } : {}),
        ...(query.fromDate || query.toDate
          ? {
              scheduledDate: {
                ...(query.fromDate
                  ? { gte: parseDateOnly(query.fromDate) }
                  : {}),
                ...(query.toDate ? { lte: parseDateOnly(query.toDate) } : {}),
              },
            }
          : {}),
      };

      const skip = ((query.page ?? 1) - 1) * (query.pageSize ?? 20);
      const take = query.pageSize ?? 20;

      const [items, total] = await session.findEncounters(where, skip, take);
      return {
        data: items.map(enrichEncounterWithScheduleMeta),
        pagination: {
          page: query.page ?? 1,
          pageSize: query.pageSize ?? 20,
          totalItems: total,
          totalPages: Math.ceil(total / (query.pageSize ?? 20)),
        },
      };
    });
  }

  async getFamilyTimetable(
    actor: AuthenticatedUser,
    query: ListEncountersQueryDto,
  ) {
    if (!['FAMILY_REP', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ người đại diện gia đình hoặc Quản trị viên mới được xem lịch của gia đình',
      );
    }

    return this.repository.transaction(async (session) => {
      const scopedContractId = await this.resolveContractScopeFilter(
        session,
        actor,
        query.contractId,
        query.includeChildRenewals,
      );
      const where: Prisma.EncounterWhereInput = {
        ...(actor.role === 'FAMILY_REP'
          ? { contract: { familyUnit: { representativeUserId: actor.id } } }
          : {}),
        ...(scopedContractId ? { contractId: scopedContractId } : {}),
        ...(query.status ? { encounterStatus: query.status } : {}),
        ...(query.category ? { category: query.category } : {}),
        ...(query.encounterType ? { encounterType: query.encounterType } : {}),
        ...(query.fromDate || query.toDate
          ? {
              scheduledDate: {
                ...(query.fromDate
                  ? { gte: parseDateOnly(query.fromDate) }
                  : {}),
                ...(query.toDate ? { lte: parseDateOnly(query.toDate) } : {}),
              },
            }
          : {}),
      };

      const skip = ((query.page ?? 1) - 1) * (query.pageSize ?? 20);
      const take = query.pageSize ?? 20;

      const [items, total] = await session.findEncounters(where, skip, take, {
        includeDoctorReview: true,
      });
      return {
        data: items.map(enrichEncounterWithScheduleMeta),
        pagination: {
          page: query.page ?? 1,
          pageSize: query.pageSize ?? 20,
          totalItems: total,
          totalPages: Math.ceil(total / (query.pageSize ?? 20)),
        },
      };
    });
  }

  async getFacilityScheduleBoard(
    actor: AuthenticatedUser,
    fromDate?: string,
    toDate?: string,
    requestedFacilityId?: string,
    requestedEncounterType?: string,
  ) {
    if (!['HEALTHCARE_FACILITY', 'ADMIN'].includes(actor.role)) {
      const msg =
        'Chỉ Cơ sở y tế hoặc Quản trị viên được xem bảng điều phối ca khám.';
      throw new BaseApiException({
        errorCode: AuthErrorCode.AUTH_FORBIDDEN,
        status: HttpStatus.FORBIDDEN,
        message: msg,
      });
    }
    const normalizedFacilityId = requestedFacilityId?.trim() || undefined;
    // Admin được lọc theo một CSYT; bỏ trống (hoặc chuỗi trắng) thì xem toàn bộ nền tảng.
    if (
      actor.role === 'ADMIN' &&
      normalizedFacilityId !== undefined &&
      !UUID_V4_PATTERN.test(normalizedFacilityId)
    ) {
      const msg = 'Mã cơ sở y tế (facilityId) không đúng định dạng UUID.';
      throw new BaseApiException({
        errorCode: ValidationErrorCode.INVALID_UUID_FORMAT,
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        message: msg,
        invalidParams: [
          {
            field: 'facilityId',
            issue: ValidationIssue.INVALID_FORMAT,
            message: msg,
          },
        ],
      });
    }

    return this.repository.transaction(async (session) => {
      let facilityId: string | undefined;
      if (actor.role === 'HEALTHCARE_FACILITY') {
        // CSYT luôn chỉ xem cơ sở của mình, bỏ qua facilityId truyền lên.
        const fac = await session.findFacilityByUserId(actor.id);
        if (!fac) {
          const msg = 'Không tìm thấy hồ sơ cơ sở y tế của tài khoản này.';
          throw new BaseApiException({
            errorCode: DoctorErrorCode.FACILITY_NOT_FOUND,
            status: HttpStatus.NOT_FOUND,
            message: msg,
          });
        }
        await this.assertFacilityHasOperationalB2bContract(session, fac.id);
        facilityId = fac.id;
      } else {
        facilityId = normalizedFacilityId;
      }

      const normalizedEncounterType = requestedEncounterType?.trim()
        ? (requestedEncounterType.trim().toUpperCase() as EncounterType)
        : undefined;
      if (
        normalizedEncounterType !== undefined &&
        !Object.values(EncounterType).includes(normalizedEncounterType)
      ) {
        const msg =
          'Loại hình khám (encounterType) không hợp lệ. Chỉ chấp nhận HOME_VISIT, TELEHEALTH hoặc FACILITY_VISIT.';
        throw new BaseApiException({
          errorCode: ValidationErrorCode.INVALID_QUERY_PARAMS,
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          message: msg,
          invalidParams: [
            {
              field: 'encounterType',
              issue: ValidationIssue.INVALID_FORMAT,
              message: msg,
            },
          ],
        });
      }

      const fDate = fromDate ? parseDateOnly(fromDate) : undefined;
      const tDate = toDate ? parseDateOnly(toDate) : undefined;

      const [encounters, pendingRescheduleRequests] = await Promise.all([
        session.findEncounters(
          {
            doctor: { facilityId },
            ...(normalizedEncounterType
              ? { encounterType: normalizedEncounterType }
              : {}),
            ...(fDate || tDate
              ? {
                  scheduledDate: {
                    ...(fDate ? { gte: fDate } : {}),
                    ...(tDate ? { lte: tDate } : {}),
                  },
                }
              : {}),
          },
          0,
          200,
        ),
        session.findPendingRescheduleRequests({
          encounter: { contract: { facilityId } },
        }),
      ]);

      return {
        facilityId: facilityId ?? null,
        encounters: encounters[0].map(enrichEncounterWithScheduleMeta),
        pendingRescheduleRequests,
      };
    });
  }

  async getEncounterDetail(actor: AuthenticatedUser, encounterId: string) {
    const canViewDoctorReview =
      actor.role === 'FAMILY_REP' || actor.role === 'ADMIN';
    return this.repository.transaction(async (session) => {
      const encounter = await session.findEncounter(encounterId, {
        includeDoctorReview: canViewDoctorReview,
      });
      if (!encounter) throw new NotFoundException('Không tìm thấy buổi khám');

      // Authorization check
      if (
        actor.role === 'FAMILY_REP' &&
        encounter.contract.familyUnit.representativeUserId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền xem buổi khám này',
        );
      }
      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc || doc.id !== encounter.doctorId) {
          throw new ForbiddenException(
            'Bạn không có quyền xem buổi khám này',
          );
        }
      }
      if (actor.role === 'HEALTHCARE_FACILITY') {
        const fac = await session.findFacilityByUserId(actor.id);
        if (!fac || fac.id !== encounter.contract.facilityId) {
          throw new ForbiddenException(
            'Bạn không có quyền xem buổi khám này',
          );
        }
        await this.assertFacilityHasOperationalB2bContract(session, fac.id);
      }

      const enriched = enrichEncounterWithScheduleMeta(encounter);
      if (!canViewDoctorReview && 'doctorReview' in enriched) {
        const sanitized = { ...enriched };
        delete (sanitized as { doctorReview?: unknown }).doctorReview;
        return sanitized;
      }
      return enriched;
    });
  }

  async getAdminEncounterDetail(actor: AuthenticatedUser, encounterId: string) {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ quản trị viên mới được xem hồ sơ chi tiết ca khám toàn diện.',
      );
    }

    return this.repository.transaction(async (session) => {
      if (!session.findAdminEncounterDetail) {
        throw new NotFoundException('Không tìm thấy buổi khám');
      }
      const encounter = await session.findAdminEncounterDetail(encounterId);
      if (!encounter) {
        throw new NotFoundException('Không tìm thấy buổi khám');
      }

      const enriched = enrichEncounterWithScheduleMeta(encounter);
      const credentials = encounter.doctor?.credentials ?? [];
      const practiceLicense =
        credentials.find((c) => c.credentialType === 'PRACTICE_LICENSE_CCHN') ??
        credentials[0] ??
        null;

      const clinicalEmrs = (encounter.clinicalEmrs ?? []).map((emr) => {
        const { doctorSignatureHash, prescriptions, ...emrRest } = emr;
        const mappedPrescriptions = (prescriptions ?? []).map((rx) => {
          const {
            doctorSignature,
            clinicalContext: _clinicalContext,
            recordSnapshot: _recordSnapshot,
            ...rxRest
          } = rx;
          void _clinicalContext;
          void _recordSnapshot;
          return {
            ...rxRest,
            hasDoctorSignature: Boolean(doctorSignature),
          };
        });

        return {
          ...emrRest,
          hasDoctorSignature: Boolean(doctorSignatureHash),
          prescriptions: mappedPrescriptions,
        };
      });

      const allPrescriptions = clinicalEmrs.flatMap(
        (emr) => emr.prescriptions ?? [],
      );
      const activePrescriptions = allPrescriptions.filter(
        (rx) => rx.status !== 'CANCELLED',
      );
      const consultNotes = encounter.consultNotes ?? [];
      const hasVitalSigns = clinicalEmrs.some(
        (emr) => (emr.vitalSigns?.length ?? 0) > 0,
      );
      const hasHomeMedications = clinicalEmrs.some(
        (emr) => (emr.homeMedications?.length ?? 0) > 0,
      );
      const referralOrderCount = clinicalEmrs.filter(
        (emr) => Boolean(emr.referralOrder),
      ).length;
      const telehealthMessageCount =
        encounter.telehealthSession?._count?.messages ?? 0;

      const examinedItems: string[] = [];
      if (encounter.telehealthSession) {
        examinedItems.push('Phiên tư vấn trực tuyến (Video/Chat)');
      }
      if (hasVitalSigns) {
        examinedItems.push('Đo chỉ số sinh hiệu');
      }
      if (clinicalEmrs.length > 0) {
        examinedItems.push(
          `Bệnh án lâm sàng (${clinicalEmrs.length} hồ sơ)`,
        );
      }
      if (consultNotes.length > 0) {
        examinedItems.push(
          `Ghi chú tư vấn trực tuyến (${consultNotes.length} thành viên)`,
        );
      }
      if (hasHomeMedications) {
        examinedItems.push('Rà soát tủ thuốc tại nhà');
      }
      if (allPrescriptions.length > 0) {
        examinedItems.push(`Đơn thuốc (${allPrescriptions.length} đơn)`);
      }
      if (referralOrderCount > 0) {
        examinedItems.push(`Giấy chuyển tuyến (${referralOrderCount})`);
      }

      const { credentials: _credentials, ...doctorRest } = encounter.doctor;
      void _credentials;

      return {
        ...enriched,
        doctor: {
          ...doctorRest,
          licenseNumber: practiceLicense?.certificateNumber ?? null,
        },
        telehealthSession: encounter.telehealthSession
          ? {
              id: encounter.telehealthSession.id,
              encounterId: encounter.telehealthSession.encounterId,
              roomSid: encounter.telehealthSession.roomSid,
              startedAt: encounter.telehealthSession.startedAt,
              endedAt: encounter.telehealthSession.endedAt,
              durationSeconds: encounter.telehealthSession.durationSeconds,
              networkQualityScore:
                encounter.telehealthSession.networkQualityScore,
              isFallbackChat: encounter.telehealthSession.isFallbackChat,
              doctorJoinedAt: encounter.telehealthSession.doctorJoinedAt,
              familyJoinedAt: encounter.telehealthSession.familyJoinedAt,
              closedByRole: encounter.telehealthSession.closedByRole,
              messageCount: telehealthMessageCount,
            }
          : null,
        clinicalEmrs,
        consultNotes,
        adminSummary: {
          hasClinicalEmr: clinicalEmrs.length > 0,
          emrCount: clinicalEmrs.length,
          finalizedEmrCount: clinicalEmrs.filter((e) => e.isFinalized).length,
          hasConsultNotes: consultNotes.length > 0,
          consultNoteCount: consultNotes.length,
          hasPrescription: allPrescriptions.length > 0,
          prescriptionCount: allPrescriptions.length,
          activePrescriptionCount: activePrescriptions.length,
          hasReferralOrder: referralOrderCount > 0,
          referralOrderCount,
          hasVitalSigns,
          hasHomeMedications,
          telehealthMessageCount,
          examinedItems,
        },
      };
    });
  }

  /** Gom danh sách thành viên được yêu cầu (bỏ trùng) và bảo đảm đều thuộc hợp đồng. */
  private async resolveCoveredPatientIds(
    session: EncountersSession,
    dto: { patientId?: string; patientIds?: string[] },
    contractId: string,
  ): Promise<string[]> {
    const patientIds = Array.from(
      new Set(
        dto.patientIds?.length
          ? dto.patientIds
          : dto.patientId
            ? [dto.patientId]
            : [],
      ),
    );
    for (const pid of patientIds) {
      const isMember = await session.isPatientInContract(pid, contractId);
      if (!isMember) {
        throw new BadRequestException(
          'Người bệnh không thuộc danh sách thành viên của hợp đồng này',
        );
      }
    }
    return patientIds;
  }

  // Conflict Checking Engine between Platform Encounters of the same doctor
  private async checkEncounterSlotConflict(
    session: EncountersSession,
    doctorId: string,
    scheduledDate: Date,
    scheduledTime: Date,
    excludeEncounterId?: string,
    statuses: EncounterStatus[] = [
      EncounterStatus.CONFIRMED,
      EncounterStatus.IN_PROGRESS,
    ],
  ): Promise<{ hasConflict: boolean; reason?: string }> {
    const encStartMin = getTimeWindowMinutes(scheduledTime);
    const encEndMin = encStartMin + APPOINTMENT_DURATION_MINUTES;

    const otherEncounters = await session.findDoctorOverlappingEncounters(
      doctorId,
      scheduledDate,
      excludeEncounterId,
      statuses,
    );

    for (const other of otherEncounters) {
      const otherStartMin = getTimeWindowMinutes(other.scheduledTime);
      const otherEndMin = otherStartMin + APPOINTMENT_DURATION_MINUTES;

      if (encStartMin < otherEndMin && encEndMin > otherStartMin) {
        return {
          hasConflict: true,
          reason: `Trùng với một lịch khám khác của bác sĩ lúc ${other.scheduledTime.toISOString().slice(11, 16)}`,
        };
      }
    }

    return { hasConflict: false };
  }

  private async pickCadenceMilestoneSlotTime(
    session: EncountersSession,
    doctorId: string,
    targetDate: Date,
    bookedByDay: Map<string, number[]>,
  ): Promise<Date> {
    const dayKey = targetDate.toISOString().slice(0, 10);
    const bookedMinutes = bookedByDay.get(dayKey) ?? [];
    let chosenTime = parseTimeToDate(CADENCE_CANDIDATE_SLOTS[0]);

    for (const slot of CADENCE_CANDIDATE_SLOTS) {
      const candidateTime = parseTimeToDate(slot);
      const candidateMin = getTimeWindowMinutes(candidateTime);
      const overlapsLocal = bookedMinutes.some(
        (m) =>
          candidateMin < m + APPOINTMENT_DURATION_MINUTES &&
          candidateMin + APPOINTMENT_DURATION_MINUTES > m,
      );
      if (overlapsLocal) continue;

      const conflict = await this.checkEncounterSlotConflict(
        session,
        doctorId,
        targetDate,
        candidateTime,
        undefined,
        [
          EncounterStatus.CONFIRMED,
          EncounterStatus.IN_PROGRESS,
          EncounterStatus.REQUESTED,
        ],
      );
      if (!conflict.hasConflict) {
        chosenTime = candidateTime;
        break;
      }
    }

    bookedMinutes.push(getTimeWindowMinutes(chosenTime));
    bookedByDay.set(dayKey, bookedMinutes);
    return chosenTime;
  }

  async generateContractPeriodicCadence(
    contractId: string,
    options?: { triggeredBy?: string; force?: boolean },
  ): Promise<{ generatedCount: number; encounters: unknown[] }> {
    return this.repository.transaction(async (session) => {
      const contract = await session.findContract(contractId);
      if (!contract) {
        throw new NotFoundException(`Không tìm thấy hợp đồng khám chữa bệnh ${contractId}`);
      }
      if (contract.contractStatus !== 'ACTIVE') {
        throw new BadRequestException(
          'Hợp đồng chưa hiệu lực nên không thể tạo lịch định kỳ',
        );
      }

      const defaultType =
        contract.remainingHomeVisits > 0
          ? EncounterType.HOME_VISIT
          : contract.remainingTelehealth > 0
            ? EncounterType.TELEHEALTH
            : EncounterType.HOME_VISIT;
      const packageQuota = contract.servicePackage?.periodicVisitsQuota ?? 0;
      const quota =
        packageQuota > 0
          ? packageQuota
          : defaultType === EncounterType.HOME_VISIT
            ? contract.remainingHomeVisits
            : contract.remainingTelehealth;
      const durationMonths = contract.servicePackage?.durationMonths ?? 12;
      if (quota <= 0) {
        return { generatedCount: 0, encounters: [] };
      }

      // Check existing non-cancelled periodic encounters for idempotency
      const [existing] = await session.findEncounters({
        contractId,
        category: EncounterCategory.PERIODIC_ROUTINE,
        encounterStatus: { not: EncounterStatus.CANCELLED },
      });

      if (existing.length > 0 && !options?.force) {
        return {
          generatedCount: 0,
          encounters: existing.map(enrichEncounterWithScheduleMeta),
        };
      }

      if (!contract.doctorId) {
        throw new BadRequestException(
          'Hợp đồng chưa có bác sĩ phụ trách để lên lịch',
        );
      }

      const milestoneDates = calculateCadenceDates(
        contract.startDate,
        durationMonths,
        quota,
        contract.endDate ?? undefined,
      );
      const createdList = [];
      const bookedByDay = new Map<string, number[]>();

      for (let i = 0; i < milestoneDates.length; i++) {
        const targetDate = milestoneDates[i];
        const chosenTime = await this.pickCadenceMilestoneSlotTime(
          session,
          contract.doctorId,
          targetDate,
          bookedByDay,
        );

        const enc = await session.createEncounter({
          contractId,
          doctorId: contract.doctorId,
          encounterType: defaultType,
          category: EncounterCategory.PERIODIC_ROUTINE,
          visitScope: EncounterVisitScope.FAMILY,
          scheduledDate: targetDate,
          scheduledTime: chosenTime,
          encounterStatus: EncounterStatus.REQUESTED,
          cancelReason: serializeEncounterScheduleMeta(
            {
              stage: 'CADENCE_DRAFT',
              milestoneIndex: i + 1,
              totalMilestones: milestoneDates.length,
            },
            `Khám định kỳ gia đình lần ${i + 1}/${milestoneDates.length} (khung dự thảo mặc định theo gói)`,
          ),
          ...(contract.members.length > 0
            ? {
                participants: {
                  create: contract.members.map((m) => ({
                    patientId: m.patientId,
                  })),
                },
              }
            : {}),
        });
        createdList.push(enrichEncounterWithScheduleMeta(enc));
      }

      // Notify doctor that draft cadence is ready for review
      if (contract.doctor?.user?.id) {
        await session.createNotification({
          userId: contract.doctor.user.id,
          title: 'Khung lịch khám định kỳ mới cần duyệt',
          content: `Hệ thống đã tự động tính toán ${createdList.length} mốc khám định kỳ cho hợp đồng ${contract.contractNumber}. Vui lòng kiểm tra và duyệt lịch.`,
          type: 'ENCOUNTER_CADENCE_DRAFT_READY',
          referenceId: contractId,
        });
      }

      await session.createAuditLog(
        options?.triggeredBy || contract.doctorId,
        'GENERATE_PERIODIC_CADENCE',
        contractId,
      );

      return { generatedCount: createdList.length, encounters: createdList };
    });
  }

  async finalizeCadenceSchedule(actor: AuthenticatedUser, contractId: string) {
    return this.repository.transaction(async (session) => {
      const contract = await session.findContract(contractId);
      if (!contract) throw new NotFoundException('Không tìm thấy hợp đồng khám chữa bệnh');

      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc || doc.id !== contract.doctorId) {
          throw new ForbiddenException(
            'Chỉ bác sĩ phụ trách mới được chốt lịch định kỳ',
          );
        }
      } else if (actor.role !== 'ADMIN') {
        throw new ForbiddenException('Bạn không có quyền thực hiện thao tác này');
      }

      const [encounters] = await session.findEncounters(
        {
          contractId,
          category: EncounterCategory.PERIODIC_ROUTINE,
        },
        0,
        100,
      );

      const draftEncounters = encounters.filter(
        (e) => parseEncounterScheduleMeta(e).scheduleStage === 'CADENCE_DRAFT',
      );

      if (draftEncounters.length === 0) {
        return { finalizedCount: 0, encounters: [] };
      }

      const updated = [];
      for (const draft of draftEncounters) {
        const meta = parseEncounterScheduleMeta(draft);
        const up = await session.updateEncounter(draft.id, {
          encounterStatus: EncounterStatus.REQUESTED,
          cancelReason: serializeEncounterScheduleMeta(
            {
              stage: 'AWAITING_FAMILY_CONFIRM',
              ...(meta.milestoneIndex !== null
                ? { milestoneIndex: meta.milestoneIndex }
                : {}),
              ...(meta.totalMilestones !== null
                ? { totalMilestones: meta.totalMilestones }
                : {}),
            },
            'Bác sĩ đã chốt khung lịch khám định kỳ',
          ),
        });
        updated.push(enrichEncounterWithScheduleMeta(up));
      }

      // Notify family
      const familyRepId =
        contract.familyUnit?.representativeUserId ||
        contract.familyUnit?.representativeUser?.id;
      if (familyRepId) {
        await session.createNotification({
          userId: familyRepId,
          title: 'Bác sĩ đã chốt kế hoạch khám định kỳ',
          content: `Bác sĩ ${contract.doctor?.user?.fullName || ''} đã chốt khung lịch khám định kỳ ${updated.length} lần trong năm cho gia đình. Vui lòng xem và xác nhận lịch hẹn.`,
          type: 'ENCOUNTER_CADENCE_FINALIZED',
          referenceId: contractId,
        });
      }

      await session.createAuditLog(
        actor.id,
        'FINALIZE_CADENCE_SCHEDULE',
        contractId,
      );
      return { finalizedCount: updated.length, encounters: updated };
    });
  }

  private async validateCadenceBatchConflicts(
    session: EncountersSession,
    readyEncounters: any[],
  ): Promise<void> {
    const batchSlotsByDay = new Map<string, number[]>();
    for (const enc of readyEncounters) {
      const conflict = await this.checkEncounterSlotConflict(
        session,
        enc.doctorId,
        enc.scheduledDate,
        enc.scheduledTime,
        enc.id,
      );
      if (conflict.hasConflict) {
        throw new ConflictException(conflict.reason);
      }

      const dayKey = enc.scheduledDate.toISOString().slice(0, 10);
      const startMin = getTimeWindowMinutes(enc.scheduledTime);
      const existingInBatch = batchSlotsByDay.get(dayKey) ?? [];
      const overlapsBatch = existingInBatch.some(
        (m) =>
          startMin < m + APPOINTMENT_DURATION_MINUTES &&
          startMin + APPOINTMENT_DURATION_MINUTES > m,
      );
      if (overlapsBatch) {
        throw new ConflictException(
          `Hai mốc lịch trong cùng ngày ${dayKey} bị trùng khung giờ`,
        );
      }
      existingInBatch.push(startMin);
      batchSlotsByDay.set(dayKey, existingInBatch);
    }
  }

  private async notifyCadenceConfirmedParties(
    session: EncountersSession,
    contract: any,
    contractId: string,
    confirmedCount: number,
  ): Promise<void> {
    const notifications: Prisma.NotificationUncheckedCreateInput[] = [
      {
        userId: contract.familyUnit.representativeUserId,
        title: 'Đã xác nhận lộ trình khám định kỳ',
        content: `Gia đình đã xác nhận thành công ${confirmedCount} mốc khám định kỳ theo gói. Hệ thống sẽ nhắc hẹn trước 24h và 2h.`,
        type: 'ENCOUNTER_CADENCE_CONFIRMED',
        referenceId: contractId,
      },
    ];
    if (contract.doctor?.user?.id) {
      notifications.push({
        userId: contract.doctor.user.id,
        title: 'Gia đình đã xác nhận lộ trình khám định kỳ',
        content: `Hộ gia đình đã xác nhận ${confirmedCount} mốc khám định kỳ trong hợp đồng ${contract.contractNumber || contractId.slice(0, 8)}.`,
        type: 'ENCOUNTER_CADENCE_CONFIRMED',
        referenceId: contractId,
      });
    }
    if (contract.facility?.userId) {
      notifications.push({
        userId: contract.facility.userId,
        title: 'Đồng bộ lộ trình khám định kỳ',
        content: `Bác sĩ ${contract.doctor?.doctorName || ''} có ${confirmedCount} lịch khám định kỳ đã được xác nhận.`,
        type: 'ENCOUNTER_CADENCE_CONFIRMED',
        referenceId: contractId,
      });
    }
    await session.createNotifications(notifications);
  }

  async confirmCadenceSchedule(actor: AuthenticatedUser, contractId: string) {
    if (!['FAMILY_REP', 'ADMIN'].includes(actor.role)) {
      throw new ForbiddenException(
        'Chỉ người đại diện gia đình hoặc Quản trị viên mới được xác nhận lịch định kỳ',
      );
    }

    return this.runNotifiedTransaction(async (session) => {
      const contract = await session.findContract(contractId);
      if (!contract) throw new NotFoundException('Không tìm thấy hợp đồng khám chữa bệnh');
      if (contract.contractStatus !== 'ACTIVE') {
        throw new BadRequestException('Hợp đồng chưa có hiệu lực');
      }
      if (
        actor.role === 'FAMILY_REP' &&
        contract.familyUnit.representativeUserId !== actor.id
      ) {
        throw new ForbiddenException(
          'Bạn không có quyền xác nhận lịch của hợp đồng này',
        );
      }

      const [encounters] = await session.findEncounters(
        {
          contractId,
          category: EncounterCategory.PERIODIC_ROUTINE,
          encounterStatus: EncounterStatus.REQUESTED,
        },
        0,
        100,
      );

      const readyEncounters = encounters.filter(
        (e) =>
          parseEncounterScheduleMeta(e).scheduleStage ===
          'AWAITING_FAMILY_CONFIRM',
      );
      if (readyEncounters.length === 0) {
        return { confirmedCount: 0, encounters: [] };
      }

      const homeNeeded = readyEncounters.filter(
        (e) => e.encounterType === EncounterType.HOME_VISIT,
      ).length;
      const teleNeeded = readyEncounters.filter(
        (e) => e.encounterType === EncounterType.TELEHEALTH,
      ).length;
      if (homeNeeded > contract.remainingHomeVisits) {
        throw new BadRequestException(
          'Không đủ lượt khám tại nhà còn lại để xác nhận toàn bộ lộ trình',
        );
      }
      if (teleNeeded > contract.remainingTelehealth) {
        throw new BadRequestException(
          'Không đủ lượt tư vấn Telehealth còn lại để xác nhận toàn bộ lộ trình',
        );
      }

      // Check conflicts against existing confirmed/in-progress encounters and within the batch
      await this.validateCadenceBatchConflicts(session, readyEncounters);

      const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
      const confirmed = [];
      for (const enc of readyEncounters) {
        if (tx && this.slotLedger) {
          const encSlotWindow =
            (enc.slotWindow as SlotWindowName | null) ??
            mapTimeToSlotWindow(enc.scheduledTime);
          await this.slotLedger.book(tx, {
            doctorId: enc.doctorId,
            contractId,
            date: enc.scheduledDate.toISOString().slice(0, 10),
            slotWindow: encSlotWindow,
            visitType:
              enc.encounterType === EncounterType.TELEHEALTH
                ? 'VIDEO'
                : 'HOME_VISIT',
            encounterId: enc.id,
          });
        }
        await session.decrementContractQuota(contractId, enc.encounterType);
        const up = await session.updateEncounter(enc.id, {
          encounterStatus: EncounterStatus.CONFIRMED,
        });
        confirmed.push(enrichEncounterWithScheduleMeta(up));
      }

      await session.createAuditLog(
        actor.id,
        'CONFIRM_CADENCE_SCHEDULE',
        contractId,
      );
      await this.notifyCadenceConfirmedParties(
        session,
        contract,
        contractId,
        confirmed.length,
      );

      return { confirmedCount: confirmed.length, encounters: confirmed };
    });
  }

  async adjustCadenceMilestone(
    actor: AuthenticatedUser,
    encounterId: string,
    dto: {
      scheduledDate?: string;
      scheduledTime?: string;
      encounterType?: string;
    },
  ) {
    return this.repository.transaction(async (session) => {
      const encounter = await session.findEncounter(encounterId);
      if (!encounter) throw new NotFoundException('Không tìm thấy buổi khám');

      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc || doc.id !== encounter.doctorId) {
          throw new ForbiddenException(
            'Chỉ bác sĩ phụ trách mới được điều chỉnh mốc lịch định kỳ',
          );
        }
      } else if (actor.role !== 'ADMIN') {
        throw new ForbiddenException('Bạn không có quyền thực hiện thao tác này');
      }

      const parsed = parseEncounterScheduleMeta(encounter);
      if (parsed.scheduleStage !== 'CADENCE_DRAFT') {
        throw new BadRequestException(
          'Chỉ có thể điều chỉnh trực tiếp các mốc lịch ở trạng thái dự thảo (CADENCE_DRAFT). Với lịch đã chốt, vui lòng gửi yêu cầu đổi lịch.',
        );
      }

      const newDate = dto.scheduledDate
        ? parseDateOnly(dto.scheduledDate)
        : encounter.scheduledDate;
      const newTime = dto.scheduledTime
        ? parseTimeToDate(dto.scheduledTime)
        : encounter.scheduledTime;
      const newType = dto.encounterType
        ? (dto.encounterType as EncounterType)
        : encounter.encounterType;

      const conflict = await this.checkEncounterSlotConflict(
        session,
        encounter.doctorId,
        newDate,
        newTime,
        encounterId,
        [
          EncounterStatus.CONFIRMED,
          EncounterStatus.IN_PROGRESS,
          EncounterStatus.REQUESTED,
        ],
      );
      if (conflict.hasConflict) {
        throw new ConflictException(conflict.reason);
      }

      const updated = await session.updateEncounter(encounterId, {
        scheduledDate: newDate,
        scheduledTime: newTime,
        encounterType: newType,
        cancelReason: serializeEncounterScheduleMeta(
          {
            stage: 'CADENCE_DRAFT',
            ...(parsed.milestoneIndex !== null
              ? { milestoneIndex: parsed.milestoneIndex }
              : {}),
            ...(parsed.totalMilestones !== null
              ? { totalMilestones: parsed.totalMilestones }
              : {}),
          },
          parsed.displayNotes,
        ),
      });

      await session.createAuditLog(
        actor.id,
        'ADJUST_CADENCE_MILESTONE',
        encounterId,
      );
      return enrichEncounterWithScheduleMeta(updated);
    });
  }

  private async expireStaleRescheduleRequests(tx: Prisma.TransactionClient) {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
    await tx.encounterRescheduleRequest.updateMany({
      where: {
        status: 'PENDING',
        createdAt: { lte: cutoff },
      },
      data: {
        status: 'CANCELLED',
        resolvedAt: new Date(),
      },
    });
  }

  async withdrawRescheduleRequest(
    actor: AuthenticatedUser,
    encounterId: string,
    requestId: string,
  ) {
    return this.runNotifiedTransaction(async (session) => {
      if (actor.role === 'HEALTHCARE_FACILITY') {
        const fac = await session.findFacilityByUserId(actor.id);
        if (!fac) {
          throw new NotFoundException('Không tìm thấy hồ sơ cơ sở y tế');
        }
        await this.assertFacilityHasOperationalB2bContract(session, fac.id);
      }
      const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
      if (tx) {
        await this.expireStaleRescheduleRequests(tx);
      }
      const encounter = await session.findEncounter(encounterId);
      if (!encounter) throw new NotFoundException('Không tìm thấy buổi khám');

      const request = await session.findRescheduleRequestById(requestId);
      if (!request || request.encounterId !== encounterId) {
        throw new NotFoundException('Không tìm thấy yêu cầu đổi lịch');
      }
      if (request.status !== 'PENDING') {
        throw new ConflictException(
          'Yêu cầu đổi lịch không còn ở trạng thái chờ duyệt',
        );
      }
      if (actor.role !== 'ADMIN' && request.requestedByUserId !== actor.id) {
        throw new ForbiddenException(
          'Chỉ người gửi mới có quyền thu hồi đề xuất đổi lịch',
        );
      }

      const updated = await session.updateRescheduleRequest(requestId, {
        status: 'CANCELLED',
        resolvedAt: new Date(),
      });
      await session.createAuditLog(actor.id, 'RESCHEDULE_WITHDRAWN', requestId);

      const targetUserId =
        request.requestedByRole === 'FAMILY_REP'
          ? encounter.doctor.user?.id
          : encounter.contract.familyUnit.representativeUserId;
      if (targetUserId) {
        await session.createNotification({
          userId: targetUserId,
          title: 'Đề xuất đổi lịch đã được thu hồi',
          content:
            'Bên gửi đã thu hồi yêu cầu đổi lịch. Lịch khám cũ vẫn được giữ nguyên.',
          type: 'ENCOUNTER_RESCHEDULE_WITHDRAWN',
          referenceId: encounter.id,
        });
      }
      return updated;
    });
  }

  async getDoctorMonthlyAvailability(
    actor: AuthenticatedUser,
    doctorId: string,
    month: string,
    contractId?: string,
    excludeEncounterId?: string,
  ) {
    if (!/^\d{4}-\d{2}$/.test(month)) {
      throw new BadRequestException('Tháng phải có định dạng YYYY-MM');
    }
    const [yearStr, monthStr] = month.split('-');
    const year = Number(yearStr);
    const monthIndex = Number(monthStr) - 1;
    const daysInMonth = new Date(
      Date.UTC(year, monthIndex + 1, 0),
    ).getUTCDate();

    return this.repository.transaction(async (session) => {
      if (actor.role === 'HEALTHCARE_FACILITY') {
        const fac = await session.findFacilityByUserId(actor.id);
        if (!fac) {
          throw new NotFoundException('Không tìm thấy hồ sơ cơ sở y tế');
        }
        await this.assertFacilityHasOperationalB2bContract(session, fac.id);
      }
      const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
      if (tx) {
        await this.expireStaleRescheduleRequests(tx);
      }
      let contractStartIso: string | null = null;
      let contractEndIso: string | null = null;
      if (contractId && tx) {
        const c = await tx.medicalContract.findUnique({
          where: { id: contractId },
          select: {
            familyId: true,
            startDate: true,
            endDate: true,
            makeupGraceUntil: true,
          },
        });
        contractStartIso = c?.startDate
          ? c.startDate.toISOString().slice(0, 10)
          : null;
        const effectiveEnd = c ? effectiveContractEnd(c) : null;
        contractEndIso = effectiveEnd
          ? effectiveEnd.toISOString().slice(0, 10)
          : null;
      }

      const firstDayIso = new Date(Date.UTC(year, monthIndex, 1))
        .toISOString()
        .slice(0, 10);
      const lastDayIso = new Date(Date.UTC(year, monthIndex, daysInMonth))
        .toISOString()
        .slice(0, 10);
      const vnNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
      const todayIso = vnNow.toISOString().slice(0, 10);

      const occupied =
        tx && this.slotLedger
          ? await this.slotLedger.listOccupied(
              tx,
              doctorId,
              firstDayIso,
              lastDayIso,
            )
          : [];

      const occupiedMap = new Map<string, OccupiedSlot>();
      const familyBusyDays = new Set<string>();
      for (const slot of occupied) {
        occupiedMap.set(`${slot.date}:${slot.slotWindow}`, slot);
      }
      if (contractId) {
        if (
          tx &&
          this.slotLedger &&
          typeof this.slotLedger.listContractBusyDates === 'function'
        ) {
          const busy = await this.slotLedger.listContractBusyDates(
            tx,
            contractId,
            firstDayIso,
            lastDayIso,
            excludeEncounterId ? { excludeEncounterId } : {},
          );
          for (const d of busy) familyBusyDays.add(d);
        } else {
          for (const slot of occupied) {
            if (slot.contractId === contractId) {
              familyBusyDays.add(slot.date);
            }
          }
        }
      }

      const days = [];
      for (let d = 1; d <= daysInMonth; d++) {
        const dateObj = new Date(Date.UTC(year, monthIndex, d, 0, 0, 0, 0));
        const iso = dateObj.toISOString().slice(0, 10);
        const dayOff = isDayOffDate(dateObj);
        const isOutOfContract =
          (contractStartIso !== null && iso < contractStartIso) ||
          (contractEndIso !== null && iso >= contractEndIso);

        const ctx = {
          todayIso,
          isDayOff: dayOff.isDayOff,
          dayOffReason: dayOff.reason ?? null,
          isOutOfContract,
          contractId,
          familyBusyDays,
        };
        const morning = buildShiftStatus(iso, 'MORNING', occupiedMap, ctx);
        const afternoon = buildShiftStatus(iso, 'AFTERNOON', occupiedMap, ctx);

        days.push({
          date: iso,
          isDayOff: dayOff.isDayOff,
          dayOffReason: dayOff.reason ?? null,
          isOutOfContract,
          outOfContractReason: isOutOfContract ? 'Ngoài hạn hợp đồng' : null,
          familyHasVisit: familyBusyDays.has(iso),
          morning,
          afternoon,
        });
      }

      return {
        month,
        doctorId,
        contractStartDate: contractStartIso,
        contractEndDate: contractEndIso,
        days,
      };
    });
  }

  private buildVideoAvailabilityDays(params: {
    year: number;
    monthIndex: number;
    daysInMonth: number;
    todayIso: string;
    contractStartIso: string | null;
    maxDateIso: string;
    occupiedMap: Map<string, OccupiedSlot>;
    contractId?: string;
    familyBusyDays: Set<string>;
    nowVnMinutes?: number;
  }) {
    const days = [];
    let nearestAvailableSlot: {
      date: string;
      slotWindow: SlotWindowName;
      suggestedTime: string;
    } | null = null;

    // Tư vấn Video cho phép đặt ngay trong ngày nếu khung chưa kết thúc:
    // giờ gọi gợi ý = mốc 15 phút gần nhất sau "bây giờ + 15 phút".
    const todayCandidate: Partial<Record<SlotWindowName, string>> = {};
    if (params.nowVnMinutes !== undefined) {
      const earliest = Math.ceil((params.nowVnMinutes + 15) / 15) * 15;
      const windows: SlotWindowName[] = ['MORNING', 'AFTERNOON', 'EVENING'];
      for (const name of windows) {
        const start = getSlotWindowBounds(name).startMinutes;
        const lastStart = getSameDayLastStartMinutes(name);
        const minute = Math.max(start, earliest);
        if (minute <= lastStart) {
          todayCandidate[name] =
            `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
        }
      }
    }
    const openTodayWindows = new Set(
      Object.keys(todayCandidate) as SlotWindowName[],
    );

    for (let d = 1; d <= params.daysInMonth; d++) {
      const dateObj = new Date(
        Date.UTC(params.year, params.monthIndex, d, 0, 0, 0, 0),
      );
      const iso = dateObj.toISOString().slice(0, 10);
      const dayOff = isDayOffDate(dateObj);
      const isOutOfContract =
        (params.contractStartIso !== null && iso < params.contractStartIso) ||
        iso > params.maxDateIso;

      const ctx = {
        todayIso: params.todayIso,
        isDayOff: dayOff.isDayOff,
        dayOffReason: dayOff.reason ?? null,
        isOutOfContract,
        contractId: params.contractId,
        familyBusyDays: params.familyBusyDays,
        openTodayWindows,
      };
      const isToday = iso === params.todayIso;
      const mStatus = buildShiftStatus(iso, 'MORNING', params.occupiedMap, ctx);
      const aStatus = buildShiftStatus(
        iso,
        'AFTERNOON',
        params.occupiedMap,
        ctx,
      );
      const eStatus = buildShiftStatus(iso, 'EVENING', params.occupiedMap, ctx);
      const morningTime = (isToday && todayCandidate.MORNING) || '08:00';
      const afternoonTime = (isToday && todayCandidate.AFTERNOON) || '13:30';
      const eveningTime = (isToday && todayCandidate.EVENING) || '19:00';
      const morning = {
        ...mStatus,
        candidateTimes: mStatus.available ? [morningTime] : [],
      };
      const afternoon = {
        ...aStatus,
        candidateTimes: aStatus.available ? [afternoonTime] : [],
      };
      const evening = {
        ...eStatus,
        candidateTimes: eStatus.available ? [eveningTime] : [],
      };
      if (
        isToday &&
        params.nowVnMinutes !== undefined &&
        params.nowVnMinutes > getSameDayLastStartMinutes('EVENING') &&
        eStatus.reasonCode === 'PAST'
      ) {
        evening.reason =
          'Đã quá giờ đặt trong ngày cho khung Tối (chốt 20:00).';
      }

      if (!nearestAvailableSlot) {
        if (morning.available) {
          nearestAvailableSlot = {
            date: iso,
            slotWindow: 'MORNING',
            suggestedTime: morningTime,
          };
        } else if (afternoon.available) {
          nearestAvailableSlot = {
            date: iso,
            slotWindow: 'AFTERNOON',
            suggestedTime: afternoonTime,
          };
        } else if (evening.available) {
          nearestAvailableSlot = {
            date: iso,
            slotWindow: 'EVENING',
            suggestedTime: eveningTime,
          };
        }
      }

      days.push({
        date: iso,
        isDayOff: dayOff.isDayOff,
        outOfRange:
          (iso < params.todayIso ||
            (isToday &&
              !morning.available &&
              !afternoon.available &&
              !evening.available)) ||
          isOutOfContract,
        morning,
        afternoon,
        evening,
      });
    }

    return { days, nearestAvailableSlot };
  }

  async getDoctorVideoAvailability(
    actor: AuthenticatedUser,
    doctorId: string,
    month: string,
    contractId?: string,
  ) {
    if (!/^\d{4}-\d{2}$/.test(month)) {
      throw new BadRequestException('Tháng phải có định dạng YYYY-MM');
    }
    const [yearStr, monthStr] = month.split('-');
    const year = Number(yearStr);
    const monthIndex = Number(monthStr) - 1;
    const daysInMonth = new Date(
      Date.UTC(year, monthIndex + 1, 0),
    ).getUTCDate();

    return this.repository.transaction(async (session) => {
      if (actor.role === 'HEALTHCARE_FACILITY') {
        const fac = await session.findFacilityByUserId(actor.id);
        if (!fac) {
          throw new NotFoundException('Không tìm thấy hồ sơ cơ sở y tế');
        }
        await this.assertFacilityHasOperationalB2bContract(session, fac.id);
      }
      const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
      const now = new Date();
      const vnNow = new Date(now.getTime() + 7 * 60 * 60 * 1000);
      const todayIso = vnNow.toISOString().slice(0, 10);
      const maxAdvanceDate = new Date(
        vnNow.getTime() + 30 * 24 * 60 * 60 * 1000,
      );
      let maxDateIso = maxAdvanceDate.toISOString().slice(0, 10);
      let contractStartIso: string | null = null;
      let contractEndIso: string | null = null;

      if (contractId && tx) {
        const contract = await tx.medicalContract.findUnique({
          where: { id: contractId },
          select: { startDate: true, endDate: true, makeupGraceUntil: true },
        });
        if (contract?.startDate) {
          contractStartIso = contract.startDate.toISOString().slice(0, 10);
        }
        const effectiveEnd = contract ? effectiveContractEnd(contract) : null;
        if (effectiveEnd) {
          contractEndIso = effectiveEnd.toISOString().slice(0, 10);
          if (contractEndIso < maxDateIso) maxDateIso = contractEndIso;
        }
      }

      const firstDayIso = new Date(Date.UTC(year, monthIndex, 1))
        .toISOString()
        .slice(0, 10);
      const lastDayIso = new Date(Date.UTC(year, monthIndex, daysInMonth))
        .toISOString()
        .slice(0, 10);

      const occupied =
        tx && this.slotLedger
          ? await this.slotLedger.listOccupied(
              tx,
              doctorId,
              firstDayIso,
              lastDayIso,
            )
          : [];

      const occupiedMap = new Map<string, OccupiedSlot>();
      const familyBusyDays = new Set<string>();
      for (const slot of occupied) {
        occupiedMap.set(`${slot.date}:${slot.slotWindow}`, slot);
      }
      if (contractId) {
        if (
          tx &&
          this.slotLedger &&
          typeof this.slotLedger.listContractBusyDates === 'function'
        ) {
          const busy = await this.slotLedger.listContractBusyDates(
            tx,
            contractId,
            firstDayIso,
            lastDayIso,
          );
          for (const d of busy) familyBusyDays.add(d);
        } else {
          for (const slot of occupied) {
            if (slot.contractId === contractId) {
              familyBusyDays.add(slot.date);
            }
          }
        }
      }

      const { days, nearestAvailableSlot } = this.buildVideoAvailabilityDays({
        year,
        monthIndex,
        daysInMonth,
        todayIso,
        contractStartIso,
        maxDateIso,
        occupiedMap,
        contractId,
        familyBusyDays,
        nowVnMinutes: vnNow.getUTCHours() * 60 + vnNow.getUTCMinutes(),
      });

      return { month, doctorId, maxDateIso, nearestAvailableSlot, days };
    });
  }

  async doctorManualSchedule(
    actor: AuthenticatedUser,
    encounterId: string,
    dto: {
      proposedDate: string;
      slotWindow: 'MORNING' | 'AFTERNOON' | 'EVENING';
    },
  ) {
    return this.repository.transaction(async (session) => {
      const encounter = await session.findEncounter(encounterId);
      if (!encounter) {
        throw new NotFoundException('Không tìm thấy buổi khám');
      }
      if (actor.role === 'DOCTOR') {
        const doc = await session.findDoctorByUserId(actor.id);
        if (!doc || doc.id !== encounter.doctorId) {
          throw new ForbiddenException(
            'Bạn không phải bác sĩ được phân công phụ trách lịch khám này',
          );
        }
      }
      if (
        isVideoOnlySlotWindow(dto.slotWindow) &&
        encounter.encounterType !== EncounterType.TELEHEALTH
      ) {
        throw new BadRequestException(
          'Khung Tối (19:00 - 22:00) chỉ áp dụng cho Tư vấn Video, không áp dụng cho Khám tại nhà.',
        );
      }

      const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
      if (
        tx &&
        typeof (tx as { $executeRaw?: unknown }).$executeRaw === 'function'
      ) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${encounter.doctorId}))`;
      }

      const targetDate = parseDateOnly(dto.proposedDate);
      const nowManual = new Date();
      const targetDeadlineUtc = new Date(
        Date.UTC(
          targetDate.getUTCFullYear(),
          targetDate.getUTCMonth(),
          targetDate.getUTCDate() - 1,
          13, // 20:00 UTC+7 = 13:00 UTC
          0,
          0,
          0,
        ),
      );
      if (nowManual.getTime() > targetDeadlineUtc.getTime()) {
        throw new BadRequestException(
          'Không thể xếp lịch vào ngày hôm nay hoặc quá khứ (phải xếp trước 20:00 tối hôm trước).',
        );
      }
      const dayOff = isDayOffDate(targetDate);
      if (dayOff.isDayOff) {
        throw new BadRequestException(
          dayOff.reason || 'Ngày đã chọn là ngày nghỉ',
        );
      }

      if (tx && this.slotLedger) {
        await this.slotLedger.book(tx, {
          doctorId: encounter.doctorId,
          contractId: encounter.contractId,
          date: dto.proposedDate,
          slotWindow: dto.slotWindow,
          visitType:
            encounter.encounterType === EncounterType.TELEHEALTH
              ? 'VIDEO'
              : 'HOME_VISIT',
          encounterId,
        });
      }

      const parsed = parseEncounterScheduleMeta(encounter);
      const scheduledTime = slotWindowToScheduledTime(dto.slotWindow);
      const updated = await session.updateEncounter(encounterId, {
        scheduledDate: targetDate,
        scheduledTime,
        slotWindow: dto.slotWindow,
        encounterStatus: EncounterStatus.CONFIRMED,
        needsReschedule: false,
        rescheduleNotice: null,
        cancelReason: serializeEncounterScheduleMeta(
          {
            stage: 'DOCTOR_MANUAL_CONFIRMED',
            slotWindow: dto.slotWindow,
            ...(parsed.milestoneIndex !== null
              ? { milestoneIndex: parsed.milestoneIndex }
              : {}),
            ...(parsed.totalMilestones !== null
              ? { totalMilestones: parsed.totalMilestones }
              : {}),
          },
          `Bác sĩ đã xếp lịch thủ công (${formatSlotWindowLabel(dto.slotWindow)})`,
        ),
      });

      await session.createAuditLog(
        actor.id,
        'DOCTOR_MANUAL_SCHEDULE',
        encounterId,
      );
      return enrichEncounterWithScheduleMeta(updated);
    });
  }

  async retryContractAutoSchedule(
    actor: AuthenticatedUser,
    contractId: string,
  ) {
    return this.repository.transaction(async (session) => {
      if (actor.role === 'HEALTHCARE_FACILITY') {
        const fac = await session.findFacilityByUserId(actor.id);
        if (!fac) {
          throw new NotFoundException('Không tìm thấy hồ sơ cơ sở y tế');
        }
        await this.assertFacilityHasOperationalB2bContract(session, fac.id);
      }
      const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
      if (!tx) {
        throw new BaseApiException({
          errorCode:
            AutoScheduleErrorCode.AUTO_SCHEDULE_TRANSACTION_UNAVAILABLE,
          status: HttpStatus.INTERNAL_SERVER_ERROR,
          message:
            'Không mở được phiên xử lý dữ liệu để xếp lịch. Vui lòng thử lại sau.',
        });
      }
      const contract = await tx.medicalContract.findUnique({
        where: { id: contractId },
        select: {
          contractStatus: true,
          doctorId: true,
          homeVisitAddress: true,
          familyUnit: { select: { homeAddress: true } },
        },
      });
      if (!contract) {
        throw new ResourceNotFoundException(
          ContractErrorCode.CONTRACT_NOT_FOUND,
          'Không tìm thấy hợp đồng cần xếp lịch.',
        );
      }
      if (contract.contractStatus !== 'ACTIVE') {
        throw new BaseApiException({
          errorCode: ContractErrorCode.CONTRACT_NOT_ACTIVE,
          status: HttpStatus.BAD_REQUEST,
          message: 'Hợp đồng chưa được kích hoạt nên chưa thể xếp lịch.',
          conditions: [
            {
              code: 'CONTRACT_ACTIVE',
              condition: 'Hợp đồng phải ở trạng thái ACTIVE',
              message: `Hợp đồng đang ở trạng thái ${contract.contractStatus}.`,
            },
          ],
        });
      }
      const missingReasons: string[] = [];
      if (!contract.doctorId) missingReasons.push('Bác sĩ phụ trách');
      if (
        !isValidHomeVisitAddress(contract.homeVisitAddress) &&
        !isValidHomeVisitAddress(contract.familyUnit?.homeAddress)
      ) {
        missingReasons.push('Địa chỉ khám tại nhà');
      }
      if (missingReasons.length > 0) {
        throw new BaseApiException({
          errorCode: AutoScheduleErrorCode.AUTO_SCHEDULE_MISSING_DATA,
          status: HttpStatus.BAD_REQUEST,
          message: `Hợp đồng còn thiếu: ${missingReasons.join(', ')}.`,
          conditions: missingReasons.map((reason) => ({
            code:
              reason === 'Bác sĩ phụ trách'
                ? 'CONTRACT_DOCTOR_REQUIRED'
                : 'HOME_VISIT_ADDRESS_REQUIRED',
            condition: `Hợp đồng phải có ${reason.toLowerCase()}`,
            message: `Hợp đồng chưa có ${reason.toLowerCase()}.`,
          })),
        });
      }
      const autoScheduler = new AutoScheduleFirstVisitService(this.slotLedger);
      const created = await autoScheduler.scheduleOnContractActivated(
        tx,
        contractId,
      );
      await session.createAuditLog(actor.id, 'RETRY_AUTO_SCHEDULE', contractId);
      return {
        scheduledCount: created.length,
        encounters: created.map((e) => enrichEncounterWithScheduleMeta(e)),
      };
    });
  }

  async remindWrapUp(
    actor: AuthenticatedUser,
    encounterId: string,
  ): Promise<{ ok: boolean }> {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên mới có quyền nhắc bác sĩ hoàn tất hồ sơ.',
      );
    }

    return this.runNotifiedTransaction(async (session) => {
      const encounter = await session.findEncounter(encounterId);
      if (!encounter) {
        throw new NotFoundException('Không tìm thấy ca khám.');
      }
      const openStatuses: EncounterStatus[] = [
        EncounterStatus.IN_PROGRESS,
        EncounterStatus.PENDING_RECORD,
        EncounterStatus.WRAP_UP,
      ];
      if (!openStatuses.includes(encounter.encounterStatus)) {
        throw new ConflictException(
          'Chỉ nhắc được các ca khám đang chờ hoàn tất hồ sơ.',
        );
      }
      const doctorUserId = encounter.doctor?.user?.id;
      if (!doctorUserId) {
        throw new NotFoundException('Không tìm thấy bác sĩ phụ trách ca khám.');
      }

      await session.createNotification({
        userId: doctorUserId,
        title: 'Nhắc hoàn tất hồ sơ ca khám',
        content:
          'Quản trị viên nhắc bạn hoàn tất hồ sơ bệnh án của ca khám còn tồn đọng.',
        type: 'ENCOUNTER_WRAP_UP_REMINDER',
        referenceId: encounter.id,
      });
      await session.createAuditLog(
        actor.id,
        'REMIND_ENCOUNTER_WRAP_UP',
        encounterId,
      );
      return { ok: true };
    });
  }

  async recoverVideoEncounter(
    actor: AuthenticatedUser,
    encounterId: string,
    dto: RecoverVideoEncounterDto,
  ) {
    if (actor.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên mới có quyền hồi lượt hoặc hồi buổi Tư vấn Video.',
      );
    }

    return this.runNotifiedTransaction(async (session) => {
      const encounter = await session.findEncounter(encounterId);
      if (!encounter) {
        throw new NotFoundException('Không tìm thấy ca Tư vấn Video.');
      }
      if (encounter.encounterType !== EncounterType.TELEHEALTH) {
        throw new BadRequestException(
          'Chức năng này chỉ áp dụng cho lịch Tư vấn Video (TELEHEALTH).',
        );
      }
      if (encounter.encounterStatus === EncounterStatus.COMPLETED) {
        throw new ConflictException(
          'Ca Tư vấn Video đã hoàn tất, không thể hồi lượt khám.',
        );
      }
      if (
        dto.mode === 'REFUND_ONLY' &&
        encounter.encounterStatus === EncounterStatus.NO_SHOW
      ) {
        throw new ConflictException(
          'Ca Tư vấn Video đã ở trạng thái vắng mặt và lượt khám đã được hoàn trước đó, không thể hoàn thêm.',
        );
      }

      const tx = (session as unknown as { tx?: Prisma.TransactionClient }).tx;
      if (typeof tx?.auditLog?.findFirst === 'function') {
        const priorRecovery = await tx.auditLog.findFirst({
          where: {
            resourceType: 'Encounter',
            resourceId: encounterId,
            action: { in: ['RECOVER_VIDEO_REFUND', 'RECOVER_VIDEO_MAKEUP'] },
          },
          select: { id: true },
        });
        if (priorRecovery) {
          throw new ConflictException(
            'Ca Tư vấn Video này đã được Admin hồi lượt hoặc tạo buổi khám bù trước đó.',
          );
        }
      }

      if (tx && this.slotLedger) {
        await this.slotLedger.releaseEncounter(tx, encounterId);
      }

      const settleIfNeeded = async () => {
        if (
          encounter.encounterStatus !== EncounterStatus.NO_SHOW &&
          encounter.encounterStatus !== EncounterStatus.CANCELLED
        ) {
          await session.updateEncounter(encounterId, {
            encounterStatus: EncounterStatus.NO_SHOW,
            cancelReason: dto.reason.trim(),
          });
        }
      };

      const familyRepId = encounter.contract?.familyUnit?.representativeUserId;
      const doctorUserId = encounter.doctor?.user?.id;
      const vnOldDate = this.formatVnDateShort(
        encounter.scheduledDate.toISOString().slice(0, 10),
      );

      if (dto.mode === 'REFUND_ONLY') {
        await settleIfNeeded();
        const videoPolicy =
          (
            encounter.contract as {
              servicePackage?: { videoQuotaPolicy?: string | null } | null;
            }
          )?.servicePackage?.videoQuotaPolicy ?? 'FIXED';
        const refunded = videoPolicy === 'FIXED';
        if (refunded) {
          await session.refundTelehealthQuota(encounter.contractId);
        }
        await session.createAuditLog(actor.id, 'RECOVER_VIDEO_REFUND', encounterId);

        const notifications: Prisma.NotificationUncheckedCreateInput[] = [];
        if (familyRepId) {
          notifications.push({
            userId: familyRepId,
            title: 'Admin đã hồi lại lượt Tư vấn Video cho gia đình',
            content: `Buổi Tư vấn Video ngày ${vnOldDate} đã được Admin xác nhận bồi hoàn${refunded ? ' (+1 lượt vào hợp đồng)' : ''}. Lý do: ${dto.reason.trim()}`,
            type: 'ENCOUNTER_CANCELLED',
            referenceId: encounterId,
          });
        }
        if (doctorUserId && doctorUserId !== familyRepId) {
          notifications.push({
            userId: doctorUserId,
            title: 'Admin đã xử lý hồi lượt ca Tư vấn Video',
            content: `Buổi Tư vấn Video ngày ${vnOldDate} đã được Admin đóng và bồi hoàn lượt cho gia đình. Lý do: ${dto.reason.trim()}`,
            type: 'ENCOUNTER_CANCELLED',
            referenceId: encounterId,
          });
        }
        if (notifications.length > 0) {
          await session.createNotifications(notifications);
        }

        return {
          mode: 'REFUND_ONLY' as const,
          recoveredEncounterId: encounterId,
          refunded,
          makeupEncounter: null,
        };
      }

      // mode === 'RESCHEDULE_MAKEUP'
      await settleIfNeeded();

      let pickedDate: Date | null = null;
      let pickedWindow: SlotWindowName = 'MORNING';
      let pickedTime: Date | null = null;

      if (dto.targetDate) {
        const parsedDate = parseDateOnly(dto.targetDate);
        const dayOff = isDayOffDate(parsedDate);
        if (dayOff.isDayOff) {
          throw new BadRequestException(
            dayOff.reason || 'Ngày hồi buổi khám đã chọn là ngày nghỉ.',
          );
        }
        const resolvedTimeStr =
          dto.scheduledTime?.trim() ||
          (dto.slotWindow === 'EVENING'
            ? '19:30'
            : dto.slotWindow === 'AFTERNOON'
              ? '14:00'
              : '09:00');
        const resolvedTime = parseTimeToDate(resolvedTimeStr);
        pickedWindow =
          dto.slotWindow ?? mapTimeToSlotWindow(resolvedTime);
        const conflict = await this.checkEncounterSlotConflict(
          session,
          encounter.doctorId,
          parsedDate,
          resolvedTime,
          encounterId,
        );
        if (conflict.hasConflict) {
          throw new ConflictException(conflict.reason);
        }
        pickedDate = parsedDate;
        pickedTime = resolvedTime;
      } else {
        const contractRange = encounter.contract as unknown as {
          endDate?: Date | null;
        };
        const nowUtc = new Date();
        const vnNow = new Date(nowUtc.getTime() + 7 * 60 * 60 * 1000);
        const tomorrowIso = new Date(
          Date.UTC(
            vnNow.getUTCFullYear(),
            vnNow.getUTCMonth(),
            vnNow.getUTCDate() + 1,
          ),
        );
        const maxEnd = contractRange?.endDate
          ? new Date(contractRange.endDate)
          : new Date(tomorrowIso.getTime() + 30 * 86_400_000);

        for (
          let cursor = new Date(tomorrowIso);
          cursor <= maxEnd;
          cursor = new Date(cursor.getTime() + 86_400_000)
        ) {
          if (isDayOffDate(cursor).isDayOff) continue;
          const overlaps = await session.findDoctorOverlappingEncounters(
            encounter.doctorId,
            cursor,
            encounterId,
          );
          const busyWindows = new Set(
            overlaps.map((o) =>
              o.slotWindow === 'AFTERNOON' ||
              o.slotWindow === 'EVENING' ||
              o.slotWindow === 'MORNING'
                ? o.slotWindow
                : mapTimeToSlotWindow(o.scheduledTime),
            ),
          );
          for (const win of ['MORNING', 'AFTERNOON', 'EVENING'] as const) {
            if (!busyWindows.has(win)) {
              pickedDate = cursor;
              pickedWindow = win;
              pickedTime = parseTimeToDate(
                win === 'MORNING'
                  ? '09:00'
                  : win === 'EVENING'
                    ? '19:30'
                    : '14:00',
              );
              break;
            }
          }
          if (pickedDate) break;
        }
      }

      if (!pickedDate || !pickedTime) {
        throw new ConflictException(
          'Không tìm thấy khung giờ trống phù hợp để tạo buổi Tư vấn Video bù. Vui lòng chọn ngày cụ thể hoặc dùng chế độ hoàn lượt.',
        );
      }

      const participantIds = (encounter.participants ?? []).map(
        (p: { patientId: string }) => p.patientId,
      );
      const pickedDateStr = pickedDate.toISOString().slice(0, 10);
      const pickedTimeStr = pickedTime.toISOString().slice(11, 16);

      const makeup = await session.createEncounter({
        contractId: encounter.contractId,
        doctorId: encounter.doctorId,
        encounterType: EncounterType.TELEHEALTH,
        category: encounter.category,
        visitScope: encounter.visitScope,
        scheduledDate: pickedDate,
        scheduledTime: pickedTime,
        slotWindow: pickedWindow,
        encounterStatus: EncounterStatus.CONFIRMED,
        confirmedAt: new Date(),
        cancelReason: serializeEncounterScheduleMeta(
          { stage: 'AUTO_CONFIRMED', slotWindow: pickedWindow },
          `Buổi Tư vấn Video bù do Admin tạo lại từ ca ${encounterId.slice(0, 8)}: ${dto.reason.trim()}`,
        ),
        ...(participantIds.length > 0
          ? {
              participants: {
                create: participantIds.map((patientId: string) => ({ patientId })),
              },
            }
          : {}),
      });

      if (tx && this.slotLedger) {
        await this.slotLedger.book(tx, {
          doctorId: encounter.doctorId,
          contractId: encounter.contractId,
          date: pickedDateStr,
          slotWindow: pickedWindow,
          visitType: 'VIDEO',
          encounterId: makeup.id,
        });
      }

      await session.createAuditLog(actor.id, 'RECOVER_VIDEO_MAKEUP', encounterId);

      const vnNewDate = this.formatVnDateShort(pickedDateStr);
      const makeupNotifications: Prisma.NotificationUncheckedCreateInput[] = [];
      if (familyRepId) {
        makeupNotifications.push({
          userId: familyRepId,
          title: 'Admin đã hồi buổi Tư vấn Video mới cho gia đình',
          content: `Buổi Tư vấn Video bù mới cho ca ngày ${vnOldDate} đã được xếp vào lúc ${pickedTimeStr} ngày ${vnNewDate}. Lý do: ${dto.reason.trim()}`,
          type: 'ENCOUNTER_CONFIRMED',
          referenceId: makeup.id,
        });
      }
      if (doctorUserId && doctorUserId !== familyRepId) {
        makeupNotifications.push({
          userId: doctorUserId,
          title: 'Admin đã xếp lại buổi Tư vấn Video bù mới',
          content: `Buổi Tư vấn Video bù mới cho ca ngày ${vnOldDate} đã được xếp vào lúc ${pickedTimeStr} ngày ${vnNewDate}. Lý do: ${dto.reason.trim()}`,
          type: 'ENCOUNTER_CONFIRMED',
          referenceId: makeup.id,
        });
      }
      if (makeupNotifications.length > 0) {
        await session.createNotifications(makeupNotifications);
      }

      return {
        mode: 'RESCHEDULE_MAKEUP' as const,
        recoveredEncounterId: encounterId,
        refunded: false,
        makeupEncounter: enrichEncounterWithScheduleMeta(makeup),
      };
    });
  }
}
