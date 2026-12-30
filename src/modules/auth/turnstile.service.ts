import {
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5_000;
// The visitor's token was refused. Every other code means the secret, the
// request or Cloudflare itself is at fault, which the visitor cannot fix.
const VISITOR_ERRORS = new Set([
  'missing-input-response',
  'invalid-input-response',
  'timeout-or-duplicate',
]);

interface SiteverifyResponse {
  success: boolean;
  'error-codes'?: string[];
}

/** Checks Cloudflare Turnstile tokens. Tokens work once and for five minutes. */
@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);
  private readonly secret = process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY?.trim();

  constructor() {
    if (this.secret) return;
    const message =
      'CLOUDFLARE_TURNSTILE_SECRET_KEY is not set, so logins are not checked for bots';
    if (process.env.NODE_ENV === 'production') throw new Error(message);
    this.logger.warn(message);
  }

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  async verify(token: string | undefined): Promise<void> {
    if (!this.secret) return;
    if (!token) {
      throw new ForbiddenException('Complete the security check and try again');
    }

    const result = await this.siteverify(this.secret, token);
    if (result.success) return;

    const codes = result['error-codes'] ?? [];
    if (codes.length > 0 && codes.every((code) => VISITOR_ERRORS.has(code))) {
      throw new ForbiddenException(
        'The security check failed or expired. Please try again',
      );
    }
    this.logger.error(`Turnstile refused the request: ${codes.join(', ')}`);
    throw this.unavailable();
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private async siteverify(
    secret: string,
    token: string,
  ): Promise<SiteverifyResponse> {
    try {
      const response = await fetch(VERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret, response: token }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      // Refusals can arrive as 4xx with the same JSON body.
      return (await response.json()) as SiteverifyResponse;
    } catch (error) {
      this.logger.error(`Turnstile is unreachable: ${String(error)}`);
      throw this.unavailable();
    }
  }

  private unavailable() {
    return new ServiceUnavailableException(
      'The security check is unavailable. Please try again later',
    );
  }
}
