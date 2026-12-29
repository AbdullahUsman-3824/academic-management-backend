import { createHash } from 'node:crypto';
import helmet from 'helmet';
import { PRINT_SCRIPT } from '../../modules/finance/vouchers/challan.html';

const printScriptHash = createHash('sha256')
  .update(PRINT_SCRIPT)
  .digest('base64');

/**
 * Security headers for every response. The API serves JSON plus one kind of
 * HTML page (the printable challan), so everything is denied except what that
 * page needs: inline styles, its embedded crest and its one print script.
 */
export function securityHeaders() {
  return helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        scriptSrc: [`'sha256-${printScriptHash}'`],
        styleSrc: ["'unsafe-inline'"],
        imgSrc: ['data:', 'https:'],
        baseUri: ["'none'"],
        formAction: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    frameguard: { action: 'deny' },
  });
}

/**
 * Number of reverse proxies in front of the app, from TRUST_PROXY. Only a hop
 * count is accepted: `true` would let any client forge X-Forwarded-For.
 */
export function parseTrustProxy(raw: string | undefined): number {
  const value = raw?.trim();
  if (!value) return 0;
  if (!/^\d$/.test(value)) {
    throw new Error(
      'TRUST_PROXY must be the number of reverse proxies in front of the API (0-9), e.g. 1 behind Nginx or 2 behind Cloudflare + Nginx',
    );
  }
  return Number(value);
}
