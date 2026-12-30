import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { PrismaService } from '../../database/prisma.service';
import { ALLOW_DURING_PASSWORD_CHANGE_KEY } from '../decorators/allow-during-password-change.decorator';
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

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;

    if (!user) {
      // Public routes (including login) and auth-only routes without a user
      // reach the permission guard after the JWT guard. Protected routes are
      // already rejected by JwtAuthGuard; only permissioned routes need a user
      // at this stage.
      if (!required || required.length === 0) return true;
      throw new ForbiddenException('You do not have permission to proceed');
    }

    // Accounts flagged for an initial or reset password must rotate it before
    // using any portal API. Only routes marked @AllowDuringPasswordChange()
    // (session recovery and rotation) stay open.
    if (
      user.mustChangePassword &&
      !this.reflector.get<boolean>(
        ALLOW_DURING_PASSWORD_CHANGE_KEY,
        context.getHandler(),
      )
    ) {
      throw new ForbiddenException({
        message: 'Change your password before continuing',
        code: 'PASSWORD_CHANGE_REQUIRED',
      });
    }

    // No permission required → authentication is sufficient after the initial
    // password rotation policy above has been applied.
    if (!required || required.length === 0) return true;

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
