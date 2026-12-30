import { HttpException, HttpStatus } from '@nestjs/common';

const WINDOW_MS = 15 * 60_000;
// A campus shares one address, so this only stops guessing across many accounts;
// a single account is protected by its own lockout.
const MAX_FAILURES = 100;
const MAX_ADDRESSES = 50_000;

/** Failed logins per network address. Successful ones are not counted. */
export class LoginThrottle {
  private readonly failures = new Map<string, { count: number; until: number }>();

  /** Reserve one attempt up front, so parallel guesses cannot slip through. */
  reserve(address: string, now = Date.now()): void {
    let entry = this.failures.get(address);
    if (!entry || entry.until <= now) {
      if (this.failures.size >= MAX_ADDRESSES) this.prune(now);
      entry = { count: 0, until: now + WINDOW_MS };
      this.failures.set(address, entry);
    }
    if (entry.count >= MAX_FAILURES) {
      throw new HttpException(
        'Too many failed logins from this network. Try again in a few minutes.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    entry.count += 1;
  }

  /** The login succeeded: give the attempt back. */
  release(address: string): void {
    const entry = this.failures.get(address);
    if (entry && entry.count > 0) entry.count -= 1;
  }

  private prune(now: number) {
    for (const [address, entry] of this.failures) {
      if (entry.until <= now) this.failures.delete(address);
    }
    if (this.failures.size >= MAX_ADDRESSES) this.failures.clear();
  }
}
