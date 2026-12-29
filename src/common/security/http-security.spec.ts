import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { renderChallanHtml } from '../../modules/finance/vouchers/challan.html';
import { createHash } from 'node:crypto';
import { parseTrustProxy, securityHeaders } from './http-security';

describe('securityHeaders', () => {
  let server: Server;
  let headers: Headers;

  beforeAll(async () => {
    const middleware = securityHeaders();
    server = createServer((req, res) =>
      middleware(req, res, () => res.end('ok')),
    );
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const { port } = server.address() as AddressInfo;
    headers = (await fetch(`http://127.0.0.1:${port}`)).headers;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  it('blocks framing, sniffing and plain HTTP', () => {
    expect(headers.get('content-security-policy')).toContain(
      "frame-ancestors 'none'",
    );
    expect(headers.get('x-frame-options')).toBe('DENY');
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('strict-transport-security')).toMatch(/max-age=\d+/);
  });

  it('still allows the script the printable challan really contains', () => {
    const html = renderChallanHtml({
      voucherNo: 'V',
      components: [],
      amountDue: '1',
      fineAmount: '0',
      totalAmount: '1',
    } as never);
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
    const hash = createHash('sha256').update(script).digest('base64');
    expect(headers.get('content-security-policy')).toContain(
      `script-src 'sha256-${hash}'`,
    );
  });
});

describe('parseTrustProxy', () => {
  it('defaults to trusting nobody and accepts a hop count', () => {
    expect(parseTrustProxy(undefined)).toBe(0);
    expect(parseTrustProxy(' 2 ')).toBe(2);
  });

  it.each(['true', '-1', '10.0.0.0/8'])('refuses %s', (value) => {
    expect(() => parseTrustProxy(value)).toThrow('TRUST_PROXY');
  });
});
