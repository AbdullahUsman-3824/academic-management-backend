// Usage: RESTORE_DATABASE_URL=<empty database> pnpm db:restore <dump file>
// Only fills an empty database, so it can never overwrite live data. To recover,
// restore into a new database and then point DATABASE_URL at it.
import { existsSync } from 'node:fs';
import {
  describe,
  fail,
  parse,
  pgTool,
  tableNames,
  withClient,
} from './db-lib.mjs';

const file = process.argv[2];
if (!file || !existsSync(file)) fail('Give the path of an existing dump file');
if (!process.env.RESTORE_DATABASE_URL) {
  fail('Set RESTORE_DATABASE_URL to an empty database');
}
const url = parse(process.env.RESTORE_DATABASE_URL);

const existing = await withClient(url, tableNames);
if (existing.length > 0) {
  fail(`${describe(url)} is not empty (${existing.length} tables)`);
}

console.log(`Restoring into ${describe(url)}`);
pgTool('pg_restore', url, [
  '--single-transaction',
  '--exit-on-error',
  '--no-owner',
  '--no-privileges',
  file,
]);

await withClient(url, async (client) => {
  const tables = await tableNames(client);
  let rows = 0;
  for (const table of tables) {
    const result = await client.query(
      `SELECT count(*)::int AS n FROM ${client.escapeIdentifier(table)}`,
    );
    rows += result.rows[0].n;
  }
  if (!tables.includes('_prisma_migrations') || rows === 0) {
    fail('The restored database is incomplete');
  }
  console.log(`✔ Restored ${tables.length} tables with ${rows} rows`);
});
