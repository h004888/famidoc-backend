import type { Gender } from '@prisma/client';

export type ProfileMissingField = 'dateOfBirth' | 'gender';

export interface ProfileCompleteness {
  isComplete: boolean;
  missing: ProfileMissingField[];
}

export const VALID_BLOOD_TYPES = new Set([
  'A',
  'B',
  'AB',
  'O',
  'A+',
  'A-',
  'B+',
  'B-',
  'AB+',
  'AB-',
  'O+',
  'O-',
]);

const PATIENT_NAME_ALLOWED_REGEX = /^[\p{L}\s'.-]+$/u;
const PATIENT_NAME_LETTER_REGEX = /\p{L}/gu;

export function isValidPatientFullName(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length < 5 || trimmed.length > 100) return false;
  if (!PATIENT_NAME_ALLOWED_REGEX.test(trimmed)) return false;
  const letters = trimmed.match(PATIENT_NAME_LETTER_REGEX);
  return Boolean(letters && letters.length >= 5);
}

export function isValidBloodType(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (VALID_BLOOD_TYPES.has(trimmed.toUpperCase())) return true;
  if (trimmed.length < 2 || trimmed.length > 50) return false;
  return /\p{L}/u.test(trimmed);
}

export function computeProfileCompleteness(patient: {
  dateOfBirth: Date | string | null;
  gender: Gender | null;
}): ProfileCompleteness {
  const missing: ProfileMissingField[] = [];
  if (!patient.dateOfBirth) missing.push('dateOfBirth');
  if (!patient.gender) missing.push('gender');
  return {
    isComplete: missing.length === 0,
    missing,
  };
}

export function isFutureBirthDate(rawDate: string): boolean {
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return false;
  const dobIso = parsed.toISOString().slice(0, 10);
  const todayVn = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(new Date());
  return dobIso > todayVn;
}

/** Chưa đủ `minAgeYears` tuổi tính theo ngày lịch Việt Nam (UTC+7). */
export function isYoungerThan(rawDate: string, minAgeYears: number): boolean {
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return false;
  const dobIso = parsed.toISOString().slice(0, 10);
  const todayVn = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(new Date());
  const maxYear = Number(todayVn.slice(0, 4)) - minAgeYears;
  const maxDobIso = `${String(maxYear).padStart(4, '0')}${todayVn.slice(4)}`;
  return dobIso > maxDobIso;
}

export function isBirthDateTooOld(rawDate: string, maxAgeYears = 120): boolean {
  const parsed = new Date(rawDate);
  if (Number.isNaN(parsed.getTime())) return false;
  const dobIso = parsed.toISOString().slice(0, 10);
  const todayVn = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
  }).format(new Date());
  const minYear = Number(todayVn.slice(0, 4)) - maxAgeYears;
  const minDobIso = `${String(minYear).padStart(4, '0')}${todayVn.slice(4)}`;
  return dobIso < minDobIso;
}
