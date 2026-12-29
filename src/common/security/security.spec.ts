import * as argon2 from 'argon2';
import { CsrfGuard } from '../guards/csrf.guard';
import { requireJwtSecret } from './jwt-secret';
import { generateTemporaryPassword, hashTemporaryPassword } from './passwords';

describe('temporary passwords', () => {
  it('are different for everyone and verify normally', async () => {
    const all = Array.from({ length: 200 }, () => generateTemporaryPassword());
    expect(new Set(all).size).toBe(200);
    expect(all.every((p) => /^[A-HJ-NP-Za-km-z2-9]{14}$/.test(p))).toBe(true);
    expect(generateTemporaryPassword(20)).toHaveLength(20);
    const hash = await hashTemporaryPassword(all[0]);
    await expect(argon2.verify(hash, all[0])).resolves.toBe(true);
    await expect(argon2.verify(hash, all[1])).resolves.toBe(false);
  });
});

describe('requireJwtSecret', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it('refuses a short secret in production', () => {
    process.env.JWT_SECRET = 'too-short';
    process.env.NODE_ENV = 'production';
    expect(() => requireJwtSecret()).toThrow('at least 32');
    process.env.JWT_SECRET = 'x'.repeat(32);
    expect(requireJwtSecret()).toHaveLength(32);
  });
});

describe('CsrfGuard', () => {
  const allows = (method: string, origin?: string, cookie?: string) => {
    const request = {
      method,
      headers: { origin },
      cookies: cookie ? { access_token: cookie } : {},
    };
    return new CsrfGuard().canActivate({
      switchToHttp: () => ({ getRequest: () => request }),
    } as never);
  };
  const before = process.env.CORS_ORIGIN;
  beforeAll(() => {
    process.env.CORS_ORIGIN = 'https://portal.example';
  });
  afterAll(() => {
    if (before === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = before;
  });

  it('checks the origin of a login as well (SEC-AUD-15)', () => {
    expect(() => allows('POST', 'https://evil.example')).toThrow('Cross-site');
    expect(() => allows('POST', undefined, 'token')).toThrow('Cross-site');
    expect(allows('POST', 'https://portal.example')).toBe(true);
    expect(allows('GET', 'https://evil.example', 'token')).toBe(true);
  });
});
