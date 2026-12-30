/**
 * Replace the old shared faculty password. Every faculty account that never chose
 * its own password gets a random one, is signed out, and must change it at the
 * next login. The new passwords are written once to a CSV file. Students share the
 * default password from System Settings and are not touched.
 *
 *   npm run passwords:reset -- <file.csv>
 *
 * Hand the passwords over privately, then delete the file.
 */
import 'dotenv/config';
import { existsSync, writeFileSync } from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { ROLES } from '../src/common/constants/roles.js';
import {
  generateTemporaryPassword,
  hashTemporaryPassword,
} from '../src/common/security/passwords.js';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

const cell = (value: string) =>
  `"${(/^[=+\-@\t\r]/.test(value) ? `'${value}` : value).replace(/"/g, '""')}"`;

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('Name the CSV file to write, e.g. passwords.csv');
  if (existsSync(file)) throw new Error(`"${file}" already exists`);

  const users = await prisma.user.findMany({
    where: {
      mustChangePassword: true,
      role: { name: ROLES.FACULTY },
    },
    select: { id: true, username: true },
    orderBy: { username: 'asc' },
  });
  const accounts = await Promise.all(
    users.map(async (user) => {
      const password = generateTemporaryPassword();
      return { ...user, password, hash: await hashTemporaryPassword(password) };
    }),
  );

  // Write the file first: a password nobody can read would lock its owner out.
  writeFileSync(
    file,
    ['Username,Temporary password']
      .concat(
        accounts.map((a) =>
          [a.username, a.password].map(cell).join(','),
        ),
      )
      .join('\r\n'),
    { flag: 'wx', mode: 0o600 },
  );
  await prisma.$transaction(
    async (tx) => {
      for (const account of accounts) {
        // Skip anyone who chose a password in the meantime.
        await tx.user.updateMany({
          where: { id: account.id, mustChangePassword: true },
          data: {
            passwordHash: account.hash,
            failedLoginAttempts: 0,
            lockedUntil: null,
            sessionVersion: { increment: 1 },
          },
        });
      }
    },
    { maxWait: 10_000, timeout: 600_000 },
  );
  console.log(`${accounts.length} account(s) reset. Passwords are in ${file}`);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
