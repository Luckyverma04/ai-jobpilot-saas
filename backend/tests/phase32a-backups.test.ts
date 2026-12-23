import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertDistinctTargets,
  assertSafeTarget,
  redactUrl,
} from '../scripts/_db-guard.mjs';
import {
  compareTableCounts,
  findDestructiveSql,
  findPendingMigrations,
  normalizeSqlForHazardCheck,
  selectReleasesToDelete,
} from '../scripts/backup-helpers.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Phase 32A destructive SQL guard', () => {
  it('blocks every forbidden destructive pattern', () => {
    expect(findDestructiveSql('DROP TABLE "User";')).toContain('DROP TABLE');
    expect(findDestructiveSql('drop table if exists legacy_logs;')).toContain('DROP TABLE');
    expect(findDestructiveSql('ALTER TABLE "Job" DROP COLUMN "rawPayload";')).toContain(
      'DROP COLUMN',
    );
    expect(findDestructiveSql('ALTER TABLE "User" RENAME COLUMN "fullName" TO "name";')).toContain(
      'RENAME',
    );
    expect(findDestructiveSql('ALTER TABLE "User" RENAME TO "Users";')).toContain('RENAME');
    expect(findDestructiveSql('ALTER TYPE "Role" RENAME VALUE \'A\' TO \'B\';')).toContain(
      'RENAME',
    );
    expect(findDestructiveSql('ALTER TABLE "Job" ALTER COLUMN "salaryMin" TYPE BIGINT;')).toContain(
      'ALTER COLUMN ... TYPE',
    );
    expect(
      findDestructiveSql('ALTER TABLE "Job" ALTER "salaryMin" SET DATA TYPE TEXT;'),
    ).toContain('ALTER COLUMN ... TYPE');
    expect(findDestructiveSql('TRUNCATE TABLE "Notification";')).toContain('TRUNCATE');
    expect(findDestructiveSql('truncate "AuditLog";')).toContain('TRUNCATE');
  });

  it('ignores SQL comments (including nested block comments), string literals, and quoted column names', () => {
    const safeSql = `
      -- DROP TABLE "User";
      /*
        ALTER TABLE "Job" DROP COLUMN "title";
        /* TRUNCATE TABLE "Application"; */
        ALTER TABLE "User" RENAME TO "Users";
      */
      CREATE TABLE "InterviewTip" (
        "id" TEXT PRIMARY KEY,
        "type" TEXT NOT NULL DEFAULT 'DROP TABLE is text here',
        "rename" BOOLEAN NOT NULL DEFAULT false
      );
      ALTER TABLE "User" ADD COLUMN "preferredTimeZone" TEXT;
      CREATE INDEX "InterviewTip_type_idx" ON "InterviewTip"("type");
    `;
    expect(normalizeSqlForHazardCheck('-- DROP TABLE\nSELECT 1;')).not.toContain('DROP TABLE');
    expect(findDestructiveSql(safeSql)).toEqual([]);
  });

  it('checks only pending migrations and skips already applied historical ones', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'jobpilot-mig-'));
    tempDirs.push(dir);

    mkdirSync(path.join(dir, '20260101000000_old_drop'));
    writeFileSync(
      path.join(dir, '20260101000000_old_drop', 'migration.sql'),
      'DROP TABLE "OldLegacyTable";',
    );
    mkdirSync(path.join(dir, '20261231000000_new_additive'));
    writeFileSync(
      path.join(dir, '20261231000000_new_additive', 'migration.sql'),
      'ALTER TABLE "User" ADD COLUMN "note" TEXT;',
    );

    const safeResult = findPendingMigrations(dir, ['20260101000000_old_drop']);
    expect(safeResult.pendingNames).toEqual(['20261231000000_new_additive']);
    expect(safeResult.hazards).toEqual([]);

    mkdirSync(path.join(dir, '20270105000000_bad_drop'));
    writeFileSync(
      path.join(dir, '20270105000000_bad_drop', 'migration.sql'),
      'ALTER TABLE "User" DROP COLUMN "note";',
    );

    const blockedResult = findPendingMigrations(dir, [
      '20260101000000_old_drop',
      '20261231000000_new_additive',
    ]);
    expect(blockedResult.pendingNames).toEqual(['20270105000000_bad_drop']);
    expect(blockedResult.hazards).toEqual([
      { migration: '20270105000000_bad_drop', rules: ['DROP COLUMN'] },
    ]);
  });
});

