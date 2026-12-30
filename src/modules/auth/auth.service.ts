import { BadRequestException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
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
import { USER_STATUS } from '../../common/constants/user-status';
import { LoginThrottle } from './login-throttle';
import { TurnstileService } from './turnstile.service';
import { auditEntry } from '../finance/common/audit.util';
import { SystemSettingsService } from '../system-settings/system-settings.service';
import { SETTING_KEYS } from '../system-settings/settings.registry';

const LOGIN_FAILED =
  'Invalid username or password, or the account is temporarily locked';

@Injectable()
export class AuthService {
  private readonly throttle = new LoginThrottle();

  constructor(
    private readonly userService: UserService,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly roleService: RoleService,
    private readonly systemSettings: SystemSettingsService,
    private readonly turnstile: TurnstileService,
  ) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // POST /auth/login
  /**
   * Every failure looks the same from outside: unknown name, wrong password,
   * locked or inactive account all take as long and answer alike.
   */
  async login(dto: LoginDto, address = 'unknown'): Promise<LoginResult> {
    // Before anything is counted, so bots cannot lock accounts or a network.
    await this.turnstile.verify(dto.turnstileToken);
    this.throttle.reserve(address);
    const userWithHash = await this.userService.findByUsername(dto.username);
    const allowed =
      userWithHash !== null && (await this.reserveAttempt(userWithHash.id));
    const matches = await this.userService.verifyPassword(
      userWithHash,
      dto.password,
    );
    if (
      !userWithHash ||
      !allowed ||
      !matches ||
      userWithHash.status !== USER_STATUS.ACTIVE
    ) {
      throw new UnauthorizedException(LOGIN_FAILED);
    }

    this.throttle.release(address);
    const user = await this.prisma.user.update({
      where: { id: userWithHash.id },
      data: {
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
      },
      omit: { passwordHash: true },
    });

    return {
      accessToken: await this.signToken(user),
      user: await this.toUserResponse(user),
    };
  }

  // POST /auth/logout
  /** End the session on the server too, so a copied cookie stops working. */
  async logout(user: SafeUser): Promise<void> {
    await this.prisma.user.update({
      where: { id: user.id },
      data: { sessionVersion: { increment: 1 } },
    });
  }

  // GET /auth/me
  async getMe(user: SafeUser): Promise<UserResponse> {
    return this.toUserResponse(user);
  }

  // POST /auth/update-password
  /**
   * Changing a password signs the account out everywhere. For the caller's own
   * password a fresh token keeps just this session going.
   */
  async updatePassword(
    actor: SafeUser,
    dto: UpdatePasswordDto,
  ): Promise<{ message: string; accessToken?: string }> {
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
      const passwordHash = await argon2.hash(dto.newPassword);
      await this.prisma.$transaction([
        this.prisma.user.update({
          where: { id: target.id },
          data: {
            passwordHash,
            mustChangePassword: true,
            failedLoginAttempts: 0,
            lockedUntil: null,
            sessionVersion: { increment: 1 },
          },
        }),
        this.prisma.auditLog.create({
          data: auditEntry({
            entity: 'User',
            entityId: target.id,
            action: 'reset_password',
            actorId: actor.id,
            remarks: `Reset the password of "${target.username}"`,
          }),
        }),
      ]);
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
    // Counted like a login, so an open session cannot be used to guess it.
    if (
      !dto.currentPassword ||
      !actorWithHash ||
      !(await this.reserveAttempt(actor.id)) ||
      !(await this.userService.verifyPassword(actorWithHash, dto.currentPassword))
    ) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    if (dto.newPassword === dto.currentPassword) {
      throw new BadRequestException(
        'Choose a new password that is different from the current one',
      );
    }
    if (await this.systemSettings.isStudentPassword(dto.newPassword)) {
      throw new BadRequestException(
        'Choose your own password, not the default one every student knows',
      );
    }
    const user = await this.prisma.user.update({
      where: { id: actor.id },
      data: {
        passwordHash: await argon2.hash(dto.newPassword),
        mustChangePassword: false,
        failedLoginAttempts: 0,
        lockedUntil: null,
        sessionVersion: { increment: 1 },
      },
      omit: { passwordHash: true },
    });
    return {
      message: 'Password updated successfully',
      accessToken: await this.signToken(user),
    };
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private async signToken(user: Pick<User, 'id' | 'sessionVersion'>) {
    const payload: JwtPayload = { sub: user.id, sv: user.sessionVersion };
    const minutes = await this.systemSettings.getValue<number>(
      SETTING_KEYS.sessionMinutes,
    );
    return this.jwtService.sign(payload, { expiresIn: `${minutes}m` });
  }

  /**
   * Count one attempt before the password is checked. The count and the lock are
   * a single statement, so parallel guesses can never get more tries than the
   * limit. Returns false while the account is locked.
   */
  private async reserveAttempt(userId: string): Promise<boolean> {
    const [maximum, minutes] = await Promise.all([
      this.systemSettings.getValue<number>(SETTING_KEYS.maxLoginAttempts),
      this.systemSettings.getValue<number>(SETTING_KEYS.lockoutMinutes),
    ]);
    const reserved = await this.prisma.$executeRaw`
      UPDATE "users" SET
        "failed_login_attempts" =
          CASE WHEN "locked_until" IS NULL THEN "failed_login_attempts" ELSE 0 END + 1,
        "locked_until" =
          CASE WHEN CASE WHEN "locked_until" IS NULL THEN "failed_login_attempts" ELSE 0 END + 1 >= ${maximum}::int
            THEN (now() AT TIME ZONE 'UTC') + make_interval(mins => ${minutes}::int)
          END
      WHERE "id" = ${userId}::uuid
        AND ("locked_until" IS NULL OR "locked_until" <= (now() AT TIME ZONE 'UTC'))`;
    return reserved === 1;
  }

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
