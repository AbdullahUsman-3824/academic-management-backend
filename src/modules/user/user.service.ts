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

@Injectable()
export class UserService {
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
    tx?: Prisma.TransactionClient,
  ): Promise<SafeUser> {
    const minimumLength = await this.settings.getValue<number>(SETTING_KEYS.passwordLength, tx ?? this.prisma);
    if (data.password.length < minimumLength) {
      throw new BadRequestException(`Passwords must be at least ${minimumLength} characters long`);
    }
    const client = tx ?? this.prisma;

    const existing = await client.user.findUnique({
      where: { username: data.username },
    });

    if (existing) {
      throw new ConflictException(
        `Username "${data.username}" is already in use`,
      );
    }

    // The student and faculty flows pass their transaction and a fixed role, so
    // only the public endpoint can ask for an admin account.
    if (!tx) {
      const role = await client.role.findUnique({ where: { id: data.roleId } });
      if (role?.name === ROLES.ADMIN) {
        throw new ForbiddenException(
          'Admin accounts can only be created by the developer',
        );
      }
    }

    const { password: _password, ...rest } = data;
    const passwordHash = await argon2.hash(data.password);
    const mustChangePassword = data.mustChangePassword ?? await this.settings.getValue<boolean>(SETTING_KEYS.firstPasswordChange, client);

    return client.user.create({
      data: { ...rest, mustChangePassword, passwordHash },
      omit: { passwordHash: true },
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
  async update(id: string, data: UpdateUserDto): Promise<SafeUser> {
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

    const { password, ...rest } = data;
    if (password && password.length < await this.settings.getValue<number>(SETTING_KEYS.passwordLength)) {
      throw new BadRequestException(`Passwords must be at least ${await this.settings.getValue<number>(SETTING_KEYS.passwordLength)} characters long`);
    }

    const updateData: Prisma.UserUncheckedUpdateInput = {
      ...rest,
      ...(password ? { passwordHash: await argon2.hash(password) } : {}),
    };

    return this.prisma.user.update({
      where: { id },
      data: updateData,
      omit: { passwordHash: true },
    });
  }

  // DELETE /users/:id
  /**
   * Permanently delete a user account.
   *
   * Finance operators are interchangeable — one issues a challan, another
   * records a payment, a third sets a due date — and the college, not the
   * individual, owns that work. So an account is always deletable and nothing
   * it did is lost or blocked:
   *  - every voucher/payment/audit/approval row stays in the database;
   *  - the operator's username is snapshotted as text onto the challans and
   *    payments they handled, so the money trail still says who did it after
   *    the login is gone (the user FK itself is cleared);
   *  - the deletion is written to the audit trail by the acting admin.
   *
   * Two safety rails remain: nobody deletes the account they are signed in on,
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
        await tx.auditLog.updateMany({
          where: { actorId: id },
          data: { actorId: null },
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
  async deactivate(id: string): Promise<SafeUser> {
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

    return this.prisma.user.update({
      where: { id },
      data: { status: USER_STATUS.INACTIVE },
      omit: { passwordHash: true },
    });
  }

  // PATCH /users/:id/activate
  async activate(id: string): Promise<SafeUser> {
    await this.findById(id);

    return this.prisma.user.update({
      where: { id },
      data: { status: USER_STATUS.ACTIVE },
      omit: { passwordHash: true },
    });
  }

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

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

  async findByUsername(username: string): Promise<User | null> {
    return this.prisma.user.findUnique({ where: { username } });
  }

  async verifyPassword(user: User, plainPassword: string): Promise<boolean> {
    return argon2.verify(user.passwordHash, plainPassword);
  }

  // ==========================================
  // PRIVATE HELPER METHODS
  // ==========================================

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
      Boolean(data.password) ||
      (data.username !== undefined && data.username !== existing.username);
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
