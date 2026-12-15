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

describe('ReviewsServiceImpl – xem chi tiết đánh giá (Admin/CSYT)', () => {
  const doctorId = '22222222-2222-4222-8222-222222222222';
  const admin: AuthenticatedUser = { id: 'admin-1', role: 'ADMIN', familyUnitId: null };
  const facility: AuthenticatedUser = {
    id: 'user-fac-1',
    role: 'HEALTHCARE_FACILITY',
    familyUnitId: null,
  };
  let findDoctorFacilityId: jest.Mock;
  let findFacilityIdByUserId: jest.Mock;
  let listDoctorReviewsDetailed: jest.Mock;
  let service: ReviewsServiceImpl;

  beforeEach(() => {
    findDoctorFacilityId = jest.fn().mockResolvedValue('fac-1');
    findFacilityIdByUserId = jest.fn().mockResolvedValue('fac-1');
    listDoctorReviewsDetailed = jest.fn().mockResolvedValue({
      total: 1,
      rows: [
        {
          id: 'rev-1',
          encounterId,
          ratingStars: 4,
          reviewComment: 'Tận tình',
          createdAt: new Date('2026-12-01T00:00:00Z'),
          familyUnit: { representativeUser: { fullName: 'Nguyễn Văn An' } },
          encounter: {
            contract: {
              contractNumber: 'HD-001',
              careGroupName: 'Gia đình An',
              servicePackage: { packageName: 'Gói Đồng Hành' },
            },
          },
        },
      ],
    });
    const session = {
      findDoctorFacilityId,
      findFacilityIdByUserId,
      listDoctorReviewsDetailed,
    } as unknown as ReviewsSession;
    service = new ReviewsServiceImpl({
      transaction: (work) => work(session),
    } as IReviewsRepository);
  });

  it('Admin xem được họ tên đầy đủ của gia đình đánh giá', async () => {
    const res = await service.listDoctorReviewsForOversight(admin, doctorId, {});
    expect(res.items[0]).toMatchObject({
      familyRepresentativeName: 'Nguyễn Văn An',
      careGroupName: 'Gia đình An',
      ratingStars: 4,
      comment: 'Tận tình',
    });
    expect(res.meta).toEqual({ total: 1, page: 1, limit: 5, totalPages: 1 });
  });

  it('CSYT chỉ xem được bác sĩ thuộc cơ sở của mình', async () => {
    await expect(
      service.listDoctorReviewsForOversight(facility, doctorId, {}),
    ).resolves.toBeDefined();
    findFacilityIdByUserId.mockResolvedValue('fac-other');
    await expect(
      service.listDoctorReviewsForOversight(facility, doctorId, {}),
    ).rejects.toThrow(/Không tìm thấy bác sĩ/);
  });

  it('chặn bác sĩ và gia đình xem chi tiết đánh giá', async () => {
    await expect(
      service.listDoctorReviewsForOversight(
        { id: 'doc', role: 'DOCTOR', familyUnitId: null },
        doctorId,
        {},
      ),
    ).rejects.toThrow(/Chỉ Admin hoặc cơ sở y tế/);
    await expect(
      service.listDoctorReviewsForOversight(familyUser, doctorId, {}),
    ).rejects.toThrow(/Chỉ Admin hoặc cơ sở y tế/);
    expect(listDoctorReviewsDetailed).not.toHaveBeenCalled();
  });
});
