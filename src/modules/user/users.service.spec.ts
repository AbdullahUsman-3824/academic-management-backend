import { Test, TestingModule } from '@nestjs/testing';
import { UserService } from './user.service';
import { PrismaService } from '../../database/prisma.service';
import { SystemSettingsService } from '../system-settings/system-settings.service';

describe('UserService', () => {
  let service: UserService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: PrismaService, useValue: {} },
        { provide: SystemSettingsService, useValue: {} },
      ],
    }).compile();

    service = module.get<UserService>(UserService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('refuses to create an admin account', async () => {
    const create = jest.fn();
    const users = new UserService(
      {
        user: { findUnique: jest.fn().mockResolvedValue(null), create },
        role: { findUnique: jest.fn().mockResolvedValue({ name: 'admin' }) },
      } as unknown as PrismaService,
      {
        getValue: jest.fn().mockResolvedValue(8),
      } as unknown as SystemSettingsService,
    );
    await expect(
      users.create({ username: 'x', password: 'long-enough-1', roleId: 'r' }),
    ).rejects.toThrow('only be created by the developer');
    expect(create).not.toHaveBeenCalled();
  });

  describe('update', () => {
    const roles: Record<string, { id: string; name: string }> = {
      'r-admin': { id: 'r-admin', name: 'admin' },
      'r-finance': { id: 'r-finance', name: 'finance' },
    };
    const save = jest.fn().mockResolvedValue({ id: 'u1', username: 'someone' });

    const log = jest.fn();
    const serviceFor = (roleId: string) => {
      const prisma = {
          auditLog: { create: log },
          $transaction: (fn: (tx: unknown) => unknown) => fn(prisma),
          user: {
            findUnique: jest.fn().mockResolvedValue({
              id: 'u1',
              username: 'someone',
              status: 'active',
              roleId,
              role: roles[roleId],
            }),
            update: save,
          },
          role: {
            findUnique: jest.fn(({ where }: { where: { id: string } }) =>
              Promise.resolve(roles[where.id] ?? null),
            ),
          },
        };
      return new UserService(
        prisma as unknown as PrismaService,
        {
          getValue: jest.fn().mockResolvedValue(8),
        } as unknown as SystemSettingsService,
      );
    };

    beforeEach(() => {
      save.mockClear();
      log.mockClear();
    });

    it.each([
      ['username', { username: 'new-name' }],
      ['role', { roleId: 'r-finance' }],
    ])('refuses to change the %s of an admin account', async (_, data) => {
      await expect(serviceFor('r-admin').update('u1', data)).rejects.toThrow(
        'only be changed by the developer',
      );
      expect(save).not.toHaveBeenCalled();
    });

    it('refuses to turn another account into an admin', async () => {
      await expect(
        serviceFor('r-finance').update('u1', { roleId: 'r-admin' }),
      ).rejects.toThrow('only be changed by the developer');
      expect(save).not.toHaveBeenCalled();
    });

    it('still updates other accounts', async () => {
      await serviceFor('r-finance').update('u1', {
        username: 'new-name',
      });
      expect(save).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledTimes(1);
    });

    it('ends open sessions when rights or access change (H-10)', async () => {
      await serviceFor('r-finance').update('u1', { status: 'inactive' });
      const [{ data }] = save.mock.calls[0] as [{ data: object }];
      expect(data).toMatchObject({ sessionVersion: { increment: 1 } });
    });
  });
});
