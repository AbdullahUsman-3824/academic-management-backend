import {
  BadRequestException,
  ConflictException,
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

@Injectable()
export class UserService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Create a new user.
   * Throws ConflictException if the username is already taken.
   */
  async create(
    data: CreateUserDto,
    tx?: Prisma.TransactionClient,
  ): Promise<SafeUser> {
    if (data.password.length < 12) {
      throw new BadRequestException('Passwords must be at least 12 characters long');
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

    const { password: _password, ...rest } = data;
    const passwordHash = await argon2.hash(data.password);

    return client.user.create({
      data: { ...rest, passwordHash },
      omit: { passwordHash: true },
    });
  }

  async findAll(): Promise<(Omit<User, 'passwordHash'> & { role: Role | null })[]> {
    return this.prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      omit: { passwordHash: true },
      include: { role: true },
    });
  }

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

  async findForAuthentication(id: string): Promise<SafeUser> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        username: true,
        roleId: true,
        status: true,
        lastLoginAt: true,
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

  async update(id: string, data: UpdateUserDto): Promise<SafeUser> {
    const existing = await this.prisma.user.findUnique({
      where: { id },
      include: { role: { select: { name: true } } },
    });
    if (!existing) throw new NotFoundException(`User with id ${id} not found`);

    if (data.roleId && !(await this.prisma.role.findUnique({ where: { id: data.roleId } }))) {
      throw new NotFoundException('Role not found');
    }
    const changingAdmin =
      existing.role.name === ROLES.ADMIN &&
      ((data.roleId && data.roleId !== existing.roleId) ||
        data.status === USER_STATUS.INACTIVE);
    if (changingAdmin && existing.status === USER_STATUS.ACTIVE) {
      await this.ensureAnotherActiveAdminExists(id);
    }

    const { password, ...rest } = data;
    if (password && password.length < 12) {
      throw new BadRequestException('Passwords must be at least 12 characters long');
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

  async activate(id: string): Promise<SafeUser> {
    await this.findById(id);

    return this.prisma.user.update({
      where: { id },
      data: { status: USER_STATUS.ACTIVE },
      omit: { passwordHash: true },
    });
  }

  async verifyPassword(user: User, plainPassword: string): Promise<boolean> {
    return argon2.verify(user.passwordHash, plainPassword);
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
