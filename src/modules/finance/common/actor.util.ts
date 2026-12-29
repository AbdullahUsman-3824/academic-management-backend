import { ROLES } from '../../../common/constants/roles';
import type { Prisma } from '../../../generated/prisma/client';

/**
 * Admins have the last word: what a finance officer can only propose takes
 * effect at once when an admin does it. The audit log still names them.
 */
export async function isAdmin(
  tx: Pick<Prisma.TransactionClient, 'user'>,
  actorId: string | undefined,
): Promise<boolean> {
  if (!actorId) return false;
  const actor = await tx.user.findUnique({
    where: { id: actorId },
    select: { role: { select: { name: true } } },
  });
  return actor?.role?.name.toLowerCase() === ROLES.ADMIN;
}
