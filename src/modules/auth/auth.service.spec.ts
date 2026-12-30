import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { JwtStrategy } from './jwt.strategy';

const account = {
  id: 'u1',
  username: 'someone',
  roleId: 'r1',
  status: 'active',
  mustChangePassword: false,
  sessionVersion: 4,
};

function build(
  opts: { user?: object | null; reserved?: number; matches?: boolean } = {},
) {
  const prisma = {
    $executeRaw: jest.fn().mockResolvedValue(opts.reserved ?? 1),
    user: { update: jest.fn().mockResolvedValue(account) },
    rolePermission: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const users = {
    findByUsername: jest
      .fn()
      .mockResolvedValue('user' in opts ? opts.user : account),
    verifyPassword: jest.fn((user: unknown) =>
      Promise.resolve(user !== null && (opts.matches ?? true)),
    ),
  };
  const jwt = { sign: jest.fn(() => 'token') };
  const turnstile = { verify: jest.fn().mockResolvedValue(undefined) };
  const service = new AuthService(
    users as never,
    jwt as never,
    prisma as never,
    { findById: jest.fn().mockResolvedValue({ name: 'student' }) } as never,
    {
      getValue: jest.fn((key: string) =>
        Promise.resolve(key === 'security.selfServicePasswordReset' ? true : 8),
      ),
      isStudentPassword: (password: string) =>
        Promise.resolve(password === 'default-password'),
    } as never,
    turnstile as never,
  );
  return { service, prisma, users, jwt, turnstile };
}

describe('AuthService.login', () => {
  const login = { username: 'someone', password: 'secret-1' };

  it('answers every failure alike and always checks a password (L-03)', async () => {
    const messages = new Set<string>();
    for (const opts of [
      { user: null },
      { matches: false },
      { reserved: 0 },
      { user: { ...account, status: 'inactive' } },
    ]) {
      const { service, users } = build(opts);
      await service.login(login).catch((e: Error) => messages.add(e.message));
      expect(users.verifyPassword).toHaveBeenCalledTimes(1);
    }
    expect(messages.size).toBe(1);
  });

  it('reserves the attempt before it looks at the password (M-09)', async () => {
    const { service, prisma, users } = build();
    await service.login(login);
    expect(prisma.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      users.verifyPassword.mock.invocationCallOrder[0],
    );
  });

  it('looks at nothing before the Turnstile check passes', async () => {
    const { service, prisma, users, turnstile } = build();
    turnstile.verify.mockRejectedValue(new ForbiddenException());
    await expect(
      service.login({ ...login, turnstileToken: 'bad' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(turnstile.verify).toHaveBeenCalledWith('bad');
    expect(users.findByUsername).not.toHaveBeenCalled();
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('puts the session version in the token', async () => {
    const { service, jwt } = build();
    await service.login(login);
    expect(jwt.sign).toHaveBeenCalledWith(
      { sub: 'u1', sv: 4 },
      expect.anything(),
    );
  });
});

describe('AuthService.updatePassword', () => {
  it('refuses the current password as the new one (H-11)', async () => {
    const { service, prisma } = build();
    await expect(
      service.updatePassword({ ...account, mustChangePassword: true } as never, {
        currentPassword: 'same-password',
        newPassword: 'same-password',
      }),
    ).rejects.toThrow('different');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses the default student password as a chosen one (H-11)', async () => {
    const { service, prisma } = build();
    await expect(
      service.updatePassword({ ...account, mustChangePassword: true } as never, {
        currentPassword: 'reset-by-admin',
        newPassword: 'default-password',
      }),
    ).rejects.toThrow('your own password');
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('signs out other sessions and keeps this one (M-10)', async () => {
    const { service, prisma } = build();
    const result = await service.updatePassword(
      { ...account, mustChangePassword: true } as never,
      { currentPassword: 'old-password', newPassword: 'new-password' },
    );
    expect(result.accessToken).toBe('token');
    const [{ data }] = prisma.user.update.mock.calls[0] as [{ data: object }];
    expect(data).toMatchObject({ sessionVersion: { increment: 1 } });
  });
});

describe('JwtStrategy', () => {
  const OLD = process.env.JWT_SECRET;
  beforeAll(() => {
    process.env.JWT_SECRET = 'x'.repeat(48);
  });
  afterAll(() => {
    if (OLD === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = OLD;
  });

  it('refuses a token from before the last sign-out', async () => {
    const strategy = new JwtStrategy({
      findForAuthentication: () => Promise.resolve(account),
    } as never);
    await expect(strategy.validate({ sub: 'u1', sv: 4 })).resolves.toBe(account);
    for (const sv of [3, undefined]) {
      await expect(strategy.validate({ sub: 'u1', sv })).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    }
  });
});
