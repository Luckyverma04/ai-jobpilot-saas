import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import {
  assertDistinctTargets,
  assertSafeTarget,
  getArg,
  redactUrl,
  resolveDatabaseUrl,
} from './_db-guard.mjs';
import { compareTableCounts } from './backup-helpers.mjs';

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

if (!dumpFile || !existsSync(path.resolve(dumpFile))) {
  console.error('Pass --dump=<path-to-custom-dump-file> to verify.');
  process.exit(1);
}

assertSafeTarget('target restore database URL', targetUrl, argv);

if (sourceUrl) {
  assertDistinctTargets(sourceUrl, targetUrl);
}
if (process.env.DATABASE_URL) {
  assertDistinctTargets(process.env.DATABASE_URL, targetUrl);
}
if (process.env.DIRECT_URL) {
  assertDistinctTargets(process.env.DIRECT_URL, targetUrl);
}

console.log(`Restoring ${dumpFile} into target database ${redactUrl(targetUrl)}...`);
const restoreRes = spawnSync(
  'pg_restore',
  ['--clean', '--if-exists', '--no-owner', '--no-privileges', `--dbname=${targetUrl}`, dumpFile],
  { stdio: 'inherit' },
);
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

if (sourceUrl) {
  const sourcePrisma = new PrismaClient({ datasourceUrl: sourceUrl });
  try {
    const sourceCounts = await readCoreCounts(sourcePrisma);
    const comparison = compareTableCounts(sourceCounts.critical, targetCounts.critical);
    if (!comparison.ok) {
      console.error('Row count mismatch between source and standby databases:', comparison.mismatches);
      process.exit(1);
    }
    console.log('Verified row count parity with source database:', sourceCounts.critical);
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
    '--from-url',
    targetUrl,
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
