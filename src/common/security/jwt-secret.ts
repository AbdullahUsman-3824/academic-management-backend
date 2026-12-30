import { Logger } from '@nestjs/common';

const MIN_LENGTH = 32;
let warned = false;

/**
 * The key that signs every session. Whoever guesses it can sign in as an
 * administrator, so production refuses to start with a short one.
 */
export function requireJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is not defined');
  if (secret.length < MIN_LENGTH) {
    const message = `JWT_SECRET must have at least ${MIN_LENGTH} random characters. Create one with: node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`;
    if (process.env.NODE_ENV === 'production') throw new Error(message);
    if (!warned) new Logger('Security').warn(message);
    warned = true;
  }
  return secret;
}
