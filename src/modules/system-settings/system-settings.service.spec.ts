import { BadRequestException, NotFoundException } from '@nestjs/common';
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

  it('returns configured passwords only from the admin list and redacts audit values', async () => {
    await service.update('student.defaultPassword', 'initial-password-value', 'admin-id');
    expect(await service.list('student')).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'student.defaultPassword', value: null, sensitive: true, configured: true }),
    ]));
    expect(await service.list('student', true)).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'student.defaultPassword', value: 'initial-password-value', sensitive: true }),
    ]));
    await expect(service.getValue('student.defaultPassword')).resolves.toBe('initial-password-value');
    expect(tx.systemSettingAudit.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ newValue: '••••••••' }) as unknown }));
  });
});
