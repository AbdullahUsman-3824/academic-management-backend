// Usage: pnpm db:backup [output file]
// Reads the database and writes one compressed dump. Changes nothing.
import { chmodSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, fail, pgTool, sourceUrl } from './db-lib.mjs';

export function backup(file) {
  const url = sourceUrl();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.resolve(file ?? `backups/academics-${stamp}.dump`);
  if (existsSync(target)) fail(`${target} already exists`);
  mkdirSync(path.dirname(target), { recursive: true });

  console.log(`Backing up ${describe(url)}`);
  pgTool('pg_dump', url, [
    '--format=custom',
    '--no-owner',
    '--no-privileges',
    `--file=${target}`,
  ]);
  chmodSync(target, 0o600);

  const list = spawnSync('pg_restore', ['--list', target], {
    encoding: 'utf8',
  });
  const tables = (list.stdout ?? '').match(/ TABLE DATA /g)?.length ?? 0;
  if (list.status !== 0 || tables === 0) fail('The dump holds no tables');
  const megabytes = (statSync(target).size / 1024 / 1024).toFixed(2);
  console.log(`✔ ${target} (${tables} tables, ${megabytes} MB)`);
  return target;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  backup(process.argv[2]);
}
