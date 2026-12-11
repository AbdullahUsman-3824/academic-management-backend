import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Permission } from '../../../generated/prisma/client.js';
import { ROLES } from '../../../common/constants/roles';

@Injectable()
export class RolePermissionService {
  constructor(private readonly prisma: PrismaService) {}

  // ==========================================
  // CROSS-MODULE METHODS
  // ==========================================

  /**
   * Assign a permission to a role.
   * Throws ConflictException if the mapping already exists.
   */
  async assignPermission(roleId: string, permissionId: string): Promise<void> {
    const existing = await this.prisma.rolePermission.findUnique({
      where: { roleId_permissionId: { roleId, permissionId } },
    });

    if (existing) {
      throw new ConflictException(
        `Permission ${permissionId} is already assigned to role ${roleId}`,
      );
    }

    await this.prisma.rolePermission.create({
      data: { roleId, permissionId },
    });
  }

  /**
   * Remove a permission from a role.
   * Throws NotFoundException if the mapping does not exist.
   */
  async removePermission(roleId: string, permissionId: string): Promise<void> {
    const existing = await this.prisma.rolePermission.findUnique({
      where: { roleId_permissionId: { roleId, permissionId } },
    });

    if (!existing) {
      throw new NotFoundException(
        `Permission ${permissionId} is not assigned to role ${roleId}`,
      );
    }

    await this.prisma.rolePermission.delete({
      where: { roleId_permissionId: { roleId, permissionId } },
    });
  }

  /**
   * Get all permissions assigned to a role.
   */
  async getPermissions(roleId: string): Promise<Permission[]> {
    const mappings: { permission: Permission }[] =
      await this.prisma.rolePermission.findMany({
        where: { roleId },
        include: { permission: true },
        orderBy: { permission: { name: 'asc' } },
      });

    return mappings.map((rp) => rp.permission);
  }

  /**
   * Check whether a role has a specific permission.
   */
  async hasPermission(roleId: string, permissionId: string): Promise<boolean> {
    const mapping = await this.prisma.rolePermission.findUnique({
      where: { roleId_permissionId: { roleId, permissionId } },
    });

    return mapping !== null;
  }

  async replacePermissions(roleId: string, permissionIds: string[]): Promise<void> {
    const role = await this.prisma.role.findUnique({ where: { id: roleId } });
    if (!role) throw new NotFoundException(`Role with id ${roleId} not found`);
    if (role.name === ROLES.ADMIN) {
      throw new ConflictException('The built-in admin role always retains all permissions');
    }

    const uniqueIds = [...new Set(permissionIds)];
    const found = await this.prisma.permission.findMany({
      where: { id: { in: uniqueIds } },
      select: { id: true },
    });
    if (found.length !== uniqueIds.length) {
      throw new NotFoundException('One or more permissions were not found');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId } });
      if (uniqueIds.length) {
        await tx.rolePermission.createMany({
          data: uniqueIds.map((permissionId) => ({ roleId, permissionId })),
        });
      }
    });
  }
}
