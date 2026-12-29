import { BadRequestException, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { SystemSettingsService } from './system-settings.service';

describe('SystemSettingsService', () => {
  const rows = new Map<string, { key: string; category: string; description: string; value: unknown }>();
  const tx = {
    systemSetting: {
      findUnique: jest.fn(({ where }: { where: { key: string } }) => Promise.resolve(rows.get(where.key) ?? null)),
      upsert: jest.fn(({ where, create, update }: { where: { key: string }; create: { key: string; category: string; description: string; value: unknown }; update: { value: unknown } }) => {
        const row = { ...(rows.get(where.key) ?? create), value: rows.get(where.key) ? update.value : create.value };
        rows.set(where.key, row);
        return Promise.resolve(row);
      }),
      findMany: jest.fn(() => Promise.resolve([...rows.values()])),
    },
    user: { updateMany: jest.fn((_args: { where: unknown; data: { passwordHash: string } }) => Promise.resolve({ count: 1 })) },
    systemSettingAudit: { create: jest.fn(() => Promise.resolve({})), findMany: jest.fn(() => Promise.resolve([])) },
    $transaction: jest.fn((callback: (client: unknown) => Promise<unknown>): Promise<unknown> => callback(tx)),
  };

  let service: SystemSettingsService;
  beforeEach(() => {
    rows.clear();
    jest.clearAllMocks();
    service = new SystemSettingsService(tx as never);
  });

  it('uses application defaults when a setting row is absent', async () => {
    await expect(service.getValue('academic.defaultSectionCapacity')).resolves.toBe(100);
  });

  it('updates a setting and writes its audit entry', async () => {
    await service.update('academic.defaultProgramDuration', 6, 'admin-id');
    expect(rows.get('academic.defaultProgramDuration')?.value).toBe(6);
    expect(tx.systemSettingAudit.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ key: 'academic.defaultProgramDuration', changedBy: 'admin-id' }) as unknown }));
  });

  it('rejects unknown keys and invalid values', async () => {
    await expect(service.update('unknown.setting', true)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.update('academic.defaultProgramDuration', 0)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('updates multiple settings in one transaction', async () => {
    await service.bulkUpdate([
      { key: 'academic.defaultProgramDuration', value: 6 },
      { key: 'academic.defaultSectionCapacity', value: 120 },
    ], 'admin-id');
    expect(tx.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 10_000, timeout: 30_000 });
    expect(rows.get('academic.defaultProgramDuration')?.value).toBe(6);
    expect(rows.get('academic.defaultSectionCapacity')?.value).toBe(120);
  });

  it('has no shared faculty password, and shows the student one to admins only (H-11)', async () => {
    await expect(service.update('faculty.defaultPassword', 'initial-password')).rejects.toBeInstanceOf(NotFoundException);
    await service.update('student.defaultPassword', 'Welcome-2026');
    expect(JSON.stringify(await service.list())).not.toContain('Welcome-2026');
    expect(JSON.stringify(await service.list(undefined, true))).toContain('Welcome-2026');
    expect(JSON.stringify(tx.systemSettingAudit.create.mock.calls)).not.toContain('Welcome-2026');
  });

  it('needs a default student password before a student can be added', async () => {
    await expect(service.studentPasswordHash()).rejects.toBeInstanceOf(BadRequestException);
    for (const bad of ['', 'short', ' Welcome-2026']) {
      await expect(service.update('student.defaultPassword', bad)).rejects.toBeInstanceOf(BadRequestException);
    }
    await service.update('student.defaultPassword', 'Welcome-2026');
    expect(await argon2.verify(await service.studentPasswordHash(), 'Welcome-2026')).toBe(true);
    await expect(service.isStudentPassword('Welcome-2026')).resolves.toBe(true);
    await expect(service.isStudentPassword('My-Own-1')).resolves.toBe(false);
  });

  it('gives a new default only to students still on a first password', async () => {
    await service.update('student.defaultPassword', 'Welcome-2026');
    const [{ where, data }] = tx.user.updateMany.mock.calls[0];
    expect(where).toEqual({ mustChangePassword: true, role: { name: 'student' } });
    expect(await argon2.verify(data.passwordHash, 'Welcome-2026')).toBe(true);
    // Saving the settings page again must not reset anyone.
    await service.update('student.defaultPassword', 'Welcome-2026');
    expect(tx.user.updateMany).toHaveBeenCalledTimes(1);
  });

  it('checks the bank account, the closed day and the login limit', async () => {
    for (const [key, value] of [
      ['finance.bankAccount', '<script>'],
      ['finance.booksClosedThrough', '31-12-2026'],
      ['finance.booksClosedThrough', '2999-01-01'],
      ['security.maximumLoginAttempts', 1],
    ] as const) {
      await expect(service.update(key, value)).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(service.update('finance.booksClosedThrough', '')).resolves.toBeDefined();
  });
});
