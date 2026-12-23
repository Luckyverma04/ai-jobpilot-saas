import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { assertSafeTarget, getArg, pgSpawnEnv, redactUrl, resolveDatabaseUrl } from './_db-guard.mjs';
import { sanitizePgToolStderr } from './backup-helpers.mjs';

dotenv.config({ path: path.resolve('backend/.env') });

const argv = process.argv.slice(2);
const verifyOnly = argv.includes('--verify-only');
const minBytesRaw = getArg('min-bytes', argv);
const minBytes = minBytesRaw ? Number(minBytesRaw) : 1024;
if (!Number.isFinite(minBytes) || minBytes < 1) {
  console.error('--min-bytes must be a positive integer.');
  process.exit(1);
}

function findLatestDump(dir) {
  if (!existsSync(dir)) return undefined;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.dump'))
    .map((f) => path.join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return files[0];
}

export function verifyDumpFile(dumpPath, minimumBytes = minBytes) {
  const resolved = path.resolve(dumpPath);
  if (!existsSync(resolved)) {
    throw new Error(`Backup file not found: ${resolved}`);
  }
  const bytes = statSync(resolved).size;
  if (bytes < minimumBytes) {
    throw new Error(`Backup file is smaller than minimum size (${bytes} < ${minimumBytes} bytes).`);
  }
  const listRes = spawnSync('pg_restore', ['--list', resolved], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  if (listRes.error) {
    throw new Error(
      `pg_restore failed to start (${listRes.error.message}). Install PostgreSQL client tools.`,
    );
  }
  if ((listRes.status ?? 1) !== 0) {
    throw new Error(`pg_restore --list exited with status ${listRes.status ?? 1}.`);
  }
  const tocLines = String(listRes.stdout || '')
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.startsWith(';'));
  if (tocLines.length === 0) {
    throw new Error('pg_restore --list returned an empty table of contents.');
  }
  return { bytes, entries: tocLines.length };
}

if (verifyOnly) {
  const targetDump = getArg('dump', argv) || findLatestDump(path.resolve('backend/storage/backups'));
  if (!targetDump) {
    console.error('No .dump file found. Pass --dump=<path-to-dump-file> to verify.');
    process.exit(1);
  }
  try {
    const info = verifyDumpFile(targetDump, minBytes);
    console.log(
      `Backup archive verified (${info.bytes} bytes, ${info.entries} TOC entries): ${path.resolve(targetDump)}`,
    );
    process.exit(0);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

const sourceUrl = resolveDatabaseUrl('url', 'url-env', ['DIRECT_URL', 'DATABASE_URL'], argv);
assertSafeTarget('source database URL', sourceUrl, argv);

const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const defaultOut = path.resolve('backend/storage/backups', `jobpilot-${timestamp}.dump`);
const outFile = path.resolve(getArg('out', argv) || defaultOut);
mkdirSync(path.dirname(outFile), { recursive: true });

console.log(`Starting pg_dump from ${redactUrl(sourceUrl)} -> ${outFile}`);
const res = spawnSync(
  'pg_dump',
  ['--format=custom', '--no-owner', '--no-privileges', `--file=${outFile}`],
  // Connection details travel in PG* variables, never in the argument list.
  // stderr is captured and filtered: raw PostgreSQL errors can contain row data, and the
  // Actions logs of this public repository are public. --raw-errors shows it unfiltered locally.
  {
    stdio: ['ignore', 'inherit', 'pipe'],
    env: pgSpawnEnv(sourceUrl),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  },
);
if (res.stderr) {
  const shown = argv.includes('--raw-errors') ? res.stderr : sanitizePgToolStderr(res.stderr);
  if (shown) console.error(shown);
}

if (res.error) {
  console.error(`pg_dump failed to start (${res.error.message}). Install PostgreSQL client tools.`);
  process.exit(1);
}
if ((res.status ?? 1) !== 0) {
  console.error(`pg_dump exited with status ${res.status ?? 1}.`);
  process.exit(res.status ?? 1);
}

try {
  const info = verifyDumpFile(outFile, minBytes);
  console.log(
    `Backup created and verified (${info.bytes} bytes, ${info.entries} TOC entries): ${outFile}`,
  );
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
