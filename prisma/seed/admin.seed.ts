import * as argon2 from 'argon2';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import { ROLES } from '../../src/common/constants/roles.js';

export async function seedAdmin(prisma: PrismaClient) {
  console.log('👤 Seeding Admin...');

  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;

  if (!username || !password) {
    throw new Error('ADMIN_USERNAME / ADMIN_PASSWORD not set in env');
  }
  if (password.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters long');
  }

  const passwordHash = await argon2.hash(password);

  const adminRole = await prisma.role.findUniqueOrThrow({
    where: { name: ROLES.ADMIN },
  });

  await prisma.user.upsert({
    where: { username },
    update: {
      roleId: adminRole.id,
    },
    create: {
      username,
      passwordHash,
      roleId: adminRole.id,
    },
  });

  console.log(`   ✓ Admin "${username}" seeded`);
}
