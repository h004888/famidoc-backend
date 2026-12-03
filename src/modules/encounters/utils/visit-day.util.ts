import { HttpStatus } from '@nestjs/common';
import { EncounterRecordErrorCode } from '../../../core/constants/error-codes.constant';
import { BaseApiException } from '../../../core/exceptions/api.exception';

const VIETNAM_TIME_OFFSET_MS = 7 * 60 * 60 * 1000;

export function toVietnamDateKey(date: Date): string {
  return new Date(date.getTime() + VIETNAM_TIME_OFFSET_MS)
    .toISOString()
    .slice(0, 10);
}

export function getScheduledDateKey(scheduledDate: Date): string {
  return scheduledDate.toISOString().slice(0, 10);
}

export function isVisitDayReached(
  scheduledDate: Date,
  now: Date = new Date(),
): boolean {
  return toVietnamDateKey(now) >= getScheduledDateKey(scheduledDate);
}

export function formatVisitDayVi(scheduledDate: Date): string {
  const [y, m, d] = getScheduledDateKey(scheduledDate).split('-');
  return `${d}/${m}/${y}`;
}

export function throwVisitNotStarted(scheduledDate: Date): never {
  const msg = `Chưa đến ngày khám (${formatVisitDayVi(scheduledDate)}), chưa thể ghi thông tin buổi khám.`;
  throw new BaseApiException({
    errorCode: EncounterRecordErrorCode.VISIT_NOT_STARTED,
    status: HttpStatus.CONFLICT,
    message: msg,
    detail: msg,
    conditions: [
      {
        code: 'VISIT_NOT_STARTED',
        condition: 'Buổi khám phải đến ngày hẹn',
        message: msg,
      },
    ],
  });
}

/** Lượt khám tại nhà chỉ mở khóa Sổ khám sau khi gia đình xác nhận bác sĩ đã đến. */
export function assertHomeVisitArrivalConfirmed(visit: {
  encounterType?: string | null;
  familyConfirmedArrivalAt?: Date | string | null;
}): void {
  if (visit.encounterType !== 'HOME_VISIT' || visit.familyConfirmedArrivalAt) {
    return;
  }
  const msg =
    'Cần đại diện gia đình xác nhận bác sĩ đã có mặt tại nhà trước khi mở khóa Sổ khám.';
  throw new BaseApiException({
    errorCode: EncounterRecordErrorCode.ARRIVAL_CONFIRMATION_REQUIRED,
    status: HttpStatus.CONFLICT,
    message: msg,
    detail: msg,
    conditions: [
      {
        code: EncounterRecordErrorCode.ARRIVAL_CONFIRMATION_REQUIRED,
        condition:
          'Gia đình phải xác nhận bác sĩ đã đến thăm khám trước khi mở khóa Sổ khám',
        message: msg,
      },
    ],
  });
}

/** Ca khám đã kết thúc hoặc bị khóa (khiếu nại/vắng mặt/đã hủy/đã hoàn tất). */
export function throwVisitRecordLocked(msg: string): never {
  throw new BaseApiException({
    errorCode: EncounterRecordErrorCode.VISIT_RECORD_LOCKED,
    status: HttpStatus.CONFLICT,
    message: msg,
    detail: msg,
    conditions: [
      {
        code: EncounterRecordErrorCode.VISIT_RECORD_LOCKED,
        condition:
          'Ca khám không ở trạng thái bị khóa (khiếu nại/vắng mặt/đã hủy/đã hoàn tất)',
        message: msg,
      },
    ],
  });
}
