import { ValidateBy, type ValidationOptions } from 'class-validator';

export const MAX_PROFILE_IMAGE_BYTES = 500 * 1024;

const DATA_URL =
  /^data:image\/(png|jpeg|webp);base64,((?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?)$/;

const startsWith = (bytes: Buffer, signature: number[], offset = 0) =>
  signature.every((byte, index) => bytes[offset + index] === byte);

const SIGNATURES: Record<string, (bytes: Buffer) => boolean> = {
  png: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpeg: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  webp: (b) =>
    startsWith(b, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(b, [0x57, 0x45, 0x42, 0x50], 8),
};

/** A base64 data URL whose bytes really are a small PNG, JPEG or WebP. */
export function isProfileImage(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  // Checked before the regex so an oversized string is never scanned.
  if (value.length > Math.ceil(MAX_PROFILE_IMAGE_BYTES / 3) * 4 + 30) {
    return false;
  }
  const match = DATA_URL.exec(value);
  if (!match) return false;
  const bytes = Buffer.from(match[2], 'base64');
  return bytes.length <= MAX_PROFILE_IMAGE_BYTES && SIGNATURES[match[1]](bytes);
}

export const IsProfileImage = (options?: ValidationOptions) =>
  ValidateBy(
    {
      name: 'isProfileImage',
      validator: {
        validate: isProfileImage,
        defaultMessage: () =>
          `Profile picture must be a PNG, JPEG or WebP image of at most ${MAX_PROFILE_IMAGE_BYTES / 1024} KB`,
      },
    },
    options,
  );
