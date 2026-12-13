import { ValidationPipe } from '@nestjs/common';
import { UpdateProfileDto } from '../dtos/update-profile.dto';

describe('UpdateProfileDto', () => {
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: true,
  });

  it('từ chối avatarUrl do client tự đặt', async () => {
    await expect(
      pipe.transform(
        { avatarUrl: 'https://evil.example/a.png' },
        { type: 'body', metatype: UpdateProfileDto },
      ),
    ).rejects.toMatchObject({
      response: { message: ['property avatarUrl should not exist'] },
    });
  });
});
