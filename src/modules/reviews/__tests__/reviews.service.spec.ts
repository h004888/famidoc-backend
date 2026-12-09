import type { AuthenticatedUser } from '../../../core/auth/authenticated-request';
import type {
  IReviewsRepository,
  ReviewsSession,
} from '../repositories/interfaces/reviews.repository.interface';
import { ReviewsServiceImpl } from '../services/impl/reviews.service.impl';

const familyUser: AuthenticatedUser = {
  id: 'user-family-1',
  role: 'FAMILY_REP',
  familyUnitId: 'family-1',
};

const encounterId = '11111111-1111-4111-8111-111111111111';

describe('ReviewsServiceImpl – submit & update doctor review', () => {
  let findReview: jest.Mock;
  let updateReview: jest.Mock;
  let updateDoctorRating: jest.Mock;
  let recordReviewAudit: jest.Mock;
  let service: ReviewsServiceImpl;

  beforeEach(() => {
    findReview = jest.fn();
    updateReview = jest.fn().mockResolvedValue({
      id: 'rev-1',
      encounterId,
      ratingStars: 3,
      reviewComment: 'Cần cải thiện giờ hẹn',
    });
    updateDoctorRating = jest.fn().mockResolvedValue(undefined);
    recordReviewAudit = jest.fn().mockResolvedValue(undefined);

    const session = {
      findEncounter: jest.fn().mockResolvedValue({
        id: encounterId,
        doctorId: 'doc-1',
        encounterStatus: 'COMPLETED',
        contract: { familyId: 'family-1' },
        doctor: { id: 'doc-1', userId: 'user-doc-1' },
      }),
      findReview,
      createReview: jest.fn().mockResolvedValue({
        id: 'rev-1',
        encounterId,
        ratingStars: 5,
        reviewComment: 'Rất tốt',
      }),
      updateReview,
      updateDoctorRating,
      recordReviewAudit,
    } as unknown as ReviewsSession;

    const repo: IReviewsRepository = {
      transaction: (work) => work(session),
    };
    service = new ReviewsServiceImpl(repo);
  });

  it('updateDoctorReview cập nhật số sao + nhận xét và tính lại ratingAvg của bác sĩ', async () => {
    findReview.mockResolvedValue({
      id: 'rev-1',
      encounterId,
      ratingStars: 5,
    });

    const updated = await service.updateDoctorReview(familyUser, encounterId, {
      ratingStars: 3,
      reviewComment: 'Cần cải thiện giờ hẹn',
    });

    expect(updated.ratingStars).toBe(3);
    expect(updateReview).toHaveBeenCalledWith(encounterId, {
      ratingStars: 3,
      reviewComment: 'Cần cải thiện giờ hẹn',
    });
    expect(updateDoctorRating).toHaveBeenCalledWith('doc-1');
    expect(recordReviewAudit).toHaveBeenCalledWith(
      'user-family-1',
      'rev-1',
      'user-doc-1',
      'UPDATE_DOCTOR_REVIEW',
    );
  });

  it('updateDoctorReview trả 404 nếu buổi khám chưa từng có đánh giá', async () => {
    findReview.mockResolvedValue(null);

    await expect(
      service.updateDoctorReview(familyUser, encounterId, {
        ratingStars: 3,
      }),
    ).rejects.toThrow(/chưa có đánh giá/);
    expect(updateReview).not.toHaveBeenCalled();
  });

  it('updateDoctorReview chặn vai trò không phải FAMILY_REP', async () => {
    await expect(
      service.updateDoctorReview(
        { id: 'doc', role: 'DOCTOR', familyUnitId: null },
        encounterId,
        { ratingStars: 4 },
      ),
    ).rejects.toThrow(/Chỉ đại diện hộ gia đình/);
  });
});
