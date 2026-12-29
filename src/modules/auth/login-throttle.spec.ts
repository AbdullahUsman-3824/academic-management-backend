import { LoginThrottle } from './login-throttle';

describe('LoginThrottle', () => {
  it('blocks an address after 100 failures and frees it after the window', () => {
    const throttle = new LoginThrottle();
    for (let i = 0; i < 100; i++) throttle.reserve('a', 0);
    expect(() => throttle.reserve('a', 1)).toThrow('Too many failed logins');
    expect(() => throttle.reserve('b', 1)).not.toThrow();
    expect(() => throttle.reserve('a', 16 * 60_000)).not.toThrow();
  });

  it('does not count successful logins', () => {
    const throttle = new LoginThrottle();
    for (let i = 0; i < 500; i++) {
      throttle.reserve('a', 0);
      throttle.release('a');
    }
    expect(() => throttle.reserve('a', 0)).not.toThrow();
  });
});
