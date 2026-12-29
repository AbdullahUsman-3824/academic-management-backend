import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import { PrismaService } from '../../database/prisma.service';
import { Prisma, User, Role } from '../../generated/prisma/client.js';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { SafeUser } from '../../common/types/user';
import { USER_STATUS } from '../../common/constants/user-status';
import { ROLES } from '../../common/constants/roles';
import { SystemSettingsService } from '../system-settings/system-settings.service';
import { SETTING_KEYS } from '../system-settings/settings.registry';
import { auditEntry } from '../finance/common/audit.util';
import {
  generateTemporaryPassword,
  hashTemporaryPassword,
} from '../../common/security/passwords';

@Injectable()
export class UserService {
  private unknownUserHash?: Promise<string>;

  constructor(private readonly prisma: PrismaService, private readonly settings: SystemSettingsService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // POST /users
  /**
   * Create a new user.
   * Throws ConflictException if the username is already taken.
   */
  async create(
    data: CreateUserDto & { mustChangePassword?: boolean },
    actorId?: string,
  ): Promise<SafeUser> {
    const minimumLength = await this.settings.getValue<number>(SETTING_KEYS.passwordLength);
    if (data.password.length < minimumLength) {
      throw new BadRequestException(`Passwords must be at least ${minimumLength} characters long`);
    }
    const existing = await this.prisma.user.findUnique({
      where: { username: data.username },
    });

    if (existing) {
      throw new ConflictException(
        `Username "${data.username}" is already in use`,
      );
    }

    const role = await this.prisma.role.findUnique({
      where: { id: data.roleId },
    });
    if (role?.name === ROLES.ADMIN) {
      throw new ForbiddenException(
        'Admin accounts can only be created by the developer',
      );
    }

    const { password: _password, ...rest } = data;
    const passwordHash = await argon2.hash(data.password);
    const mustChangePassword = data.mustChangePassword ?? await this.settings.getValue<boolean>(SETTING_KEYS.firstPasswordChange);

    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { ...rest, mustChangePassword, passwordHash },
        omit: { passwordHash: true },
      });
      await this.audit(tx, 'create', user, actorId, undefined, {
        username: user.username,
        role: role?.name ?? null,
        status: user.status,
      });
      return user;
    });
  }

  // GET /users
  async findAll(): Promise<(Omit<User, 'passwordHash'> & { role: Role | null })[]> {
    return this.prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      omit: { passwordHash: true },
      include: { role: true },
    });
  }

  // GET /users/:id
  async findById(id: string): Promise<SafeUser> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      omit: { passwordHash: true },
    });

    if (!user) {
      throw new NotFoundException(`User with id ${id} not found`);
    }

    return user;
  }

  // PATCH /users/:id
  async update(
    id: string,
    data: UpdateUserDto,
    actorId?: string,
  ): Promise<SafeUser> {
    const existing = await this.prisma.user.findUnique({
      where: { id },
      include: { role: { select: { name: true } } },
    });
    if (!existing) throw new NotFoundException(`User with id ${id} not found`);

    const newRole = data.roleId
      ? await this.prisma.role.findUnique({ where: { id: data.roleId } })
      : null;
    if (data.roleId && !newRole) {
      throw new NotFoundException('Role not found');
    }
    this.ensureAdminLoginUnchanged(existing, data, newRole?.name);
    const changingAdmin =
      existing.role.name === ROLES.ADMIN &&
      ((data.roleId && data.roleId !== existing.roleId) ||
        data.status === USER_STATUS.INACTIVE);
    if (changingAdmin && existing.status === USER_STATUS.ACTIVE) {
      await this.ensureAnotherActiveAdminExists(id);
    }

    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: {
          ...data,
          // New rights or a closed account end the sessions that are open.
          ...(((newRole && newRole.id !== existing.roleId) ||
            (data.status && data.status !== existing.status)) && {
            sessionVersion: { increment: 1 },
          }),
        },
        omit: { passwordHash: true },
      });
      await this.audit(
        tx,
        'update',
        user,
        actorId,
        {
          username: existing.username,
          role: existing.role.name,
          status: existing.status,
        },
        {
          username: user.username,
          role: newRole?.name ?? existing.role.name,
          status: user.status,
        },
      );
      return user;
    });
  }

  // DELETE /users/:id
  /**
   * Permanently delete a user account.
   *
   * Finance operators are interchangeable — one issues a challan, another
   * records a payment, a third sets a due date — and the college, not the
   * individual, owns that work. So an account is deletable and nothing it did
   * is lost:
   *  - every voucher/payment/audit/approval row stays in the database;
   *  - the operator's username is snapshotted as text onto the challans and
   *    payments they handled, so the money trail still says who did it after
   *    the login is gone (the user FK itself is cleared);
   *  - the audit log keeps the name and id of whoever acted, unchanged;
   *  - the deletion is written to the audit trail by the acting admin.
   *
   * Work still waiting for a second person has to be decided first: once its
   * author is gone, nothing could stop them approving it from a new account.
   *
   * Two more safety rails: nobody deletes the account they are signed in on,
   * and the last admin account cannot be removed (that would lock everyone out
   * of the portal).
   */
  async remove(id: string, actorId?: string): Promise<SafeUser> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        username: true,
        role: { select: { name: true } },
      },
    });

    if (!user) {
      throw new NotFoundException(`User with id ${id} not found`);
    }

    if (user.id === actorId) {
      throw new BadRequestException('You cannot delete your own account.');
    }

    if (user.role?.name === ROLES.ADMIN) {
      const adminCount = await this.prisma.user.count({
        where: { role: { name: ROLES.ADMIN } },
      });
      if (adminCount <= 1) {
        throw new BadRequestException(
          'This is the only admin account left — deleting it would lock everyone out of the portal.',
        );
      }
    }

    const [facultyProfiles, studentProfiles] = await Promise.all([
      this.prisma.faculty.count({ where: { userId: id } }),
      this.prisma.student.count({ where: { userId: id } }),
    ]);
    if (facultyProfiles > 0 || studentProfiles > 0) {
      throw new BadRequestException(
        `"${user.username}" is the login of a ${
          facultyProfiles > 0 ? 'faculty' : 'student'
        } profile. Remove that profile in ${
          facultyProfiles > 0 ? 'Faculty' : 'Student'
        } Management instead.`,
      );
    }

    await this.ensureNothingAwaitsDecision(id, user.username);

    return this.prisma.$transaction(
      async (tx) => {
        // One statement per table: keep the operator's name on the money trail
        // and drop the live FK in the same write. Each round trip to this
        // database costs seconds, so the statements are kept minimal and the
        // timeout generous.
        await tx.feeVoucher.updateMany({
          where: { issuedById: id },
          data: { issuedById: null, issuedByName: user.username },
        });
        await tx.feeVoucher.updateMany({
          where: { printedById: id },
          data: { printedById: null, printedByName: user.username },
        });
        await tx.paymentRecord.updateMany({
          where: { receivedById: id },
          data: { receivedById: null, receivedByName: user.username },
        });
        await tx.scholarship.updateMany({
          where: { approvedById: id },
          data: { approvedById: null },
        });
        await tx.studentCourseResult.updateMany({
          where: { finalizedBy: id },
          data: { finalizedBy: null },
        });

        await tx.auditLog.create({
          data: {
            entity: 'User',
            entityId: id,
            action: 'delete',
            actorId: actorId ?? null,
            remarks: `Deleted account "${user.username}" (${
              user.role?.name ?? 'no role'
            })`,
          },
        });

        return tx.user.delete({
          where: { id },
          omit: { passwordHash: true },
        });
      },
      { timeout: 120_000 },
    );
  }

  // GET /users/by-email
  async findByEmail(email: string): Promise<SafeUser | null> {
    const userWithStudent = await this.prisma.user.findFirst({
      where: { student: { email } },
      omit: { passwordHash: true },
    });

    if (userWithStudent) return userWithStudent;

    return this.prisma.user.findFirst({
      where: { faculty: { email } },
      omit: { passwordHash: true },
    });
  }

  // PATCH /users/:id/deactivate
  async deactivate(id: string, actorId?: string): Promise<SafeUser> {
    const existing = await this.prisma.user.findUnique({
      where: { id },
      include: { role: { select: { name: true } } },
    });
    if (!existing) throw new NotFoundException(`User with id ${id} not found`);
    if (
      existing.role.name === ROLES.ADMIN &&
      existing.status === USER_STATUS.ACTIVE
    ) {
      await this.ensureAnotherActiveAdminExists(id);
    }

    return this.setStatus(id, existing.status, USER_STATUS.INACTIVE, actorId);
  }

  // PATCH /users/:id/activate
  async activate(id: string, actorId?: string): Promise<SafeUser> {
    const existing = await this.findById(id);
    return this.setStatus(id, existing.status, USER_STATUS.ACTIVE, actorId);
  }

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  /**
   * Create the login of a faculty member inside the caller's
   * transaction. The password is random, returned only here so it can be handed
   * over once, and has to be replaced at the first sign-in.
   */
  async createWithTemporaryPassword(
    data: { username: string; roleId: string },
    tx: Prisma.TransactionClient,
  ): Promise<{ user: SafeUser; temporaryPassword: string }> {
    const minimumLength = await this.settings.getValue<number>(
      SETTING_KEYS.passwordLength,
      tx,
    );
    const temporaryPassword = generateTemporaryPassword(minimumLength);
    const user = await tx.user.create({
      data: {
        ...data,
        passwordHash: await hashTemporaryPassword(temporaryPassword),
        mustChangePassword: true,
      },
      omit: { passwordHash: true },
    });
    return { user, temporaryPassword };
  }

  async findForAuthentication(id: string): Promise<SafeUser> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        username: true,
        roleId: true,
        status: true,
        lastLoginAt: true,
        mustChangePassword: true,
        sessionVersion: true,
        createdAt: true,
        updatedAt: true,
        student: { select: { status: true } },
        faculty: { select: { status: true } },
      },
    });
    if (!user) throw new NotFoundException(`User with id ${id} not found`);
    if (
      user.status !== USER_STATUS.ACTIVE ||
      user.student?.status === 'inactive' ||
      user.faculty?.status === 'inactive'
    ) {
      throw new NotFoundException(`User with id ${id} is inactive`);
    }
    const { student: _student, faculty: _faculty, ...safeUser } = user;
    return safeUser;
  }

  /**
   * Usernames made from registration numbers are stored in lower case, but
   * people type them as printed on their card. An exact match always wins.
   */
  async findByUsername(username: string): Promise<User | null> {
    const users = await this.prisma.user.findMany({
      where: { username: { in: [username, username.trim().toLowerCase()] } },
    });
    return users.find((user) => user.username === username) ?? users[0] ?? null;
  }

  /** Without an account the same work is done, so timing tells nothing. */
  async verifyPassword(
    user: User | null,
    plainPassword: string,
  ): Promise<boolean> {
    this.unknownUserHash ??= argon2.hash(generateTemporaryPassword());
    const hash = user?.passwordHash ?? (await this.unknownUserHash);
    const matches = await argon2.verify(hash, plainPassword);
    return user !== null && matches;
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

  private async audit(
    tx: Prisma.TransactionClient,
    action: string,
    user: { id: string; username: string },
    actorId?: string,
    beforeJson?: unknown,
    afterJson?: unknown,
  ) {
    await tx.auditLog.create({
      data: auditEntry({
        entity: 'User',
        entityId: user.id,
        action,
        actorId,
        beforeJson,
        afterJson,
        remarks: `Account "${user.username}"`,
      }),
    });
  }

  private async setStatus(
    id: string,
    from: string,
    to: string,
    actorId?: string,
  ): Promise<SafeUser> {
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id },
        data: { status: to, sessionVersion: { increment: 1 } },
        omit: { passwordHash: true },
      });
      await this.audit(
        tx,
        to === USER_STATUS.ACTIVE ? 'activate' : 'deactivate',
        user,
        actorId,
        { status: from },
        { status: to },
      );
      return user;
    });
  }

  private async ensureNothingAwaitsDecision(id: string, username: string) {
    const [payments, plans, waivers, revocations, pendingScholarships] =
      await Promise.all([
        this.prisma.paymentRecord.count({
          where: { receivedById: id, status: 'PENDING' },
        }),
        this.prisma.batchFeePlan.count({
          where: { proposedById: id, status: 'DRAFT' },
        }),
        this.prisma.feeVoucher.count({ where: { waiverRequestedById: id } }),
        this.prisma.scholarship.count({
          where: { revokeRequestedById: id, status: 'ACTIVE' },
        }),
        this.prisma.scholarship.findMany({
          where: { status: 'PENDING' },
          select: { id: true },
        }),
      ]);
    const scholarships =
      pendingScholarships.length === 0
        ? 0
        : await this.prisma.auditLog.count({
            where: {
              entity: 'Scholarship',
              entityId: { in: pendingScholarships.map((s) => s.id) },
              actorId: id,
            },
          });
    const waiting = [
      [payments, 'payments'],
      [plans, 'fee structure drafts'],
      [waivers, 'fine waivers'],
      [scholarships, 'scholarships'],
      [revocations, 'scholarship revocations'],
    ].filter(([count]) => (count as number) > 0);
    if (waiting.length > 0) {
      throw new ConflictException(
        `"${username}" has ${waiting.map(([, name]) => name).join(', ')} waiting for approval. Decide on them first, or deactivate the account instead.`,
      );
    }
  }

  /**
   * Admin logins belong to the developer (`npm run admin:credentials`). A role
   * change counts too: demoting an admin, resetting the password and promoting
   * the account again would get around the rule.
   */
  private ensureAdminLoginUnchanged(
    existing: { username: string; roleId: string; role: { name: string } },
    data: UpdateUserDto,
    newRoleName?: string,
  ) {
    const isAdmin = existing.role.name === ROLES.ADMIN;
    const changesLogin =
      data.username !== undefined && data.username !== existing.username;
    const changesRole =
      data.roleId !== undefined && data.roleId !== existing.roleId;

    if (
      (isAdmin && (changesLogin || changesRole)) ||
      (!isAdmin && newRoleName === ROLES.ADMIN)
    ) {
      throw new ForbiddenException(
        'Admin logins can only be changed by the developer',
      );
    }
  }

  private async ensureAnotherActiveAdminExists(excludedUserId: string) {
    const activeAdmins = await this.prisma.user.count({
      where: {
        id: { not: excludedUserId },
        status: USER_STATUS.ACTIVE,
        role: { name: ROLES.ADMIN },
      },
    });
    if (activeAdmins === 0) {
      throw new ConflictException('Cannot disable or demote the last active administrator');
    }
  }
}
