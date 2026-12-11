import { createCorsOptionsDelegate } from './cors-options';

const ORIGINS = ['https://portal.example.edu', 'http://localhost:5173'];

function run(
  isProduction: boolean,
  req: { method?: string; headers: { origin?: string } },
) {
  const logger = { warn: jest.fn() };
  const callback = jest.fn();
  createCorsOptionsDelegate(ORIGINS, isProduction, logger)(req, callback);
  const [err, options] = callback.mock.calls[0] as [Error | null, unknown];
  return { err, options, logger };
}

describe('createCorsOptionsDelegate', () => {
  it('allows a top-level GET navigation without Origin in production (challan print)', () => {
    const { err, options } = run(true, { method: 'GET', headers: {} });
    expect(err).toBeNull();
    expect(options).toEqual({ origin: true, credentials: true });
  });

  it('allows HEAD without Origin in production (health probes)', () => {
    expect(run(true, { method: 'HEAD', headers: {} }).err).toBeNull();
  });

  it.each(['POST', 'PATCH', 'PUT', 'DELETE'])(
    'still rejects %s without Origin in production',
    (method) => {
      expect(run(true, { method, headers: {} }).err).toBeInstanceOf(Error);
    },
  );

  it('allows any method without Origin outside production', () => {
    expect(run(false, { method: 'POST', headers: {} }).err).toBeNull();
  });

  it('allows an allowlisted origin, ignoring a trailing slash', () => {
    const { err, options } = run(true, {
      method: 'POST',
      headers: { origin: 'https://portal.example.edu/' },
    });
    expect(err).toBeNull();
    expect(options).toEqual({ origin: true, credentials: true });
  });

  it('rejects and logs an origin that is not allowlisted', () => {
    const { err, logger } = run(true, {
      method: 'GET',
      headers: { origin: 'https://evil.example.com' },
    });
    expect(err).toBeInstanceOf(Error);
    expect(logger.warn).toHaveBeenCalled();
  });
});
