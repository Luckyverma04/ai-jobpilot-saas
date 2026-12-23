import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertDistinctTargets,
  assertNoSharedAddress,
  assertSafeTarget,
  assertStandbyTargetAllowed,
  pgEnvFromUrl,
  pgSpawnEnv,
  redactUrl,
} from '../scripts/_db-guard.mjs';
import {
  compareTableCounts,
  createCopyRowCounter,
  findDestructiveSql,
  findPendingMigrations,
  isPrivateBackupRepo,
  normalizeSqlForHazardCheck,
  parseDumpSourceMajor,
  selectReleasesToDelete,
  sanitizePgToolStderr,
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
    expect(migrateYml).toContain('group: production-database');
    expect(migrateYml).toContain('backend/scripts/check-pending-migrations.mjs');
    expect(migrateYml).toContain('prisma migrate deploy');

    expect(backupYml).toContain("cron: '47 20 * * *'");
    expect(backupYml).toContain('group: production-database');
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

describe('Phase 32A hardening: host guards', () => {
  const host = (h: string, db = 'neondb') => `postgresql://u:secret@${h}/${db}`;
  const direct = 'ep-abc.us-east-2.aws.neon.tech';

  it('treats pooler, trailing-dot and uppercase spellings as the same server', () => {
    for (const alias of [
      'ep-abc-pooler.us-east-2.aws.neon.tech',
      `${direct}.`,
      direct.toUpperCase(),
      'EP-ABC-POOLER.us-east-2.aws.neon.tech.',
    ]) {
      expect(() => assertDistinctTargets(host(direct), host(alias, 'other'))).toThrow(
        /equals production\/source host/i,
      );
      expect(() => assertDistinctTargets(host(alias), host(direct, 'other'))).toThrow();
    }
  });

  it('keeps local drills working but refuses the same local database under another loopback name', () => {
    expect(() =>
      assertDistinctTargets(host('127.0.0.1:5432', 'src'), host('localhost:5432', 'dst')),
    ).not.toThrow();
    expect(() => assertDistinctTargets(host('[::1]', 'src'), host('localhost.', 'src'))).toThrow(
      /identical/i,
    );
  });

  it('refuses a host override parameter and never echoes an unparsable URL', () => {
    expect(() => assertDistinctTargets(host(direct), `${host('other.example')}?host=${direct}`)).toThrow(
      /override the host/,
    );
    let thrown: unknown;
    try {
      assertDistinctTargets('postgresql://u:topsecret@bad host/db', host(direct));
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).message).toBe('Invalid database URL.');
    expect(JSON.stringify(thrown, Object.getOwnPropertyNames(thrown))).not.toContain('topsecret');
  });

  it('allows only a non-Neon standby that matches the required host', () => {
    const argv = ['--standby', '--require-target-host=\\.supabase\\.(co|com)$'];
    for (const neon of [direct, `${direct.toUpperCase()}.`, 'ep-x-pooler.eu.aws.neon.tech']) {
      expect(() => assertStandbyTargetAllowed(host(neon), ['--standby'])).toThrow(/Neon/);
    }
    for (const bad of ['db.example.com', 'x.supabase.com.evil.example']) {
      expect(() => assertStandbyTargetAllowed(host(bad), argv)).toThrow(/required standby pattern/);
    }
    expect(() => assertStandbyTargetAllowed(host('db.ref.supabase.co'), argv)).not.toThrow();
    expect(() =>
      assertStandbyTargetAllowed(host('aws-0-ap-south-1.pooler.supabase.com:5432'), argv),
    ).not.toThrow();
    expect(() => assertStandbyTargetAllowed(host('a.supabase.co'), ['--require-target-host'])).toThrow(
      /needs a pattern/,
    );
  });

  it('refuses hosts that resolve to a shared address, tolerates DNS failure, skips loopback', async () => {
    const lookup = async (name: string) =>
      name === 'b.example' ? [{ address: '10.0.0.2' }] : [{ address: '10.0.0.1' }];
    await expect(
      assertNoSharedAddress(host('a.example'), host('10.0.0.1'), { lookup }),
    ).rejects.toThrow(/same network address/);
    await expect(
      assertNoSharedAddress(host('a.example'), host('b.example'), { lookup }),
    ).resolves.toBeUndefined();

    const notices: string[] = [];
    const failing = async () => {
      throw new Error('ENOTFOUND');
    };
    await expect(
      assertNoSharedAddress(host('a.example'), host('b.example'), {
        lookup: failing,
        log: (m: string) => notices.push(m),
      }),
    ).resolves.toBeUndefined();
    expect(notices).toEqual([expect.stringContaining('::notice::')]);
    await expect(
      assertNoSharedAddress(host('localhost'), host('127.0.0.1'), { lookup: failing }),
    ).resolves.toBeUndefined();
  });

  it('runs every restore-verify guard before pg_restore can modify the target', () => {
    const source = readFileSync(
      path.resolve(import.meta.dirname, '..', 'scripts', 'restore-verify.mjs'),
      'utf8',
    );
    const restoreAt = source.indexOf("'--clean'");
    for (const guard of [
      'assertStandbyTargetAllowed(targetUrl',
      'assertDistinctTargets(url',
      'await assertNoSharedAddress(',
      'targetMajor < dumpMajor',
    ]) {
      expect(source.indexOf(guard)).toBeGreaterThan(0);
      expect(source.indexOf(guard)).toBeLessThan(restoreAt);
    }
  });

  it('turns a URL into PG* variables so it stays off the command line', () => {
    const url =
      'postgresql://us%40er:p%40ss%3Aw%2Frd@ep-abc.neon.tech/my%20db?sslmode=require&channel_binding=require';
    expect(pgEnvFromUrl(url)).toEqual({
      PGHOST: 'ep-abc.neon.tech',
      PGPORT: '5432',
      PGUSER: 'us@er',
      PGPASSWORD: 'p@ss:w/rd',
      PGDATABASE: 'my db',
      PGSSLMODE: 'require',
      PGCHANNELBINDING: 'require',
    });
    expect(pgEnvFromUrl('postgresql://u@[::1]:6000/d?options=endpoint%3Dx')).toEqual({
      PGHOST: '::1',
      PGPORT: '6000',
      PGUSER: 'u',
      PGDATABASE: 'd',
      PGOPTIONS: 'endpoint=x',
    });
    expect(() => pgEnvFromUrl('postgresql://u@h/host%3Devil')).toThrow(/database name/);
    const env = pgSpawnEnv('postgresql://u@h/d', { PGHOSTADDR: '1.2.3.4', PGOPTIONS: 'x', PATH: 'p' });
    expect(env).toEqual({ PATH: 'p', PGHOST: 'h', PGPORT: '5432', PGUSER: 'u', PGDATABASE: 'd' });
  });
});

