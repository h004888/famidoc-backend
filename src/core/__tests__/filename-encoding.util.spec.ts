import { normalizeUploadedFilename } from '../utils/filename-encoding.util';

describe('normalizeUploadedFilename', () => {
  it('decodes Latin-1 mojibake Vietnamese filename back to valid UTF-8', () => {
    const mojibake = Buffer.from('2022 - Giấy phép hoạt động.png', 'utf8').toString('latin1');
    expect(normalizeUploadedFilename(mojibake)).toBe(
      '2022 - Giấy phép hoạt động.png',
    );
  });

  it('preserves already-valid UTF-8 Vietnamese filenames without double-decoding', () => {
    const valid = '2022 - Giấy phép hoạt động.png';
    expect(normalizeUploadedFilename(valid)).toBe(valid);
    // Calling twice stays identical (idempotent)
    expect(normalizeUploadedFilename(normalizeUploadedFilename(valid))).toBe(valid);
  });

  it('normalizes NFD Vietnamese filenames to NFC', () => {
    const nfd = 'Giấy phép hoạt động.pdf'.normalize('NFD');
    expect(normalizeUploadedFilename(nfd)).toBe('Giấy phép hoạt động.pdf');
  });

  it('handles empty, nullish, and plain ASCII names safely', () => {
    expect(normalizeUploadedFilename('')).toBe('');
    expect(normalizeUploadedFilename('   ')).toBe('');
    expect(normalizeUploadedFilename(null)).toBe('');
    expect(normalizeUploadedFilename(undefined)).toBe('');
    expect(normalizeUploadedFilename('  gphd-2026.pdf  ')).toBe('gphd-2026.pdf');
  });
});
