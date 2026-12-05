import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { PrismaService } from '../../database/prisma.service';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import type { Permission } from '../constants/permissions';
import { ROLES } from '../constants/roles';
import type { SafeUser } from '../types/user';

type AuthenticatedRequest = Request & { user?: SafeUser };

/**
 * Role-based permission guard.
 *
 * Applied globally in `AppModule` after {@link JwtAuthGuard}. It only runs its
 * database check for routes annotated with `@RequirePermission(...)`; routes
 * without that decorator pass through (authentication alone is enough).
 *
 * Rules:
 * - The `admin` role always passes (super-admin).
 * - Any other role must own **every** required permission, resolved through
 *   the existing `RolePermission` + `Permission` tables.
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<Permission[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    // No permission required → authentication (JwtAuthGuard) is sufficient.
    if (!required || required.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('You do not have permission to proceed');
    }

    const role = await this.prisma.role.findUnique({
      where: { id: user.roleId },
      select: { name: true },
    });

    // Admin is super-privileged and bypasses fine-grained permission checks.
    if (role?.name === ROLES.ADMIN) {
      return true;
    }

    const granted = await this.prisma.rolePermission.count({
      where: {
        roleId: user.roleId,
        permission: { name: { in: required } },
      },
    });

    if (granted < required.length) {
      throw new ForbiddenException('You do not have permission to proceed');
    }

    return true;
  }
}
