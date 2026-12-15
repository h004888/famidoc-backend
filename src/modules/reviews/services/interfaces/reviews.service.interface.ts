import type { DoctorReview } from '@prisma/client';
import type { LookupDoctorReviewsQueryDto } from '../../../public/dtos/public-doctor-reviews.dto';
import type { DoctorReviewOversightResponseDto } from '../../dtos/doctor-review-oversight.dto';
import type { AuthenticatedUser } from '../../../../core/auth/authenticated-request';
import type {
  SubmitDoctorReviewDto,
  UpdateDoctorReviewDto,
} from '../../dtos/submit-doctor-review.dto';
export const REVIEWS_SERVICE_TOKEN = Symbol('IReviewsService');
export interface IReviewsService {
  submitDoctorReview(
    actor: AuthenticatedUser,
    dto: SubmitDoctorReviewDto,
  ): Promise<DoctorReview>;
  updateDoctorReview(
    actor: AuthenticatedUser,
    encounterId: string,
    dto: UpdateDoctorReviewDto,
  ): Promise<DoctorReview>;
  listDoctorReviewsForOversight(
    actor: AuthenticatedUser,
    doctorId: string,
    query: LookupDoctorReviewsQueryDto,
  ): Promise<DoctorReviewOversightResponseDto>;
}
