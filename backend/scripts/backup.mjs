import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { assertSafeTarget, getArg, redactUrl } from './_db-guard.mjs';

dotenv.config({ path: path.resolve('backend/.env') });

const argv = process.argv.slice(2);
const sourceUrl = getArg('url', argv) || process.env.DIRECT_URL || process.env.DATABASE_URL;
assertSafeTarget('source database URL', sourceUrl, argv);

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const defaultOut = path.resolve('backend/storage/backups', `jobpilot-${timestamp}.dump`);
const outFile = path.resolve(getArg('out', argv) || defaultOut);
mkdirSync(path.dirname(outFile), { recursive: true });

console.log(`Starting pg_dump from ${redactUrl(sourceUrl)} -> ${outFile}`);
const res = spawnSync(
  'pg_dump',
  ['--format=custom', '--no-owner', '--no-privileges', `--file=${outFile}`, sourceUrl],
  { stdio: 'inherit' },
);

if (res.error) {
  console.error(`pg_dump failed to start (${res.error.message}). Install PostgreSQL client tools.`);
  process.exit(1);
}
if ((res.status ?? 1) !== 0) {
  console.error(`pg_dump exited with status ${res.status ?? 1}.`);
  process.exit(res.status ?? 1);
}
if (!existsSync(outFile)) {
  console.error('Backup file was not created.');
  process.exit(1);
}

const bytes = statSync(outFile).size;
console.log(`Backup created successfully (${bytes} bytes): ${outFile}`);
