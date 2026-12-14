import { Prisma, type DoctorReview } from '@prisma/client';
export const REVIEW_ENCOUNTER_INCLUDE = {
  contract: { select: { familyId: true } },
  doctor: true,
} as const;
export type ReviewEncounter = Prisma.EncounterGetPayload<{
  include: typeof REVIEW_ENCOUNTER_INCLUDE;
}>;
export const REVIEWS_REPOSITORY_TOKEN = Symbol('IReviewsRepository');
export interface ReviewsSession {
  findEncounter(id: string): Promise<ReviewEncounter | null>;
  findReview(encounterId: string): Promise<DoctorReview | null>;
  createReview(
    data: Prisma.DoctorReviewUncheckedCreateInput,
  ): Promise<DoctorReview>;
  updateReview(
    encounterId: string,
    data: { ratingStars: number; reviewComment?: string | null },
  ): Promise<DoctorReview>;
  updateDoctorRating(doctorId: string): Promise<void>;
  findDoctorFacilityId(doctorId: string): Promise<string | null | undefined>;
  findFacilityIdByUserId(userId: string): Promise<string | null>;
  listDoctorReviewsDetailed(
    doctorId: string,
    options: { skip: number; take: number; rating?: number },
  ): Promise<{ total: number; rows: DoctorReviewOversightRow[] }>;
  recordReviewAudit(
    actorId: string,
    reviewId: string,
    doctorUserId: string,
    action?: 'SUBMIT_DOCTOR_REVIEW' | 'UPDATE_DOCTOR_REVIEW',
  ): Promise<void>;
}
export interface DoctorReviewOversightRow {
  id: string;
  encounterId: string;
  ratingStars: number;
  reviewComment: string | null;
  createdAt: Date;
  familyUnit: {
    representativeUser: { fullName: string | null } | null;
  } | null;
  encounter: {
    contract: {
      contractNumber: string | null;
      careGroupName: string | null;
      servicePackage: { packageName: string | null } | null;
    } | null;
  } | null;
}
export interface IReviewsRepository {
  transaction<T>(work: (session: ReviewsSession) => Promise<T>): Promise<T>;
}
