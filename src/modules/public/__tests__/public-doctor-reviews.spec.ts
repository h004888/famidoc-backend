import 'reflect-metadata';
import { PublicController } from '../controllers/public.controller';
import { PublicServiceImpl } from '../services/impl/public.service.impl';

describe('Nội dung đánh giá bác sĩ không còn công khai', () => {
  it('PublicController không còn endpoint liệt kê đánh giá bác sĩ', () => {
    expect(
      (PublicController.prototype as unknown as Record<string, unknown>)
        .getDoctorReviews,
    ).toBeUndefined();
  });

  it('PublicServiceImpl không còn phương thức liệt kê đánh giá bác sĩ', () => {
    expect(
      (PublicServiceImpl.prototype as unknown as Record<string, unknown>)
        .getDoctorReviews,
    ).toBeUndefined();
  });
});
