// Chuyển ca khám ra khỏi DISPUTED theo phán quyết khiếu nại "bác sĩ không đến".
// Giả định nghiệp vụ:
// - WARNING / SERVICE_CORRECTION: xác nhận có vi phạm → bác sĩ vắng mặt → NO_SHOW, hoàn lượt đã trừ khi xác nhận ca.
// - NO_VIOLATION / REFERRED_TO_FACILITY: nền tảng không xác lập vi phạm → coi như ca đã diễn ra,
//   trở lại làn hồ sơ bình thường: COMPLETED nếu bác sĩ đã hoàn tất hồ sơ, ngược lại PENDING_RECORD.
export const DOCTOR_ABSENT_VIOLATION_OUTCOMES = [
  'WARNING',
  'SERVICE_CORRECTION',
] as const;

export interface DisputedEncounterSnapshot {
  encounterType: string;
  doctorCompletedAt: Date | null;
}

export interface DisputedEncounterResolution {
  status: 'NO_SHOW' | 'COMPLETED' | 'PENDING_RECORD';
  refundQuota: boolean;
}

export function resolveDoctorAbsentEncounter(
  outcome: string | null | undefined,
  encounter: DisputedEncounterSnapshot,
): DisputedEncounterResolution {
  if (
    outcome &&
    (DOCTOR_ABSENT_VIOLATION_OUTCOMES as readonly string[]).includes(outcome)
  ) {
    return { status: 'NO_SHOW', refundQuota: true };
  }
  return {
    status: encounter.doctorCompletedAt ? 'COMPLETED' : 'PENDING_RECORD',
    refundQuota: false,
  };
}
