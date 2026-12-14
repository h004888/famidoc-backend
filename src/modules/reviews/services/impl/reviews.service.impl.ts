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
import type { LookupDoctorReviewsQueryDto } from '../../../public/dtos/public-doctor-reviews.dto';
import type { DoctorReviewOversightResponseDto } from '../../dtos/doctor-review-oversight.dto';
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
        'Chỉ người đại diện gia đình mới được gửi đánh giá',
      );
    return this.repository.transaction(async (session) => {
      const encounter = await session.findEncounter(dto.encounterId);
      if (!encounter || encounter.contract.familyId !== actor.familyUnitId)
        throw new NotFoundException('Không tìm thấy buổi khám');
      // Cho phép gia đình đánh giá ngay cả khi ca khám chưa chuyển sang COMPLETED,
      // chỉ chặn các ca chưa xác nhận / đã hủy / vắng mặt / đang tranh chấp, mỗi buổi đúng một lần.
      if (
        ['REQUESTED', 'CANCELLED', 'NO_SHOW', 'DISPUTED'].includes(
          encounter.encounterStatus,
        )
      )
        throw new ConflictException('Trạng thái buổi khám này chưa thể đánh giá');
      if (await session.findReview(encounter.id))
        throw new ConflictException('Buổi khám này đã có đánh giá');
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

  // Admin và CSYT xem chi tiết từng đánh giá kèm họ tên đầy đủ của gia đình để nhắc nhở, hỗ trợ bác sĩ.
  async listDoctorReviewsForOversight(
    actor: AuthenticatedUser,
    doctorId: string,
    query: LookupDoctorReviewsQueryDto,
  ): Promise<DoctorReviewOversightResponseDto> {
    if (actor.role !== 'ADMIN' && actor.role !== 'HEALTHCARE_FACILITY')
      throw new ForbiddenException(
        'Chỉ Admin hoặc cơ sở y tế mới được xem chi tiết đánh giá của bác sĩ.',
      );
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(50, Math.max(1, query.limit || 5));
    return this.repository.transaction(async (session) => {
      const doctorFacilityId = await session.findDoctorFacilityId(doctorId);
      if (doctorFacilityId === undefined)
        throw new NotFoundException('Không tìm thấy bác sĩ.');
      if (actor.role === 'HEALTHCARE_FACILITY') {
        const facilityId = await session.findFacilityIdByUserId(actor.id);
        if (!facilityId || facilityId !== doctorFacilityId)
          throw new NotFoundException('Không tìm thấy bác sĩ.');
      }
      const { total, rows } = await session.listDoctorReviewsDetailed(
        doctorId,
        { skip: (page - 1) * limit, take: limit, rating: query.rating },
      );
      return {
        items: rows.map((row) => ({
          id: row.id,
          encounterId: row.encounterId,
          familyRepresentativeName:
            row.familyUnit?.representativeUser?.fullName?.trim() ||
            'Hộ gia đình',
          careGroupName: row.encounter?.contract?.careGroupName ?? null,
          contractNumber: row.encounter?.contract?.contractNumber ?? null,
          packageName:
            row.encounter?.contract?.servicePackage?.packageName ?? null,
          ratingStars: row.ratingStars,
          comment: row.reviewComment,
          createdAt: row.createdAt,
        })),
        meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 1 },
      };
    });
  }
}
