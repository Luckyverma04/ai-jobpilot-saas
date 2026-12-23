import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import {
  assertDistinctTargets,
  assertNoSharedAddress,
  assertSafeTarget,
  assertStandbyTargetAllowed,
  getArg,
  pgSpawnEnv,
  redactUrl,
  resolveDatabaseUrl,
} from './_db-guard.mjs';
import {
  compareTableCounts,
  countRowsInDump,
  parseDumpSourceMajor,
  sanitizePgToolStderr,
} from './backup-helpers.mjs';

dotenv.config({ path: path.resolve('backend/.env') });
const require = createRequire(import.meta.url);

const argv = process.argv.slice(2);
const dumpFile = getArg('dump', argv);
const targetUrl = resolveDatabaseUrl(
  'target-url',
  'target-env',
  ['RESTORE_VERIFY_DATABASE_URL'],
  argv,
);
const sourceUrl = resolveDatabaseUrl('source-url', 'source-env', [], argv);
const skipSchemaDiff = argv.includes('--skip-schema-diff');
const standby = argv.includes('--standby');

if (!dumpFile || !existsSync(path.resolve(dumpFile))) {
  console.error('Pass --dump=<path-to-custom-dump-file> to verify.');
  process.exit(1);
}

assertSafeTarget('target restore database URL', targetUrl, argv);

// Every guard below runs before pg_restore touches the target.
if (standby || argv.some((a) => a.startsWith('--require-target-host'))) {
  assertStandbyTargetAllowed(targetUrl, argv);
}
const protectedUrls = [sourceUrl, process.env.DATABASE_URL, process.env.DIRECT_URL].filter(Boolean);
for (const url of protectedUrls) {
  assertDistinctTargets(url, targetUrl);
}
for (const url of protectedUrls) {
  await assertNoSharedAddress(url, targetUrl);
}

const targetEnv = pgSpawnEnv(targetUrl);
if (!targetEnv.PGDATABASE) {
  console.error('The target database URL must include a database name.');
  process.exit(1);
}

if (standby) {
  const list = spawnSync('pg_restore', ['--list', path.resolve(dumpFile)], { encoding: 'utf8' });
  const dumpMajor = parseDumpSourceMajor(list.stdout);
  const versionPrisma = new PrismaClient({ datasourceUrl: targetUrl });
  let targetMajor;
  try {
    const rows = await versionPrisma.$queryRaw`SELECT current_setting('server_version') AS version`;
    targetMajor = Number.parseInt(String(rows?.[0]?.version ?? ''), 10);
  } finally {
    await versionPrisma.$disconnect();
  }
  if (!dumpMajor || !targetMajor) {
    console.error('Could not read the PostgreSQL versions of the dump and the standby; not restoring.');
    process.exit(1);
  }
  if (targetMajor < dumpMajor) {
    console.error(
      `The standby runs PostgreSQL ${targetMajor} but production runs ${dumpMajor}. Upgrade the Supabase project (Project Settings -> Infrastructure -> Upgrade), then run the backup again.`,
    );
    process.exit(1);
  }
}

// The standby is compared with what is INSIDE the dump; production keeps changing meanwhile.
const dumpCounts = {};
for (const table of ['User', 'Job', 'Application', 'ResumeVersion']) {
  dumpCounts[table] = await countRowsInDump(path.resolve(dumpFile), table);
}

console.log(`Restoring ${dumpFile} into target database ${redactUrl(targetUrl)}...`);
const restoreRes = spawnSync(
  'pg_restore',
  [
    '--clean',
    '--if-exists',
    '--no-owner',
    '--no-privileges',
    `--dbname=${targetEnv.PGDATABASE}`,
    dumpFile,
  ],
  // stderr is captured and filtered: raw PostgreSQL errors can contain row data, and the
  // Actions logs of this public repository are public. --raw-errors shows it unfiltered locally.
  {
    stdio: ['ignore', 'inherit', 'pipe'],
    env: targetEnv,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  },
);
if (restoreRes.stderr) {
  const shown = argv.includes('--raw-errors')
    ? restoreRes.stderr
    : sanitizePgToolStderr(restoreRes.stderr);
  if (shown) console.error(shown);
}
if (restoreRes.error) {
  console.error(`pg_restore failed to start (${restoreRes.error.message}).`);
  process.exit(1);
}
if ((restoreRes.status ?? 1) !== 0) {
  console.error(`pg_restore exited with status ${restoreRes.status ?? 1}.`);
  process.exit(restoreRes.status ?? 1);
}

async function readCoreCounts(prisma) {
  const [users, jobs, applications, resumeVersions, migrations, matches, subscriptions, invoices, providers] =
    await Promise.all([
      prisma.user.count(),
      prisma.job.count(),
      prisma.application.count(),
      prisma.resumeVersion.count(),
      prisma.$queryRaw`
        SELECT COUNT(*)::int AS count FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL
      `,
      prisma.jobMatch.count(),
      prisma.subscription.count(),
      prisma.invoice.count(),
      prisma.aiProviderConfig.count(),
    ]);

  return {
    critical: {
      User: users,
      Job: jobs,
      Application: applications,
      ResumeVersion: resumeVersions,
    },
    extra: {
      appliedMigrations: migrations[0]?.count ?? 0,
      matches,
      subscriptions,
      invoices,
      providers,
    },
  };
}

const targetPrisma = new PrismaClient({ datasourceUrl: targetUrl });
let targetCounts;
try {
  targetCounts = await readCoreCounts(targetPrisma);
  console.log('Restored table counts:', {
    ...targetCounts.critical,
    ...targetCounts.extra,
  });
} finally {
  await targetPrisma.$disconnect();
}

const comparison = compareTableCounts(dumpCounts, targetCounts.critical);
if (!comparison.ok) {
  console.error(
    'Row count mismatch between the dump (source) and the restored database (target):',
    comparison.mismatches,
  );
  process.exit(1);
}
console.log('Verified row count parity with the dump:', dumpCounts);

if (sourceUrl) {
  // Information only: rows written after the dump are expected and are not a failure.
  const sourcePrisma = new PrismaClient({ datasourceUrl: sourceUrl });
  try {
    const sourceCounts = await readCoreCounts(sourcePrisma);
    console.log('For information, live production now has these row counts:', sourceCounts.critical);
  } catch {
    console.log('For information: live production row counts could not be read.');
  } finally {
    await sourcePrisma.$disconnect();
  }
}

if (skipSchemaDiff) {
  console.log('Restore verification completed cleanly (--skip-schema-diff enabled).');
  process.exit(0);
}

const prismaCli = require
  .resolve('prisma/package.json')
  .replace(/package\.json$/, 'build/index.js');
const diff = spawnSync(
  process.execPath,
  [
    prismaCli,
    'migrate',
    'diff',
    '--from-schema-datasource',
    path.resolve('backend/prisma/schema.prisma'),
    '--to-schema-datamodel',
    path.resolve('backend/prisma/schema.prisma'),
    '--exit-code',
  ],
  {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: targetUrl, DIRECT_URL: targetUrl },
  },
);
if ((diff.status ?? 1) !== 0) {
  console.error('Schema diff check failed on restored target database.');
  process.exit(diff.status ?? 1);
}
console.log('Restore verification completed cleanly (schema diff exit code 0).');
