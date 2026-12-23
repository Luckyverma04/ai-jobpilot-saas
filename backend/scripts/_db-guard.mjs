import { lookup as dnsLookup } from 'node:dns/promises';

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', 'postgres', 'jobpilot-postgres']);

const PROD_HOST_PATTERNS = [
  /\.neon\.tech$/i,
  /\.supabase\./i,
  /\.amazonaws\.com$/i,
  /\.render\.com$/i,
  /\.railway\.app$/i,
  /\.ondigitalocean\.com$/i,
  /\.elephantsql\.com$/i,
];

export function redactUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) parsed.password = '[REDACTED]';
    if (parsed.username) parsed.username = '[REDACTED]';
    return parsed.toString();
  } catch {
    return '[INVALID_URL]';
  }
}

export function looksLikeProductionHost(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (LOCAL_HOSTS.has(host)) return false;
    if (PROD_HOST_PATTERNS.some((rx) => rx.test(host))) return true;
    // Non-loopback external hosts are treated as unsafe without --i-understand.
    return true;
  } catch {
    return true;
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Canonical form of a database host, so two spellings of one server compare equal:
 * lowercase, no trailing dot, Neon's "-pooler" alias removed, loopback names merged.
 */
export function normalizeHost(host) {
  let value = safeDecode(String(host || '')).toLowerCase().replace(/\.+$/, '');
  if (LOOPBACK_HOSTS.has(value)) return '__loopback__';
  if (value.endsWith('.neon.tech')) {
    const [first, ...rest] = value.split('.');
    value = [first.replace(/-pooler$/, ''), ...rest].join('.');
  }
  return value;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// Node's own "Invalid URL" error echoes the input (password included), so replace it.
function parseUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid database URL.');
  }
  if (parsed.searchParams.has('host') || parsed.searchParams.has('hostaddr')) {
    throw new Error('Database URL must not override the host with a "host" or "hostaddr" parameter.');
  }
  return parsed;
}

