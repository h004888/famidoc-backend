import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { firstValueFrom, throwError } from 'rxjs';
import { ValidationException } from '../../exceptions/api.exception';
import { UploadSizeLimitMessage } from '../upload-size-limit.interceptor';

const run = (error: Error) => {
  const Interceptor = UploadSizeLimitMessage('avatar', 'Ảnh tối đa 5 MB.');
  return firstValueFrom(
    new Interceptor().intercept({} as any, {
      handle: () => throwError(() => error),
    }) as any,
  );
};

describe('UploadSizeLimitMessage', () => {
  it('đổi lỗi quá dung lượng của multer thành 422 nêu giới hạn', async () => {
    const error = await run(new PayloadTooLargeException('File too large')).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(ValidationException);
    expect(error.message).toContain('5 MB');
  });

  it('giữ nguyên lỗi khác', async () => {
    await expect(run(new BadRequestException('khác'))).rejects.toThrow('khác');
  });
});
