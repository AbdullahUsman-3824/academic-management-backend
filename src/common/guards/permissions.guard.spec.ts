import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaService } from '../../database/prisma.service';
import { ROLES } from '../constants/roles';
import { PERMISSIONS } from '../constants/permissions';
import { PermissionsGuard } from './permissions.guard';

/**
 * Builds a minimal ExecutionContext whose HTTP request carries the given user.
 */
function mockContext(user?: {
  roleId: string;
  mustChangePassword?: boolean;
}): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
  } as unknown as ExecutionContext;
}

describe('PermissionsGuard', () => {
  let guard: PermissionsGuard;
  let reflector: { getAllAndOverride: jest.Mock; get: jest.Mock };
  let prisma: {
    role: { findUnique: jest.Mock };
    rolePermission: { count: jest.Mock };
  };

  beforeEach(async () => {
    reflector = { getAllAndOverride: jest.fn(), get: jest.fn() };
    prisma = {
      role: { findUnique: jest.fn() },
      rolePermission: { count: jest.fn() },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PermissionsGuard,
        { provide: Reflector, useValue: reflector },
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    guard = module.get<PermissionsGuard>(PermissionsGuard);
  });

  it('should be defined', () => {
    expect(guard).toBeDefined();
  });

  it('allows a route with no required permissions (auth is enough)', async () => {
    reflector.getAllAndOverride.mockReturnValue(undefined);

    await expect(guard.canActivate(mockContext({ roleId: 'u1' }))).resolves.toBe(
      true,
    );
    // No permission metadata → no database lookup at all.
    expect(prisma.role.findUnique).not.toHaveBeenCalled();
    expect(prisma.rolePermission.count).not.toHaveBeenCalled();
  });

  it('allows the admin role to bypass fine-grained checks', async () => {
    reflector.getAllAndOverride.mockReturnValue([PERMISSIONS.FEE_PAYMENT_REVERSE]);
    prisma.role.findUnique.mockResolvedValue({ name: ROLES.ADMIN });

    await expect(guard.canActivate(mockContext({ roleId: 'admin1' }))).resolves.toBe(
      true,
    );
    expect(prisma.rolePermission.count).not.toHaveBeenCalled();
  });

  it('allows a non-admin who owns every required permission', async () => {
    reflector.getAllAndOverride.mockReturnValue([
      PERMISSIONS.FEE_VOUCHER_ISSUE,
    ]);
    prisma.role.findUnique.mockResolvedValue({ name: ROLES.FINANCE });
    prisma.rolePermission.count.mockResolvedValue(1);

    await expect(
      guard.canActivate(mockContext({ roleId: 'finance1' })),
    ).resolves.toBe(true);
    expect(prisma.rolePermission.count).toHaveBeenCalledTimes(1);
  });

  it('denies a non-admin missing any required permission', async () => {
    reflector.getAllAndOverride.mockReturnValue([
      PERMISSIONS.FEE_VOUCHER_ISSUE,
      PERMISSIONS.FEE_PAYMENT_VERIFY,
    ]);
    prisma.role.findUnique.mockResolvedValue({ name: ROLES.FINANCE });
    // Only one of the two required permissions is granted.
    prisma.rolePermission.count.mockResolvedValue(1);

    await expect(
      guard.canActivate(mockContext({ roleId: 'finance1' })),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('blocks unmarked routes until a pending password change is done', async () => {
    const user = { roleId: 'student1', mustChangePassword: true };
    reflector.getAllAndOverride.mockReturnValue(undefined);

    await expect(guard.canActivate(mockContext(user))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    reflector.get.mockReturnValue(true);
    await expect(guard.canActivate(mockContext(user))).resolves.toBe(true);
  });

  it('denies a request with no authenticated user', async () => {
    reflector.getAllAndOverride.mockReturnValue([PERMISSIONS.FEE_VOUCHER_ISSUE]);

    await expect(guard.canActivate(mockContext(undefined))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.role.findUnique).not.toHaveBeenCalled();
  });
});
