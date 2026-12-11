import { PrismaClient } from '../../src/generated/prisma/client';
import { ROLES } from '../../src/common/constants/roles';

export async function seedRoles(prisma: PrismaClient) {
  console.log('👥 Seeding Roles...');
  const roles = Object.values(ROLES);
  const descriptions: Record<string, string> = {
    [ROLES.FINANCE]:
      'Finance Officer responsible for fee records, challans, payments, receipts, dues, reconciliation, adjustment requests, and financial reports.',
  };

  for (const name of roles) {
    await prisma.role.upsert({
      where: { name },
      update: descriptions[name] ? { description: descriptions[name] } : {},
      create: {
        name,
        ...(descriptions[name] ? { description: descriptions[name] } : {}),
      },
    });
  }

  console.log(`   ✓ Created ${roles.length} roles`);
}
