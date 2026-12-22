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
