import type { Prisma } from '../../../generated/prisma/client';

/**
 * Builds an `AuditLog` create payload for a money mutation. Used inside the
 * same transaction as the change it records, so a mutation can never be
 * committed without its audit trail. The database fills in the actor's name and
 * refuses any later change to the row.
 */
export function auditEntry(params: {
  entity: string;
  entityId: string;
  action: string;
  actorId?: string | null;
  amount?: string | number | null;
  beforeJson?: unknown;
  afterJson?: unknown;
  remarks?: string | null;
}): Prisma.AuditLogUncheckedCreateInput {
  return {
    entity: params.entity,
    entityId: params.entityId,
    action: params.action,
    actorId: params.actorId ?? null,
    amount: params.amount ?? null,
    beforeJson: params.beforeJson ?? undefined,
    afterJson: params.afterJson ?? undefined,
    remarks: params.remarks ?? null,
  };
}
