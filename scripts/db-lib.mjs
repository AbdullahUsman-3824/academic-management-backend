import { spawnSync } from 'node:child_process';
import 'dotenv/config';
import pg from 'pg';

// Everything else in the query string is for Prisma and would stop libpq.
const LIBPQ_PARAMS = new Set(['sslmode', 'sslrootcert', 'channel_binding']);

export function fail(message) {
  console.error(`\n✖ ${message}`);
  process.exit(1);
}

/** The database to back up or migrate. Poolers cannot serve either job. */
export function sourceUrl() {
  const raw = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
  if (!raw) fail('Set DIRECT_DATABASE_URL or DATABASE_URL');
  const url = parse(raw);
  if (/pool|pgbouncer/i.test(url.hostname)) {
    fail(
      `${url.hostname} is a connection pooler. Set DIRECT_DATABASE_URL to the direct connection string from your database provider.`,
    );
  }
  return url;
}

export function parse(raw) {
  try {
    return new URL(raw);
  } catch {
    // The default error message would print the password.
    return fail('The database URL is not valid');
  }
}

/** Host and database name only, safe to print. */
export const describe = (url) => `${url.host}${url.pathname}`;

/** Runs a PostgreSQL tool. The password travels in the environment, not argv. */
export function pgTool(tool, url, args) {
  const target = new URL(url);
  const password = decodeURIComponent(target.password);
  target.password = '';
  for (const key of [...target.searchParams.keys()]) {
    if (!LIBPQ_PARAMS.has(key)) target.searchParams.delete(key);
  }
  run(tool, [`--dbname=${target.href}`, ...args], { PGPASSWORD: password });
}

export function run(command, args, env = {}) {
  const result = spawnSync(command, args, {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, ...env },
  });
  if (result.error?.code === 'ENOENT') {
    fail(`${command} was not found. Install the PostgreSQL client tools.`);
  }
  if (result.status !== 0) fail(`${command} failed`);
}

export async function withClient(url, work) {
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function tableNames(client) {
  const { rows } = await client.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`,
  );
  return rows.map((row) => row.tablename);
}
