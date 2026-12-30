import { SystemSettingsController } from './system-settings.controller';

describe('SystemSettingsController authorization', () => {
  const settings = {
    list: jest.fn(),
    getAdminValue: jest.fn(),
    getPublic: jest.fn(),
    getInstitutionConfig: jest.fn(),
    bulkUpdate: jest.fn(),
    update: jest.fn(),
    auditLogs: jest.fn(),
  };
  const prisma = { role: { findUnique: jest.fn() } };
  const controller = new SystemSettingsController(settings as never, prisma as never);

  beforeEach(() => jest.clearAllMocks());

  it('masks sensitive values from authorized non-admin settings lists', async () => {
    prisma.role.findUnique.mockResolvedValue({ name: 'finance' });
    await controller.list({ roleId: 'finance-role' } as never);
    expect(settings.list).toHaveBeenCalledWith(undefined, false);
  });

  it('reads one setting for an administrator', async () => {
    prisma.role.findUnique.mockResolvedValue({ name: 'admin' });
    settings.getPublic.mockResolvedValue({ key: 'finance.bankName', value: 'HBL' });
    await expect(controller.get('finance.bankName', { roleId: 'admin-role' } as never))
      .resolves.toEqual({ key: 'finance.bankName', value: 'HBL' });
  });
});
