import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../../database/prisma.service';
import { SafeUser } from '../types/user';
import { ROLES } from '../constants/roles';

type AuthenticatedRequest = Request & {
  user?: SafeUser;
};

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;
    if (!user) {
      throw new ForbiddenException('Administrator access is required');
    }

    const role = await this.prisma.role.findUnique({
      where: { id: user.roleId },
      select: { name: true },
    });
    if (role?.name !== ROLES.ADMIN) {
      throw new ForbiddenException('Administrator access is required');
    }

    return true;
  }
}
