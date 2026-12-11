import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../../database/prisma.service';
import { User } from '../../generated/prisma/client.js';
import { UserService } from '../user/user.service';
import { RoleService } from '../user/role/role.service';
import { LoginDto } from './dto/login.dto';
import { JwtPayload, LoginResult } from '../../common/types/auth';
import { SafeUser, UserResponse } from '../../common/types/user';
import { UpdatePasswordDto } from './dto/update-password.dto';
import { ROLES } from '../../common/constants/roles';
import { SystemSettingsService } from '../system-settings/system-settings.service';
import { SETTING_KEYS } from '../system-settings/settings.registry';
import { UpdateAdminAccountDto } from './dto/update-admin-account.dto';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly userService: UserService,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly roleService: RoleService,
    private readonly systemSettings: SystemSettingsService,
  ) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // POST /auth/login
  async login(dto: LoginDto): Promise<LoginResult> {
    const userWithHash = await this.userService.findByUsername(dto.username);
    if (!userWithHash) {
      throw new UnauthorizedException('Invalid username or password');
    }

    if (userWithHash.lockedUntil && userWithHash.lockedUntil > new Date()) {
      throw new UnauthorizedException('Account is temporarily locked. Try again later.');
    }
    if (userWithHash.lockedUntil && userWithHash.lockedUntil <= new Date()) {
      await this.prisma.user.update({ where: { id: userWithHash.id }, data: { failedLoginAttempts: 0, lockedUntil: null } });
    }
    const isMatch = await this.userService.verifyPassword(userWithHash, dto.password);
    if (!isMatch) {
      const [maximum, duration] = await Promise.all([
        this.systemSettings.getValue<number>(SETTING_KEYS.maxLoginAttempts),
        this.systemSettings.getValue<number>(SETTING_KEYS.lockoutMinutes),
      ]);
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${userWithHash.id}))`;
        const current = await tx.user.findUniqueOrThrow({ where: { id: userWithHash.id }, select: { failedLoginAttempts: true } });
        const attempts = current.failedLoginAttempts + 1;
        await tx.user.update({ where: { id: userWithHash.id }, data: { failedLoginAttempts: attempts, lockedUntil: attempts >= maximum ? new Date(Date.now() + duration * 60_000) : null } });
      });
      throw new UnauthorizedException('Invalid username or password');
    }
    await this.prisma.user.update({ where: { id: userWithHash.id }, data: { failedLoginAttempts: 0, lockedUntil: null } });
    const { passwordHash: _, ...user } = userWithHash;

    if (user.status !== 'active') {
      throw new UnauthorizedException('Invalid username or password');
    }

    const payload: JwtPayload = {
      sub: user.id,
    };

    this.prisma.user
      .update({ where: { id: user.id }, data: { lastLoginAt: new Date() } })
      .catch((err: unknown) => {
        this.logger.error('Failed to update lastLoginAt', err);
      });

    return {
      accessToken: this.jwtService.sign(payload, { expiresIn: `${await this.systemSettings.getValue<number>(SETTING_KEYS.sessionMinutes)}m` }),
      user: await this.toUserResponse(user),
    };
  }

  // GET /auth/me
  async getMe(user: SafeUser): Promise<UserResponse> {
    return this.toUserResponse(user);
  }

  // POST /auth/update-password
  async updatePassword(actor: SafeUser, dto: UpdatePasswordDto) {
    const minimumLength = await this.systemSettings.getValue<number>(SETTING_KEYS.passwordLength);
    if (dto.newPassword.length < minimumLength) throw new BadRequestException(`Password must be at least ${minimumLength} characters`);
    if (dto.targetUserId && dto.targetUserId !== actor.id) {
      const actorRole = await this.roleService.findById(actor.roleId);
      if (actorRole.name.toLowerCase() !== ROLES.ADMIN) {
        throw new ForbiddenException('Only an administrator can reset another user password');
      }
      const target = await this.prisma.user.findUnique({
        where: { id: dto.targetUserId },
        include: { role: { select: { name: true } } },
      });
      if (!target) throw new UnauthorizedException('User not found');
      if (![ROLES.STUDENT, ROLES.FACULTY, ROLES.FINANCE].includes(target.role.name.toLowerCase() as 'student' | 'faculty' | 'finance')) {
        throw new BadRequestException('Only student, faculty, and finance passwords can be reset here');
      }
      await this.prisma.user.update({ where: { id: target.id }, data: {
        passwordHash: await argon2.hash(dto.newPassword), mustChangePassword: true,
      }});
      return { message: 'Password reset. The user must change it at next login.' };
    }

    const actorRole = await this.roleService.findById(actor.roleId);
    const canChangeOwnPassword = [ROLES.STUDENT, ROLES.FACULTY].includes(
      actorRole.name.toLowerCase() as 'student' | 'faculty',
    );
    const canCompleteFinanceReset =
      actorRole.name.toLowerCase() === ROLES.FINANCE && actor.mustChangePassword;
    if (!canChangeOwnPassword && !canCompleteFinanceReset) {
      throw new ForbiddenException('Self-service password change is for students and faculty');
    }
    if (!actor.mustChangePassword && !(await this.systemSettings.getValue<boolean>(SETTING_KEYS.selfServiceReset))) {
      throw new ForbiddenException('Self-service password changes are disabled by System Settings');
    }
    const actorWithHash = await this.userService.findByUsername(actor.username);
    if (!dto.currentPassword || !actorWithHash || !(await this.userService.verifyPassword(actorWithHash, dto.currentPassword))) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    await this.prisma.user.update({ where: { id: actor.id }, data: {
      passwordHash: await argon2.hash(dto.newPassword), mustChangePassword: false,
    }});
    return { message: 'Password updated successfully' };
  }

  // PATCH /auth/update-account
  async updateOwnAdminAccount(actor: SafeUser, dto: UpdateAdminAccountDto) {
    const actorRole = await this.roleService.findById(actor.roleId);
    if (actorRole.name.toLowerCase() !== ROLES.ADMIN) {
      throw new ForbiddenException('Only an administrator can update admin account credentials');
    }

    const currentUser = await this.prisma.user.findUnique({ where: { id: actor.id } });
    if (!currentUser || !(await this.userService.verifyPassword(currentUser, dto.currentPassword))) {
      throw new UnauthorizedException('Current password is incorrect');
    }

    const minimumLength = await this.systemSettings.getValue<number>(SETTING_KEYS.passwordLength);
    if (dto.newPassword !== undefined && dto.newPassword.length < minimumLength) {
      throw new BadRequestException(`Password must be at least ${minimumLength} characters`);
    }

    const normalizedUsername = dto.newUsername?.trim().toLowerCase();
    if (dto.newUsername !== undefined && !normalizedUsername) {
      throw new BadRequestException('Username cannot be empty');
    }
    if (normalizedUsername && normalizedUsername !== currentUser.username) {
      const existing = await this.prisma.user.findUnique({ where: { username: normalizedUsername } });
      if (existing) throw new ConflictException('Username is already in use');
    }
    if (!normalizedUsername && dto.newPassword === undefined) {
      throw new BadRequestException('Enter a new username or password');
    }

    const updated = await this.prisma.user.update({
      where: { id: actor.id },
      data: {
        ...(normalizedUsername ? { username: normalizedUsername } : {}),
        ...(dto.newPassword !== undefined ? { passwordHash: await argon2.hash(dto.newPassword), mustChangePassword: false } : {}),
      },
      omit: { passwordHash: true },
    });
    return { message: 'Admin account updated successfully', user: await this.toUserResponse(updated) };
  }

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  async validateUser(
    username: string,
    password: string,
  ): Promise<Omit<User, 'passwordHash'> | null> {
    const user = await this.userService.findByUsername(username);
    if (!user) return null;

    const isMatch = await this.userService.verifyPassword(user, password);
    if (!isMatch) return null;

    const { passwordHash: _, ...safeUser } = user;
    return safeUser;
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private async toUserResponse(user: SafeUser): Promise<UserResponse> {
    const permissions = await this.prisma.rolePermission.findMany({
      where: { roleId: user.roleId },
      select: { permission: { select: { name: true } } },
      orderBy: { permission: { name: 'asc' } },
    });
    return {
      id: user.id,
      username: user.username,
      portal: await this.getPortal(user.roleId),
      permissions: permissions.map((mapping) => mapping.permission.name),
      mustChangePassword: user.mustChangePassword,
    };
  }

  private async getPortal(roleId: string): Promise<string> {
    const role = await this.roleService.findById(roleId);
    return role.name.toLowerCase();
  }
}