export function parseDatabaseIdentity(rawUrl) {
  const parsed = parseUrl(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const normalizedHost = normalizeHost(host);
  const port = parsed.port || '5432';
  const dbName = safeDecode(parsed.pathname.replace(/^\/+/, ''));
  const isLocal = normalizedHost === '__loopback__' || LOCAL_HOSTS.has(normalizedHost);
  return { host, normalizedHost, port, dbName, isLocal };
}

/**
 * Unconditionally refuses when two URLs point to the same remote database host
 * (or the same local host/port/database). Cannot be bypassed by --i-understand.
 */
export function assertDistinctTargets(sourceUrl, targetUrl) {
  if (!sourceUrl || !targetUrl) {
    throw new Error('Both source and target database URLs are required to verify distinct hosts.');
  }
  const src = parseDatabaseIdentity(sourceUrl);
  const dst = parseDatabaseIdentity(targetUrl);
  if (!src.isLocal && !dst.isLocal && src.normalizedHost === dst.normalizedHost) {
    throw new Error(
      `Refusing restore: standby/target host (${dst.host}) equals production/source host (${src.host}). This guard cannot be bypassed.`,
    );
  }
  if (
    src.normalizedHost === dst.normalizedHost &&
    src.port === dst.port &&
    src.dbName === dst.dbName
  ) {
    throw new Error(
      `Refusing restore: target database (${redactUrl(targetUrl)}) is identical to source database (${redactUrl(sourceUrl)}). This guard cannot be bypassed.`,
    );
  }
}

/**
 * Extra rules for the nightly standby: it must live with a different provider than
 * production (never Neon), and match --require-target-host=<regex> when given.
 */
export function assertStandbyTargetAllowed(targetUrl, argv = process.argv.slice(2)) {
  const { normalizedHost } = parseDatabaseIdentity(targetUrl);
  if (normalizedHost.endsWith('.neon.tech')) {
    throw new Error(
      'Refusing restore: the standby target is a Neon host. The standby must be a different provider. This guard cannot be bypassed.',
    );
  }
  const required = argv.some((a) => a === '--require-target-host' || a.startsWith('--require-target-host='));
  if (!required) return;
  const pattern = getArg('require-target-host', argv);
  if (!pattern) {
    throw new Error('Refusing restore: --require-target-host needs a pattern.');
  }
  if (!new RegExp(pattern, 'i').test(normalizedHost)) {
    throw new Error(
      `Refusing restore: the target host does not match the required standby pattern ${pattern}.`,
    );
  }
}

/** Refuses two remote hosts that resolve to a shared IP address (aliases, IP-vs-name). */
export async function assertNoSharedAddress(sourceUrl, targetUrl, { lookup = dnsLookup, log = console.log } = {}) {
  const src = parseDatabaseIdentity(sourceUrl);
  const dst = parseDatabaseIdentity(targetUrl);
  if (src.isLocal || dst.isLocal) return;
  const resolve = async (host) =>
    (await lookup(host.replace(/^\[|\]$/g, ''), { all: true })).map((entry) => entry.address);
  let addresses;
  try {
    addresses = await Promise.all([resolve(src.normalizedHost), resolve(dst.normalizedHost)]);
  } catch {
    log('::notice::DNS lookup failed for a database host; relying on the hostname guards only.');
    return;
  }
  const source = new Set(addresses[0]);
  if (addresses[1].some((address) => source.has(address))) {
    throw new Error(
      'Refusing restore: source and target hosts resolve to the same network address. This guard cannot be bypassed.',
    );
  }
}

/** libpq connection settings from a URL, so the URL never appears on a command line. */
export function pgEnvFromUrl(rawUrl) {
  const parsed = parseUrl(rawUrl);
  const database = safeDecode(parsed.pathname.replace(/^\/+/, ''));
  // libpq treats a dbname containing "=" or "://" as a whole new connection string.
  if (database.includes('=') || database.includes('://')) {
    throw new Error('Invalid database name in database URL.');
  }
  const env = {
    PGHOST: safeDecode(parsed.hostname).replace(/^\[|\]$/g, ''),
    PGPORT: parsed.port || '5432',
    PGUSER: safeDecode(parsed.username),
    PGPASSWORD: safeDecode(parsed.password),
    PGDATABASE: database,
    PGSSLMODE: parsed.searchParams.get('sslmode'),
    PGCHANNELBINDING: parsed.searchParams.get('channel_binding'),
    PGOPTIONS: parsed.searchParams.get('options'),
  };
  return Object.fromEntries(Object.entries(env).filter(([, value]) => value));
}

/** process.env for pg_dump/pg_restore, with inherited connection settings removed. */
export function pgSpawnEnv(rawUrl, baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (/^PG(HOST|HOSTADDR|PORT|USER|PASSWORD|DATABASE|SSLMODE|CHANNELBINDING|OPTIONS|SERVICE)$/.test(key)) {
      delete env[key];
    }
  }
  return { ...env, ...pgEnvFromUrl(rawUrl) };
}

export function assertSafeTarget(label, rawUrl, argv = process.argv.slice(2)) {
  const acknowledged = argv.includes('--i-understand');
  if (!rawUrl) {
    throw new Error(`${label} is required.`);
  }
  if ((process.env.NODE_ENV === 'production' || looksLikeProductionHost(rawUrl)) && !acknowledged) {
    throw new Error(
      `Refusing to run against non-local/production ${label} (${redactUrl(rawUrl)}). Pass --i-understand only when explicitly authorized for a scratch drill.`,
    );
  }
}

export function getArg(name, argv = process.argv.slice(2)) {
  const prefix = `--${name}=`;
  const eq = argv.find((a) => a.startsWith(prefix));
  if (eq) return eq.slice(prefix.length);
  const idx = argv.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < argv.length && !argv[idx + 1].startsWith('--')) {
    return argv[idx + 1];
  }
  return undefined;
}

export function resolveDatabaseUrl(
  argName,
  envArgName,
  fallbackEnvNames = [],
  argv = process.argv.slice(2),
) {
  const explicit = getArg(argName, argv);
  if (explicit) return explicit;
  const envName = getArg(envArgName, argv);
  if (envName) return process.env[envName];
  for (const name of fallbackEnvNames) {
    if (process.env[name]) return process.env[name];
  }
  return undefined;
}
