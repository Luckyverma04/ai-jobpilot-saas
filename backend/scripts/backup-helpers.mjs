import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Replaces SQL comments (-- ... and nested /* ... * /), string literals ('...' and E'...'),
 * dollar-quoted bodies ($$...$$ and $tag$...$tag$) and double-quoted identifiers ("...") so destructive SQL keyword checks never trigger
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

    // Escape string literal E'...' (backslash escapes as well as '')
    if ((ch === 'E' || ch === 'e') && next === "'" && !/[\w$]/.test(sql[i - 1] ?? '')) {
      i += 2;
      while (i < n) {
        if (sql[i] === '\\') {
          i += 2;
        } else if (sql[i] === "'" && sql[i + 1] === "'") {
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

    // Dollar-quoted body ($$...$$ or $tag$...$tag$)
    if (ch === '$' && !/[\w$]/.test(sql[i - 1] ?? '')) {
      const tag = /^\$(?:[A-Za-z_]\w*)?\$/.exec(sql.slice(i))?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        i = end === -1 ? n : end + tag.length;
        out += "''";
        continue;
      }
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
  {
    // PostgreSQL lets the COLUMN keyword be left out: ALTER TABLE "User" DROP "email".
    name: 'DROP COLUMN',
    pattern:
      /\bALTER\s+TABLE\b[^;]*?\bDROP\b(?!\s*(?:COLUMN|CONSTRAINT|INDEX|DEFAULT|NOT|IDENTITY)\b)\s*["\w]/i,
  },
  { name: 'DROP TYPE', pattern: /\bDROP\s+TYPE\b/i },
  { name: 'DROP SCHEMA', pattern: /\bDROP\s+SCHEMA\b/i },
  { name: 'DROP DATABASE', pattern: /\bDROP\s+DATABASE\b/i },
  { name: 'DELETE FROM', pattern: /\bDELETE\s+FROM\b/i },
  {
    // "ON DELETE CASCADE" on a foreign key is normal; only a cascading DROP is destructive.
    name: 'DROP ... CASCADE',
    pattern: /\bDROP\b(?:(?!\bON\s+(?:DELETE|UPDATE)\b)[^;])*?\bCASCADE\b/i,
  },
  { name: 'RENAME', pattern: /\bRENAME\b/i },
  {
    name: 'ALTER COLUMN ... TYPE',
    pattern: /\bALTER\s+(?:COLUMN\s+)?(?:"_id_"|\w+)\s+(?:SET\s+DATA\s+)?TYPE\b/i,
  },
  { name: 'TRUNCATE', pattern: /\bTRUNCATE\b/i },
];

export function findDestructiveSql(sql) {
  const normalized = normalizeSqlForHazardCheck(sql);
  const matches = DESTRUCTIVE_SQL_RULES.filter((rule) => rule.pattern.test(normalized)).map(
    (rule) => rule.name,
  );
  return [...new Set(matches)];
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

/**
 * Counts data rows between "COPY ... FROM stdin;" and "\\." in pg_restore's SQL output.
 * Splits on "\n" only: COPY escapes newlines, but other Unicode line separators are data.
 */
export function createCopyRowCounter() {
  let rest = '';
  let inBlock = false;
  let blocks = 0;
  let rows = 0;
  const line = (value) => {
    const text = value.endsWith('\r') ? value.slice(0, -1) : value;
    if (inBlock) {
      if (text === '\\.') inBlock = false;
      else rows += 1;
    } else if (/^COPY .* FROM stdin;$/.test(text)) {
      inBlock = true;
      blocks += 1;
    }
  };
  return {
    push(chunk) {
      const parts = (rest + chunk).split('\n');
      rest = parts.pop();
      parts.forEach(line);
    },
    end() {
      if (rest) line(rest);
      rest = '';
      if (blocks === 0 || inBlock) throw new Error('Dump has no complete data block for this table.');
      return rows;
    },
  };
}

/** Row count of one table as stored inside a custom-format dump (streamed, not loaded at once). */
export function countRowsInDump(dumpPath, tableName) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'pg_restore',
      ['--data-only', `--table=${tableName}`, '--file=-', dumpPath],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    const counter = createCopyRowCounter();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => counter.push(chunk));
    child.on('error', (err) => reject(new Error(`pg_restore failed to start (${err.message}).`)));
    child.on('close', (status) => {
      if (status !== 0) {
        reject(new Error(`pg_restore exited with status ${status} while counting "${tableName}".`));
        return;
      }
      try {
        resolve(counter.end());
      } catch (err) {
        reject(new Error(`${tableName}: ${err.message}`));
      }
    });
  });
}

/** Major version of the database a dump was taken from (header of `pg_restore --list`). */
export function parseDumpSourceMajor(listOutput) {
  const match = /Dumped from database version:?\s+(\d+)/.exec(String(listOutput));
  return match ? Number(match[1]) : null;
}

/** Backups may only be uploaded to a repository GitHub positively reports as private. */
export function isPrivateBackupRepo(status, body) {
  return status === 200 && body?.private === true;
}

/**
 * Reduces pg_dump / pg_restore stderr to lines that are safe for a PUBLIC GitHub Actions log.
 * PostgreSQL error output can carry row data (e.g. `detail: Key (email)=(someone@x.com) already
 * exists`, `CONTEXT: COPY "User", line 3: "..."`, or a quoted value inside the error itself).
 * Kept: the tool's own `error:` / `warning:` lines (and the summary such as
 * "errors ignored on restore: 2"), with quoted literals and `(...)=(...)` key values redacted
 * and each line capped. Dropped: detail / hint / context / "Command was:" lines and anything
 * else. At most `maxLines` lines are returned, plus a count of what was hidden.
 */
export function sanitizePgToolStderr(text, { maxLines = 30, maxLineLength = 300 } = {}) {
  const kept = [];
  let hidden = 0;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const toolLine = /^(pg_dump|pg_restore|pg_dumpall):\s+(error|warning|fatal):/i.test(line);
    const summaryLine = /^(pg_dump|pg_restore):\s+.*errors? ignored on restore:\s*\d+/i.test(line);
    if (!toolLine && !summaryLine) {
      hidden += 1;
      continue;
    }
    let safe = line
      .replace(/\b(DETAIL|CONTEXT|HINT|LINE \d+):.*$/i, '$1: [hidden]')
      .replace(/\(([^()]*)\)=\(([^()]*)\)/g, '($1)=([hidden])')
      .replace(/'(?:[^']|'')*'/g, "'[hidden]'")
      .replace(/"(?:[^"]|"")*"/g, (m) => (m.length <= 66 ? m : '"[hidden]"'));
    if (safe.length > maxLineLength) safe = `${safe.slice(0, maxLineLength)}…`;
    if (kept.length < maxLines) kept.push(safe);
    else hidden += 1;
  }
  if (hidden > 0) kept.push(`(${hidden} more line(s) of database output hidden to keep data out of public logs)`);
  return kept.join('\n');
}
