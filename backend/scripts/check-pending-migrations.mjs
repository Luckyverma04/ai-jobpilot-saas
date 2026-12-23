import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { getArg } from './_db-guard.mjs';
import { findPendingMigrations } from './backup-helpers.mjs';

const url = process.env.DIRECT_URL || process.env.PROD_DIRECT_URL || process.env.DATABASE_URL;
if (!url) {
  console.error('Database URL is required (DIRECT_URL or PROD_DIRECT_URL).');
  process.exit(1);
}

// --migrations-dir lets the workflow run main's copy of this guard against another ref's files.
const migrationsDir = path.resolve(
  getArg('migrations-dir') || process.env.MIGRATIONS_DIR || 'backend/prisma/migrations',
);
const allowDestructive = process.env.ALLOW_DESTRUCTIVE === 'yes';

const prisma = new PrismaClient({ datasourceUrl: url });
let appliedNames = [];
try {
  const rows = await prisma.$queryRaw`
    SELECT migration_name
    FROM "_prisma_migrations"
    WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
  `;
  appliedNames = rows.map((row) => String(row.migration_name));
} catch (err) {
  const code = err && typeof err === 'object' ? err.code : undefined;
  const metaCode = err && typeof err === 'object' && err.meta ? err.meta.code : undefined;
  const msg = err instanceof Error ? err.message : String(err);
  // Pre-init database has no _prisma_migrations table yet, so all migrations are pending.
  if (code === 'P2010' && metaCode === '42P01') {
    appliedNames = [];
  } else if (/does not exist/i.test(msg) && /_prisma_migrations/i.test(msg)) {
    appliedNames = [];
  } else {
    console.error('Failed to read _prisma_migrations table:', msg.split('\n')[0]);
    process.exit(1);
  }
} finally {
  await prisma.$disconnect();
}

const { pendingNames, hazards } = findPendingMigrations(migrationsDir, appliedNames);
console.log(`Pending migrations (${pendingNames.length}): ${pendingNames.join(', ') || 'none'}`);

if (hazards.length === 0) {
  console.log('Destructive SQL check passed: all pending migrations are additive.');
  process.exit(0);
}

const summary = hazards.map((h) => `${h.migration} [${h.rules.join(', ')}]`).join('; ');
if (allowDestructive) {
  console.log(`::warning::ALLOW_DESTRUCTIVE=yes supplied; permitting destructive pending migrations: ${summary}`);
  process.exit(0);
}

console.error(
  `Blocked destructive SQL in pending migrations (${summary}). Additive migrations only unless allow_destructive=yes.`,
);
process.exit(1);
