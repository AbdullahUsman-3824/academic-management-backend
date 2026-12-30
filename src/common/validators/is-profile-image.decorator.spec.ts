import {
  isProfileImage,
  MAX_PROFILE_IMAGE_BYTES,
} from './is-profile-image.decorator';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const url = (type: string, bytes: Uint8Array | number[]) =>
  `data:image/${type};base64,${Buffer.from(bytes).toString('base64')}`;

describe('isProfileImage', () => {
  it('accepts PNG, JPEG and WebP', () => {
    expect(isProfileImage(url('png', PNG))).toBe(true);
    expect(isProfileImage(url('jpeg', [0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(
      isProfileImage(
        `data:image/webp;base64,${Buffer.from('RIFF0000WEBP').toString('base64')}`,
      ),
    ).toBe(true);
  });

  it('rejects SVG, remote URLs and mislabelled content', () => {
    const svg = Buffer.from('<svg onload="alert(1)"/>');
    expect(isProfileImage(url('svg+xml', svg))).toBe(false);
    expect(isProfileImage(url('png', svg))).toBe(false);
    expect(isProfileImage('https://example.com/a.png')).toBe(false);
  });

  it('rejects an image above the size cap', () => {
    const at = Buffer.alloc(MAX_PROFILE_IMAGE_BYTES);
    Buffer.from(PNG).copy(at);
    expect(isProfileImage(url('png', at))).toBe(true);
    expect(isProfileImage(url('png', Buffer.concat([at, Buffer.alloc(1)])))).toBe(false);
  });
});
