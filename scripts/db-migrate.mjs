// Usage: pnpm db:migrate [--yes] [--allow-destructive] [--no-backup]
// Without --yes it only lists what is pending. With it: back up, then migrate.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { backup } from './db-backup.mjs';
import {
  describe,
  fail,
  run,
  sourceUrl,
  tableNames,
  withClient,
} from './db-lib.mjs';

const { values: options } = parseArgs({
  options: {
    yes: { type: 'boolean' },
    'allow-destructive': { type: 'boolean' },
    'no-backup': { type: 'boolean' },
  },
});

const MIGRATIONS = path.resolve('prisma/migrations');
const DESTRUCTIVE =
  /^TRUNCATE\b|\b(DROP\s+(TABLE|COLUMN|TYPE|SCHEMA)|DELETE\s+FROM|SET\s+DATA\s+TYPE|ALTER\s+COLUMN\s+\S+\s+TYPE)\b/i;

const destructiveLines = (name) =>
  readFileSync(path.join(MIGRATIONS, name, 'migration.sql'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/--.*$/, '').trim())
    .filter((line) => DESTRUCTIVE.test(line));

const url = sourceUrl();
const { tables, history } = await withClient(url, async (client) => {
  const names = await tableNames(client);
  const result = names.includes('_prisma_migrations')
    ? await client.query(
        'SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations',
      )
    : { rows: [] };
  return { tables: names, history: result.rows };
});

const broken = history.filter((row) => !row.finished_at && !row.rolled_back_at);
if (broken.length > 0) {
  fail(
    `Failed earlier and must be resolved first: ${broken.map((row) => row.migration_name).join(', ')}`,
  );
}

const applied = new Set(
  history.filter((row) => row.finished_at && !row.rolled_back_at).map((row) => row.migration_name),
);
const pending = readdirSync(MIGRATIONS, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && !applied.has(entry.name))
  .map((entry) => entry.name)
  .sort();

console.log(`Database: ${describe(url)}`);
console.log(`Applied: ${applied.size}, pending: ${pending.length}`);
let destructive = false;
for (const name of pending) {
  const lines = destructiveLines(name);
  destructive ||= lines.length > 0;
  console.log(`  ${name}`);
  for (const line of lines) console.log(`    ! ${line}`);
}

if (pending.length === 0) {
  console.log('✔ Nothing to do');
} else if (!options.yes) {
  console.log('\nNothing was changed. Add --yes to apply these migrations.');
} else {
  if (tables.length > 0) {
    if (destructive && !options['allow-destructive']) {
      fail(
        'Lines marked ! can lose data. Review them, then add --allow-destructive.',
      );
    }
    if (!options['no-backup']) backup();
  }
  const prisma = path.join(
    path.dirname(createRequire(import.meta.url).resolve('prisma/package.json')),
    'build/index.js',
  );
  run(process.execPath, [prisma, 'migrate', 'deploy'], {
    DATABASE_URL: url.href,
  });
  console.log('✔ Migrations applied');
}
