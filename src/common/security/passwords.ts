import { randomInt } from 'node:crypto';
import * as argon2 from 'argon2';

// No 0/O, 1/l/I: these passwords are read from paper and typed by hand.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const LENGTH = 14;

/** A first password for one person, about 80 bits, never shared or guessable. */
export function generateTemporaryPassword(minimumLength = 0): string {
  return Array.from(
    { length: Math.max(LENGTH, minimumLength) },
    () => ALPHABET[randomInt(ALPHABET.length)],
  ).join('');
}

/**
 * Hash a generated password. Slow hashing protects passwords people choose;
 * 80 random bits cannot be guessed either way, and an import creates thousands
 * of them at once. A password the person sets later gets the full cost.
 */
export function hashTemporaryPassword(password: string): Promise<string> {
  return argon2.hash(password, { memoryCost: 4096, timeCost: 2, parallelism: 1 });
}
