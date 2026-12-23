import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Replaces SQL comments (-- ... and nested /* ... * /), single-quoted literals ('...'),
 * and double-quoted identifiers ("...") so destructive SQL keyword checks never trigger
 * false positives on comments, data strings, or column names.
 */
export function normalizeSqlForHazardCheck(sql) {
  let out = '';
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Single-line comment
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < n && sql[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }

    // Block comment (supports PostgreSQL nested /* /* */ */ comments)
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      out += ' ';
      continue;
    }

    // Single-quoted string literal ('...' with '' escapes)
    if (ch === "'") {
      i += 1;
      while (i < n) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
        } else if (sql[i] === "'") {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }
      out += "''";
      continue;
    }

    // Double-quoted identifier ("..." with "" escapes)
    if (ch === '"') {
      i += 1;
      while (i < n) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          i += 2;
        } else if (sql[i] === '"') {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }
      out += '"_id_"';
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

export const DESTRUCTIVE_SQL_RULES = [
  { name: 'DROP TABLE', pattern: /\bDROP\s+TABLE\b/i },
  { name: 'DROP COLUMN', pattern: /\bDROP\s+COLUMN\b/i },
  { name: 'RENAME', pattern: /\bRENAME\b/i },
  {
    name: 'ALTER COLUMN ... TYPE',
    pattern: /\bALTER\s+(?:COLUMN\s+)?(?:"_id_"|\w+)\s+(?:SET\s+DATA\s+)?TYPE\b/i,
  },
  { name: 'TRUNCATE', pattern: /\bTRUNCATE\b/i },
];

export function findDestructiveSql(sql) {
  const normalized = normalizeSqlForHazardCheck(sql);
  const matches = [];
  for (const rule of DESTRUCTIVE_SQL_RULES) {
    if (rule.pattern.test(normalized)) {
      matches.push(rule.name);
    }
  }
  return matches;
}

export function findPendingMigrations(migrationsDir, appliedMigrationNames = []) {
  const applied = new Set(appliedMigrationNames);
  const dirs = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d/.test(entry.name))
    .map((entry) => entry.name)
    .sort();

  const pendingNames = dirs.filter((name) => !applied.has(name));
  const hazards = [];

  for (const name of pendingNames) {
    const sqlPath = path.join(migrationsDir, name, 'migration.sql');
    if (!existsSync(sqlPath)) continue;
    const sql = readFileSync(sqlPath, 'utf8');
    const rules = findDestructiveSql(sql);
    if (rules.length > 0) {
      hazards.push({ migration: name, rules });
    }
  }

  return { pendingNames, hazards };
}

function parseBackupTagDate(tagName) {
  const match = /^backup-(\d{4})-(\d{2})-(\d{2})$/.exec(tagName ?? '');
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

function isoWeekKey(utcDate) {
  const d = new Date(
    Date.UTC(utcDate.getUTCFullYear(), utcDate.getUTCMonth(), utcDate.getUTCDate()),
  );
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Selects older backup-* releases to prune while keeping:
 *  - the newest `dailyKeep` daily backup releases (default 14)
 *  - plus 1 release per distinct prior ISO week for `weeklyKeep` weeks (default 8)
 * Releases whose tag does not match `backup-YYYY-MM-DD` are ignored.
 */
export function selectReleasesToDelete(releases, { dailyKeep = 14, weeklyKeep = 8 } = {}) {
  const backupReleases = releases
    .map((release) => {
      const tagDate = parseBackupTagDate(release.tag_name);
      if (!tagDate) return null;
      return { release, tagDate };
    })
    .filter(Boolean)
    .sort((a, b) => {
      const diff = b.tagDate.getTime() - a.tagDate.getTime();
      if (diff !== 0) return diff;
      return String(b.release.created_at ?? '').localeCompare(String(a.release.created_at ?? ''));
    });

  const keepIds = new Set();
  const dailyWeeks = new Set();

  for (let i = 0; i < backupReleases.length && i < dailyKeep; i += 1) {
    keepIds.add(backupReleases[i].release.id);
    dailyWeeks.add(isoWeekKey(backupReleases[i].tagDate));
  }

  const weeklyWeeks = new Set();
  for (let i = dailyKeep; i < backupReleases.length; i += 1) {
    const { release, tagDate } = backupReleases[i];
    const wk = isoWeekKey(tagDate);
    if (dailyWeeks.has(wk) || weeklyWeeks.has(wk)) continue;
    if (weeklyWeeks.size >= weeklyKeep) continue;
    weeklyWeeks.add(wk);
    keepIds.add(release.id);
  }

  const toKeep = backupReleases.filter((item) => keepIds.has(item.release.id)).map((i) => i.release);
  const toDelete = backupReleases
    .filter((item) => !keepIds.has(item.release.id))
    .map((i) => i.release);

  return { toKeep, toDelete };
}

export function compareTableCounts(sourceCounts, targetCounts) {
  const keys = Object.keys(sourceCounts);
  const mismatches = [];
  for (const key of keys) {
    const source = sourceCounts[key];
    const target = targetCounts[key];
    if (source !== target) {
      mismatches.push({ table: key, source, target });
    }
  }
  return { ok: mismatches.length === 0, mismatches };
}
