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

function normalizeHost(host) {
  const lower = String(host || '').toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]'
    ? '__loopback__'
    : lower;
}

export function parseDatabaseIdentity(rawUrl) {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || '5432';
  const dbName = parsed.pathname.replace(/^\/+/, '');
  const isLocal = LOCAL_HOSTS.has(host);
  return { host, normalizedHost: normalizeHost(host), port, dbName, isLocal };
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
  if (!src.isLocal && !dst.isLocal && src.host === dst.host) {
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
