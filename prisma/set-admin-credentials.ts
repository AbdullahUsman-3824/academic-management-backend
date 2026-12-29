/**
 * Developer-only: set the admin login to ADMIN_USERNAME / ADMIN_PASSWORD from
 * the environment. The portal and the API cannot change admin credentials.
 *
 *   npm run admin:credentials                  (one admin account)
 *   npm run admin:credentials -- <username>    (several: name the one to change)
 */
import 'dotenv/config';
import * as argon2 from 'argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { ROLES } from '../src/common/constants/roles.js';

// TLS follows the connection string, and the server's certificate is checked.
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function main() {
  const username = process.env.ADMIN_USERNAME?.trim();
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    throw new Error('ADMIN_USERNAME / ADMIN_PASSWORD not set in env');
  }
  if (password.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters long');
  }

  const currentUsername = process.argv[2];
  const admins = await prisma.user.findMany({
    where: {
      role: { name: ROLES.ADMIN },
      ...(currentUsername ? { username: currentUsername } : {}),
    },
    select: { id: true, username: true },
  });
  if (admins.length === 0) {
    throw new Error(
      currentUsername
        ? `No admin account is named "${currentUsername}"`
        : 'There is no admin account yet. Run the seed to create it.',
    );
  }
  if (admins.length > 1) {
    throw new Error(
      `There are several admin accounts (${admins.map((a) => a.username).join(', ')}). Add the username of the one to change.`,
    );
  }

  const [admin] = admins;
  const taken = await prisma.user.findUnique({ where: { username } });
  if (taken && taken.id !== admin.id) {
    throw new Error(`Username "${username}" is already in use`);
  }

  await prisma.user.update({
    where: { id: admin.id },
    data: {
      username,
      passwordHash: await argon2.hash(password),
      mustChangePassword: false,
      failedLoginAttempts: 0,
      lockedUntil: null,
      sessionVersion: { increment: 1 },
    },
  });
  console.log(
    `Admin "${admin.username}" now signs in as "${username}" with the password from ADMIN_PASSWORD.`,
  );
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
