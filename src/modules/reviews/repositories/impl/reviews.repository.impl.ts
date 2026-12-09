import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../../core/database/prisma.service';
import { serializable } from '../../../../core/database/prisma-transaction';
import { writeBusinessAudit } from '../../../../core/business/business-helpers';
import {
  REVIEW_ENCOUNTER_INCLUDE,
  type IReviewsRepository,
  type ReviewsSession,
} from '../interfaces/reviews.repository.interface';
@Injectable()
export class ReviewsRepositoryImpl implements IReviewsRepository {
  constructor(private readonly prisma: PrismaService) {}
  transaction<T>(work: (session: ReviewsSession) => Promise<T>) {
    return serializable(this.prisma, (tx) =>
      work(new PrismaReviewsSession(tx)),
    );
  }
}
class PrismaReviewsSession implements ReviewsSession {
  constructor(private readonly tx: Prisma.TransactionClient) {}
  findEncounter(id: string) {
    return this.tx.encounter.findUnique({
      where: { id },
      include: REVIEW_ENCOUNTER_INCLUDE,
    });
  }
  findReview(encounterId: string) {
    return this.tx.doctorReview.findUnique({ where: { encounterId } });
  }
  createReview(data: Prisma.DoctorReviewUncheckedCreateInput) {
    return this.tx.doctorReview.create({ data });
  }
  updateReview(
    encounterId: string,
    data: { ratingStars: number; reviewComment?: string | null },
  ) {
    return this.tx.doctorReview.update({
      where: { encounterId },
      data,
    });
  }
  async updateDoctorRating(doctorId: string) {
    // Tính lại từ các đánh giá đã lưu. Không lấy điểm trung bình do client gửi.
    const scores = await this.tx.doctorReview.aggregate({
      where: { doctorId },
      _avg: { ratingStars: true },
      _count: true,
    });
    await this.tx.doctor.update({
      where: { id: doctorId },
      data: {
        ratingAvg: scores._avg.ratingStars ?? 5,
        totalReviews: scores._count,
      },
    });
  }
  async recordReviewAudit(
    actorId: string,
    reviewId: string,
    doctorUserId: string,
    action:
      | 'SUBMIT_DOCTOR_REVIEW'
      | 'UPDATE_DOCTOR_REVIEW' = 'SUBMIT_DOCTOR_REVIEW',
  ) {
    await writeBusinessAudit(
      this.tx,
      actorId,
      action,
      'doctor_reviews',
      reviewId,
    );
    const isUpdate = action === 'UPDATE_DOCTOR_REVIEW';
    await this.tx.notification.create({
      data: {
        userId: doctorUserId,
        title: isUpdate ? 'Đánh giá đã được cập nhật' : 'Có đánh giá mới',
        content: isUpdate
          ? 'Gia đình vừa cập nhật lại đánh giá sau buổi khám.'
          : 'Gia đình đã gửi đánh giá sau buổi khám.',
        type: 'DOCTOR_REVIEW',
        referenceId: reviewId,
      },
    });
  }
}
