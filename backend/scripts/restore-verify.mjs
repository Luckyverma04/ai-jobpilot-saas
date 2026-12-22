import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { assertSafeTarget, getArg, redactUrl } from './_db-guard.mjs';

dotenv.config({ path: path.resolve('backend/.env') });
const require = createRequire(import.meta.url);

const argv = process.argv.slice(2);
const dumpFile = getArg('dump', argv);
const targetUrl =
  getArg('target-url', argv) || process.env.RESTORE_VERIFY_DATABASE_URL;

if (!dumpFile || !existsSync(path.resolve(dumpFile))) {
  console.error('Pass --dump=<path-to-custom-dump-file> to verify.');
  process.exit(1);
}

assertSafeTarget('scratch restore database URL', targetUrl, argv);

if (
  (targetUrl === process.env.DATABASE_URL || targetUrl === process.env.DIRECT_URL) &&
  !argv.includes('--i-understand')
) {
  console.error(
    'Refusing to restore over DATABASE_URL or DIRECT_URL. Use a separate scratch DB or pass --i-understand.',
  );
  process.exit(1);
}

console.log(`Restoring ${dumpFile} into scratch database ${redactUrl(targetUrl)}...`);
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

const prisma = new PrismaClient({ datasourceUrl: targetUrl });
try {
  const migrations = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS count FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL
  `;
  const [users, jobs, matches, applications, subscriptions, invoices, providers] =
    await Promise.all([
      prisma.user.count(),
      prisma.job.count(),
      prisma.jobMatch.count(),
      prisma.application.count(),
      prisma.subscription.count(),
      prisma.invoice.count(),
      prisma.aiProviderConfig.count(),
    ]);

  console.log('Restored table counts:', {
    appliedMigrations: migrations[0]?.count ?? 0,
    users,
    jobs,
    matches,
    applications,
    subscriptions,
    invoices,
    providers,
  });
} finally {
  await prisma.$disconnect();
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
  console.error('Schema diff check failed on restored scratch database.');
  process.exit(diff.status ?? 1);
}
console.log('Restore verification completed cleanly (schema diff exit code 0).');
