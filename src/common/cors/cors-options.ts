import { ForbiddenException, type Logger } from '@nestjs/common';
import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

type CorsRequest = { method?: string; headers: { origin?: string } };
type CorsOptionsCallback = (err: Error | null, options: CorsOptions) => void;

const DENY: CorsOptions = { origin: false };
const SAFE_METHODS = new Set(['GET', 'HEAD']);

/**
 * Per-request CORS policy for the cookie-authenticated API.
 *
 * Requests WITHOUT an Origin header (Postman, curl, server-to-server) are
 * allowed in development. In production they are rejected for unsafe methods,
 * but allowed for GET/HEAD: browsers omit Origin on top-level GET navigations,
 * such as the student portal opening a challan print URL in a new tab, and
 * rejecting those broke printing. Safe methods do not change state, and the
 * CsrfGuard still enforces the origin allowlist on unsafe cookie requests.
 */
export function createCorsOptionsDelegate(
  allowedOrigins: string[],
  isProduction: boolean,
  logger: Pick<Logger, 'warn'>,
) {
  return (req: CorsRequest, callback: CorsOptionsCallback): void => {
    const requestOrigin = req.headers.origin;

    if (!requestOrigin) {
      const method = (req.method ?? '').toUpperCase();
      if (!isProduction || SAFE_METHODS.has(method)) {
        callback(null, { origin: true, credentials: true });
      } else {
        callback(
          new ForbiddenException('CORS: request has no Origin header, rejected'),
          DENY,
        );
      }
      return;
    }

    const normalizedRequestOrigin = requestOrigin.replace(/\/$/, '');

    if (allowedOrigins.includes(normalizedRequestOrigin)) {
      callback(null, { origin: true, credentials: true });
    } else {
      logger.warn(`CORS: blocked request from origin "${requestOrigin}"`);
      callback(
        new ForbiddenException(`CORS: origin "${requestOrigin}" not allowed`),
        DENY,
      );
    }
  };
}