describe('Phase 32A hardening: dump counts, versions and repository privacy', () => {
  const count = (text: string, chunk = 7) => {
    const counter = createCopyRowCounter();
    for (let i = 0; i < text.length; i += chunk) counter.push(text.slice(i, i + chunk));
    return counter.end();
  };

  it('counts COPY data lines, not backslash-dot look-alikes, across chunk boundaries', () => {
    const rows = ['1\ta\\.b', '2\t\\\\.', '3\tline\u2028separator'];
    const text = ['SET x;', 'COPY public."User" (id, name) FROM stdin;', ...rows, '\\.', '', ''].join('\n');
    expect(count(text)).toBe(3);
    expect(count(text, 1)).toBe(3);
    expect(count('COPY public."Job" (id) FROM stdin;\n\\.\n')).toBe(0);
    expect(() => count('SET x;\n')).toThrow(/no complete data block/);
    expect(() => count('COPY public."Job" (id) FROM stdin;\n1\n')).toThrow(/no complete data block/);
  });

  it('reads the source major version from the dump header', () => {
    expect(parseDumpSourceMajor(';     Dumped from database version: 17.2 (Debian)\n')).toBe(17);
    expect(parseDumpSourceMajor(';     Dumped by pg_dump version: 17.2\n')).toBeNull();
  });

  it('accepts only a positively private backup repository', () => {
    expect(isPrivateBackupRepo(200, { private: true })).toBe(true);
    expect(isPrivateBackupRepo(200, { private: false })).toBe(false);
    expect(isPrivateBackupRepo(200, {})).toBe(false);
    expect(isPrivateBackupRepo(404, { private: true })).toBe(false);
    expect(isPrivateBackupRepo(403, null)).toBe(false);
  });
});

