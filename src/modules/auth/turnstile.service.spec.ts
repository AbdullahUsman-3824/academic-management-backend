import { Logger } from '@nestjs/common';
import { TurnstileService } from './turnstile.service';

const KEYS = ['CLOUDFLARE_TURNSTILE_SECRET_KEY', 'NODE_ENV'] as const;

describe('TurnstileService', () => {
  const old = KEYS.map((key) => process.env[key]);
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = 'test-secret';
    fetchMock = jest.spyOn(globalThis, 'fetch');
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    KEYS.forEach((key, i) => {
      if (old[i] === undefined) delete process.env[key];
      else process.env[key] = old[i];
    });
  });

  const answer = (body: object) =>
    fetchMock.mockResolvedValue({ json: () => Promise.resolve(body) });

  it('accepts a token Cloudflare accepts', async () => {
    answer({ success: true });
    await expect(new TurnstileService().verify('t')).resolves.toBeUndefined();
    const [, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(JSON.parse(init.body)).toEqual({
      secret: 'test-secret',
      response: 't',
    });
  });

  it('refuses a missing token without asking Cloudflare', async () => {
    await expect(new TurnstileService().verify(undefined)).rejects.toMatchObject(
      { status: 403 },
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a token that was already used', async () => {
    answer({ success: false, 'error-codes': ['timeout-or-duplicate'] });
    await expect(new TurnstileService().verify('t')).rejects.toMatchObject({
      status: 403,
    });
  });

  it('does not blame the visitor for a wrong secret', async () => {
    answer({ success: false, 'error-codes': ['invalid-input-secret'] });
    await expect(new TurnstileService().verify('t')).rejects.toMatchObject({
      status: 503,
    });
  });

  it('refuses the login while Cloudflare is unreachable', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    await expect(new TurnstileService().verify('t')).rejects.toMatchObject({
      status: 503,
    });
  });

  it('needs the secret in production and skips the check elsewhere', async () => {
    process.env.CLOUDFLARE_TURNSTILE_SECRET_KEY = '';
    process.env.NODE_ENV = 'production';
    expect(() => new TurnstileService()).toThrow('not set');
    process.env.NODE_ENV = 'development';
    await expect(
      new TurnstileService().verify(undefined),
    ).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
