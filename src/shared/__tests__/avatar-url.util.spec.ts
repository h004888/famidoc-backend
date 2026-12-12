import {
  resolveAvatarUrl,
  resolveNestedAvatarUrls,
} from '../utils/avatar-url.util';

describe('resolveAvatarUrl', () => {
  const env = process.env;
  beforeEach(() => {
    process.env = {
      ...env,
      MEDIA_BASE_URL: 'https://media.test',
      IMGPROXY_KEY: 'aa'.repeat(32),
      IMGPROXY_SALT: 'bb'.repeat(32),
      S3_BUCKET: 'photos',
    };
  });
  afterAll(() => {
    process.env = env;
  });

  it('giữ nguyên URL tuyệt đối và đường dẫn ảnh local', () => {
    expect(resolveAvatarUrl('https://lh3.google.com/a.jpg')).toBe(
      'https://lh3.google.com/a.jpg',
    );
    expect(resolveAvatarUrl('/images/medsev/doc.png')).toBe(
      '/images/medsev/doc.png',
    );
  });

  it('đưa key S3 qua imgproxy theo preset', () => {
    expect(resolveAvatarUrl('avatars/u1/1.jpg', 'thumb')).toContain(
      '/resize:fill:96:96:0/gravity:sm/plain/s3://photos/avatars/u1/1.jpg@webp',
    );
    expect(resolveAvatarUrl('avatars/u1/1.jpg')).toContain(':480:480:');
  });

  it('trả null khi chưa có ảnh', () => {
    expect(resolveAvatarUrl(null)).toBeNull();
    expect(resolveAvatarUrl('')).toBeNull();
    expect(resolveAvatarUrl(undefined)).toBeNull();
  });
});

describe('resolveNestedAvatarUrls', () => {
  it('đổi key lồng sâu, giữ nguyên Date và giá trị khác', () => {
    const at = new Date();
    const untouched = { avatarUrl: 'https://a.test/x.png', at };
    const input = {
      items: [{ doctor: { user: { avatarUrl: 'avatars/u1/1.jpg' } } }],
      other: untouched,
    };

    const result = resolveNestedAvatarUrls(input);

    expect(result.items[0].doctor.user.avatarUrl).toContain('/resize:fill:');
    expect(result.other).toBe(untouched);
    expect(result.other.at).toBe(at);
  });
});
