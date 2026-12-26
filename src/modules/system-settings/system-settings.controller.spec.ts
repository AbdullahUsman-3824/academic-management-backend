import { ForbiddenException } from '@nestjs/common';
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

  it('denies direct retrieval of default passwords to non-admins', async () => {
    prisma.role.findUnique.mockResolvedValue({ name: 'faculty' });
    await expect(controller.get('student.defaultPassword', { roleId: 'faculty-role' } as never))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(settings.getAdminValue).not.toHaveBeenCalled();
  });

  it('returns sensitive values through the admin-only settings path', async () => {
    prisma.role.findUnique.mockResolvedValue({ name: 'admin' });
    settings.getAdminValue.mockResolvedValue({ key: 'student.defaultPassword', value: 'configured-secret' });
    await expect(controller.get('student.defaultPassword', { roleId: 'admin-role' } as never))
      .resolves.toEqual({ key: 'student.defaultPassword', value: 'configured-secret' });
    expect(settings.getAdminValue).toHaveBeenCalledWith('student.defaultPassword');
  });
});