describe('Phase 32A hardening: stricter destructive SQL detector', () => {
  it('flags the previously missed statements', () => {
    expect(findDestructiveSql('ALTER TABLE "User" DROP "email";')).toEqual(['DROP COLUMN']);
    expect(findDestructiveSql('ALTER TABLE "User" DROP IF EXISTS email;')).toEqual(['DROP COLUMN']);
    expect(findDestructiveSql('ALTER TABLE "User" ADD "a" TEXT, DROP"b";')).toEqual(['DROP COLUMN']);
    expect(findDestructiveSql('DROP TYPE "Role";')).toEqual(['DROP TYPE']);
    expect(findDestructiveSql('DROP SCHEMA public;')).toEqual(['DROP SCHEMA']);
    expect(findDestructiveSql('DROP DATABASE app;')).toEqual(['DROP DATABASE']);
    expect(findDestructiveSql('delete from "User";')).toEqual(['DELETE FROM']);
    expect(findDestructiveSql('DROP VIEW v CASCADE;')).toEqual(['DROP ... CASCADE']);
    expect(findDestructiveSql('ALTER TABLE "A" DROP CONSTRAINT "c" CASCADE;')).toEqual([
      'DROP ... CASCADE',
    ]);
  });

  it('does not flag routine Prisma statements', () => {
    for (const sql of [
      'ALTER TABLE "A" ADD CONSTRAINT "f" FOREIGN KEY ("u") REFERENCES "U"("id") ON DELETE CASCADE ON UPDATE CASCADE;',
      'ALTER TABLE "A" DROP CONSTRAINT "f";',
      'ALTER TABLE "A" DROP CONSTRAINT "f", ADD CONSTRAINT "f" FOREIGN KEY ("u") REFERENCES "U"("id") ON DELETE CASCADE;',
      'DROP INDEX "A_key";',
      'ALTER TABLE "A" ALTER COLUMN "x" DROP DEFAULT;',
      'ALTER TABLE "A" ALTER COLUMN "x" DROP NOT NULL, ALTER COLUMN "id" DROP IDENTITY;',
    ]) {
      expect(findDestructiveSql(sql), sql).toEqual([]);
    }
  });

  it('treats escape strings and dollar-quoted bodies as opaque without hiding later statements', () => {
    for (const literal of ["E'\\''", "E'a\\\\'", '$$ it\'s -- /* $$', "$fn$ ' $$ $fn$"]) {
      expect(findDestructiveSql(`SELECT ${literal}; DROP TABLE "User";`), literal).toEqual([
        'DROP TABLE',
      ]);
      expect(findDestructiveSql(`SELECT ${literal};`), literal).toEqual([]);
    }
    expect(findDestructiveSql("SELECT E'\\' DROP TABLE x';")).toEqual([]);
  });

  it('flags only the one existing migration that really drops a column', () => {
    const migrations = path.resolve(import.meta.dirname, '..', 'prisma', 'migrations');
    expect(findPendingMigrations(migrations, []).hazards).toEqual([
      { migration: '20261230100000_gmail_sync_progress', rules: ['DROP COLUMN'] },
    ]);
  });
});

describe('Phase 32A hardening: workflows', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const read = (name: string) => readFileSync(path.join(root, '.github/workflows', name), 'utf8');

  it('uploads off-site before the standby refresh and never blocks one on the other', () => {
    const yml = read('backup.yml');
    const order = [
      'name: Dump production database',
      'name: Encrypt dump',
      'name: Upload encrypted release',
      'name: Refresh standby',
      'name: Delete the plain-text dump',
      'name: Send 31D admin alert',
      'name: Delete temporary backup files',
    ].map((step) => yml.indexOf(step));
    expect(order.every((at) => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(yml).toContain("if: ${{ !cancelled() && steps.dump.outcome == 'success' }}");
    expect(yml).toContain('vars.STANDBY_IS_LIVE');
    expect(yml).toContain("--require-target-host='\\.supabase\\.(co|com)$'");
    expect(yml).toContain('if: failure() || cancelled()');
    expect(yml).toContain('Admin alert email was not sent');
  });

  it('protects the migration run', () => {
    const yml = read('migrate.yml');
    expect(yml).toContain('environment: production');
    expect(yml).toContain('ref: main');
    expect(yml).toContain(
      'node guard/backend/scripts/check-pending-migrations.mjs --migrations-dir=backend/prisma/migrations',
    );
    expect(yml.match(/persist-credentials: false/g)).toHaveLength(2);
    expect(read('backup.yml')).toContain('persist-credentials: false');
  });
});

describe('sanitizePgToolStderr (public Actions logs)', () => {
  const raw = [
    'pg_restore: error: could not execute query: ERROR:  duplicate key value violates unique constraint "User_email_key"',
    'DETAIL:  Key (email)=(priya.sharma@example.com) already exists.',
    'CONTEXT:  COPY User, line 3: "3\tpriya.sharma@example.com\t$2b$10$abc"',
    'pg_restore: detail: Key (email)=(priya.sharma@example.com) already exists.',
    "pg_restore: error: could not execute query: ERROR:  invalid input syntax for type uuid: 'secret-value-123'",
    'Command was: COPY public."User" (id, email) FROM stdin;',
    'pg_restore: warning: errors ignored on restore: 2',
  ].join('\n');

  it('keeps the error type but never the row data', () => {
    const out = sanitizePgToolStderr(raw);
    expect(out).toContain('duplicate key value violates unique constraint "User_email_key"');
    expect(out).toContain('errors ignored on restore: 2');
    expect(out).not.toContain('priya.sharma@example.com');
    expect(out).not.toContain('secret-value-123');
    expect(out).not.toContain('$2b$10$abc');
    expect(out).not.toContain('Command was');
    expect(out).toMatch(/hidden to keep data out of public logs/);
  });

  it('caps the number and length of lines', () => {
    const many = Array.from({ length: 50 }, (_, i) => `pg_dump: error: problem ${i} ${'x'.repeat(500)}`).join('\n');
    const out = sanitizePgToolStderr(many, { maxLines: 5, maxLineLength: 80 });
    const lines = out.split('\n');
    expect(lines).toHaveLength(6);
    expect(lines[0].length).toBeLessThanOrEqual(81);
    expect(lines[5]).toContain('45 more line(s)');
  });

  it('returns nothing for empty output', () => {
    expect(sanitizePgToolStderr('')).toBe('');
  });
});
