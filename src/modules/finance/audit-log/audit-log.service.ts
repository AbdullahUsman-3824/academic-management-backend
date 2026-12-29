import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { ROLES } from '../../../common/constants/roles';
import type { SafeUser } from '../../../common/types/user';
import type { QueryAuditLogDto } from './query-audit-log.dto';

const DAY_MS = 86_400_000;

/** What the finance office may see; everything else is for administrators. */
const FINANCE_ENTITIES = [
  'BatchFeePlan',
  'StudentFeeRecord',
  'FeeInstallment',
  'FeeVoucher',
  'PaymentRecord',
  'Scholarship',
];

@Injectable()
export class AuditLogService {
  constructor(private readonly prisma: PrismaService) {}

  // GET /finance/audit-log
  async list(query: QueryAuditLogDto, user: SafeUser) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const role = await this.prisma.role.findUnique({
      where: { id: user.roleId },
      select: { name: true },
    });
    const isAdmin = role?.name.toLowerCase() === ROLES.ADMIN;

    const where: Prisma.AuditLogWhereInput = {
      AND: [
        isAdmin ? {} : { entity: { in: FINANCE_ENTITIES } },
        query.entity ? { entity: query.entity } : {},
      ],
      ...(query.entityId && { entityId: query.entityId }),
      ...(query.actor && {
        actorName: { contains: query.actor, mode: 'insensitive' },
      }),
      ...((query.from || query.to) && {
        createdAt: {
          ...(query.from && { gte: new Date(query.from) }),
          ...(query.to && {
            lt: new Date(new Date(query.to).getTime() + DAY_MS),
          }),
        },
      }),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { items, meta: { page, limit, total } };
  }
}
