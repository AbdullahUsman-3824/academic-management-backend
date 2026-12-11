import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Role } from '../../../generated/prisma/client.js';
import { CreateRoleDto } from '../dto/create-role.dto';
import { ROLES } from '../../../common/constants/roles';

@Injectable()
export class RoleService {
  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CONTROLLER METHODS
  // ==========================================

  // GET /roles
  async findAll(): Promise<Role[]> {
    return this.prisma.role.findMany({ orderBy: { name: 'asc' } });
  }

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  async findById(id: string): Promise<Role> {
    const role = await this.prisma.role.findUnique({ where: { id } });

    if (!role) {
      throw new NotFoundException(`Role with id ${id} not found`);
    }

    return role;
  }

  async findByName(name: string): Promise<Role> {
    const role = await this.prisma.role.findUnique({ where: { name } });

    if (!role) {
      throw new NotFoundException(`Role "${name}" not found`);
    }

    return role;
  }

  async create(dto: CreateRoleDto): Promise<Role> {
    const name = dto.name.trim().toLowerCase();
    if (await this.prisma.role.findUnique({ where: { name } })) {
      throw new ConflictException(`Role "${name}" already exists`);
    }
    return this.prisma.role.create({ data: { ...dto, name } });
  }

  async delete(id: string): Promise<void> {
    const role = await this.findById(id);
    if (role.name === ROLES.ADMIN) {
      throw new ConflictException('The built-in admin role cannot be deleted');
    }
    const userCount = await this.prisma.user.count({ where: { roleId: id } });
    if (userCount > 0) {
      throw new ConflictException(
        'Move users to another role before deleting this role',
      );
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId: id } });
      await tx.role.delete({ where: { id } });
    });
  }
}