describe('Phase 32A backup retention selection', () => {
  it('keeps 14 daily backups plus 1 backup per week for 8 prior weeks and deletes older ones', () => {
    const start = new Date(Date.UTC(2026, 11, 23)); // 2026-12-23
    const releases = [];
    for (let i = 0; i < 90; i += 1) {
      const d = new Date(start.getTime() - i * 86400000);
      const iso = d.toISOString().slice(0, 10);
      releases.push({
        id: 1000 + i,
        tag_name: `backup-${iso}`,
        created_at: `${iso}T20:47:00Z`,
      });
    }
    // Non-backup release must be completely untouched by retention selection
    releases.push({
      id: 9999,
      tag_name: 'v1.0.0',
      created_at: '2025-01-01T00:00:00Z',
    });

    const { toKeep, toDelete } = selectReleasesToDelete(releases, {
      dailyKeep: 14,
      weeklyKeep: 8,
    });

    expect(toKeep).toHaveLength(22);
    expect(toDelete).toHaveLength(68);
    expect(toKeep.slice(0, 14).map((r) => r.tag_name)).toEqual(
      releases.slice(0, 14).map((r) => r.tag_name),
    );
    expect(toKeep.some((r) => r.tag_name === 'v1.0.0')).toBe(false);
    expect(toDelete.some((r) => r.tag_name === 'v1.0.0')).toBe(false);
  });

  it('keeps everything when fewer than 14 daily backups exist', () => {
    const releases = [
      { id: 1, tag_name: 'backup-2026-12-23', created_at: '2026-12-23T20:47:00Z' },
      { id: 2, tag_name: 'backup-2026-12-22', created_at: '2026-12-22T20:47:00Z' },
    ];
    const { toKeep, toDelete } = selectReleasesToDelete(releases);
    expect(toKeep).toHaveLength(2);
    expect(toDelete).toHaveLength(0);
  });
});

describe('Phase 32A database host and parity guards', () => {
  it('unconditionally refuses when standby host matches production host even with --i-understand', () => {
    const neonProd = 'postgresql://neondb_owner:secret@ep-orange-hall-123.us-east-2.aws.neon.tech/neondb';
    const neonSameHostOtherDb =
      'postgresql://neondb_owner:secret@ep-orange-hall-123.us-east-2.aws.neon.tech/standby_db';

    expect(() => assertDistinctTargets(neonProd, neonSameHostOtherDb)).toThrow(
      /equals production\/source host/i,
    );
    // Even if assertSafeTarget allows remote with --i-understand, distinct-target guard still throws
    expect(() => assertSafeTarget('standby', neonSameHostOtherDb, ['--i-understand'])).not.toThrow();
    expect(() => assertDistinctTargets(neonProd, neonSameHostOtherDb)).toThrow();
  });

  it('refuses identical local databases while allowing distinct local databases or distinct cloud hosts', () => {
    expect(() =>
      assertDistinctTargets(
        'postgresql://postgres:postgres@127.0.0.1:5432/jobpilot',
        'postgresql://postgres:postgres@localhost:5432/jobpilot',
      ),
    ).toThrow(/identical to source database/i);

    expect(() =>
      assertDistinctTargets(
        'postgresql://postgres:postgres@127.0.0.1:5432/jobpilot',
        'postgresql://postgres:postgres@127.0.0.1:5432/jobpilot_scratch',
      ),
    ).not.toThrow();

    expect(() =>
      assertDistinctTargets(
        'postgresql://neondb_owner:secret@ep-orange-hall-123.us-east-2.aws.neon.tech/neondb',
        'postgresql://postgres.ref:secret@aws-0-ap-south-1.pooler.supabase.com:5432/postgres',
      ),
    ).not.toThrow();

    const redacted = redactUrl(
      'postgresql://myuser:supersecret@ep-orange.neon.tech/neondb?sslmode=require',
    );
    expect(redacted).not.toContain('myuser');
    expect(redacted).not.toContain('supersecret');
    expect(redacted).toContain('ep-orange.neon.tech');
  });

  it('compares critical table row counts strictly', () => {
    expect(
      compareTableCounts(
        { User: 12, Job: 340, Application: 19, ResumeVersion: 14 },
        { User: 12, Job: 340, Application: 19, ResumeVersion: 14 },
      ),
    ).toEqual({ ok: true, mismatches: [] });

    expect(
      compareTableCounts(
        { User: 12, Job: 340, Application: 19, ResumeVersion: 14 },
        { User: 12, Job: 339, Application: 19, ResumeVersion: 14 },
      ),
    ).toEqual({
      ok: false,
      mismatches: [{ table: 'Job', source: 340, target: 339 }],
    });
  });

  it('ships valid GitHub workflow files referencing real helper scripts', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..');
    const migrateYml = readFileSync(path.join(repoRoot, '.github/workflows/migrate.yml'), 'utf8');
    const backupYml = readFileSync(path.join(repoRoot, '.github/workflows/backup.yml'), 'utf8');

    expect(migrateYml).toContain('workflow_dispatch:');
    expect(migrateYml).toContain('group: production-migrate');
    expect(migrateYml).toContain('backend/scripts/check-pending-migrations.mjs');
    expect(migrateYml).toContain('prisma migrate deploy');

    expect(backupYml).toContain("cron: '47 20 * * *'");
    expect(backupYml).toContain('group: nightly-backup');
    expect(backupYml).toContain('backend/scripts/pg-version.mjs');
    expect(backupYml).toContain('backend/scripts/backup.mjs');
    expect(backupYml).toContain('backend/scripts/restore-verify.mjs');
    expect(backupYml).toContain('backend/scripts/backup-release.mjs');
    expect(backupYml).toContain('/alert');

    for (const rel of [
      'backend/scripts/_db-guard.mjs',
      'backend/scripts/backup-helpers.mjs',
      'backend/scripts/pg-version.mjs',
      'backend/scripts/check-pending-migrations.mjs',
      'backend/scripts/backup.mjs',
      'backend/scripts/restore-verify.mjs',
      'backend/scripts/backup-release.mjs',
    ]) {
      expect(existsSync(path.join(repoRoot, rel))).toBe(true);
    }
  });
});
