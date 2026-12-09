import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  REVIEWS_REPOSITORY_TOKEN,
  type IReviewsRepository,
} from '../../repositories/interfaces/reviews.repository.interface';
import type { IReviewsService } from '../interfaces/reviews.service.interface';
import type { AuthenticatedUser } from '../../../../core/auth/authenticated-request';
import type {
  SubmitDoctorReviewDto,
  UpdateDoctorReviewDto,
} from '../../dtos/submit-doctor-review.dto';
@Injectable()
export class ReviewsServiceImpl implements IReviewsService {
  constructor(
    @Inject(REVIEWS_REPOSITORY_TOKEN)
    private readonly repository: IReviewsRepository,
  ) {}
  submitDoctorReview(actor: AuthenticatedUser, dto: SubmitDoctorReviewDto) {
    if (actor.role !== 'FAMILY_REP')
      throw new ForbiddenException(
        'Only the family representative can submit reviews',
      );
    return this.repository.transaction(async (session) => {
      const encounter = await session.findEncounter(dto.encounterId);
      if (!encounter || encounter.contract.familyId !== actor.familyUnitId)
        throw new NotFoundException('Encounter not found');
      // Cho phép gia đình đánh giá ngay cả khi ca khám chưa chuyển sang COMPLETED,
      // chỉ chặn các ca chưa xác nhận / đã hủy / vắng mặt / đang tranh chấp, mỗi buổi đúng một lần.
      if (
        ['REQUESTED', 'CANCELLED', 'NO_SHOW', 'DISPUTED'].includes(
          encounter.encounterStatus,
        )
      )
        throw new ConflictException('This encounter status cannot be reviewed');
      if (await session.findReview(encounter.id))
        throw new ConflictException('This encounter already has a review');
      const review = await session.createReview({
        encounterId: encounter.id,
        familyId: encounter.contract.familyId,
        doctorId: encounter.doctorId,
        ratingStars: dto.ratingStars,
        reviewComment: dto.reviewComment,
      });
      await session.updateDoctorRating(encounter.doctorId);
      await session.recordReviewAudit(
        actor.id,
        review.id,
        encounter.doctor.userId,
      );
      return review;
    });
  }

  async updateDoctorReview(
    actor: AuthenticatedUser,
    encounterId: string,
    dto: UpdateDoctorReviewDto,
  ) {
    if (actor.role !== 'FAMILY_REP')
      throw new ForbiddenException(
        'Chỉ đại diện hộ gia đình mới có thể chỉnh sửa đánh giá.',
      );
    return this.repository.transaction(async (session) => {
      const encounter = await session.findEncounter(encounterId);
      if (!encounter || encounter.contract.familyId !== actor.familyUnitId)
        throw new NotFoundException('Không tìm thấy buổi khám.');
      const existing = await session.findReview(encounter.id);
      if (!existing)
        throw new NotFoundException('Buổi khám này chưa có đánh giá để chỉnh sửa.');
      const updated = await session.updateReview(encounter.id, {
        ratingStars: dto.ratingStars,
        reviewComment: dto.reviewComment,
      });
      await session.updateDoctorRating(encounter.doctorId);
      await session.recordReviewAudit(
        actor.id,
        updated.id,
        encounter.doctor.userId,
        'UPDATE_DOCTOR_REVIEW',
      );
      return updated;
    });
  }
}
