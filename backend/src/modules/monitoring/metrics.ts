import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import { env } from '../../config/env.js';

const MAX_SAMPLES_PER_ROUTE = 200;
const MAX_ROUTES = 80;
const MAX_DB_SAMPLES = 400;

interface RouteBucket {
  method: string;
  route: string;
  count: number;
  errors5xx: number;
  samples: number[];
  maxMs: number;
}

const startedAt = new Date().toISOString();
const routeBuckets = new Map<string, RouteBucket>();
let requestsTotal = 0;
let errors5xxTotal = 0;
let slowRequestsTotal = 0;

let queryCount = 0;
let slowQueriesTotal = 0;
let totalQueryDurationMs = 0;
let maxQueryMs = 0;
const dbSamples: number[] = [];

let elMonitor: IntervalHistogram | null = null;
function ensureLoopMonitor() {
  if (!elMonitor) {
    elMonitor = monitorEventLoopDelay({ resolution: 20 });
    elMonitor.enable();
  }
  return elMonitor;
}

export function stopMetricsMonitor(): void {
  if (elMonitor) {
    elMonitor.disable();
    elMonitor = null;
  }
}

export function resetMetricsForTest(): void {
  routeBuckets.clear();
  requestsTotal = 0;
  errors5xxTotal = 0;
  slowRequestsTotal = 0;
  queryCount = 0;
  slowQueriesTotal = 0;
  totalQueryDurationMs = 0;
  maxQueryMs = 0;
  dbSamples.length = 0;
  elMonitor?.reset();
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]! * 100) / 100;
}

export function summarizeQueryShape(sql: string): string {
  const clean = sql.trim();
  const verbMatch = /^(SELECT|INSERT|UPDATE|DELETE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i.exec(
    clean,
  );
  const verb = (verbMatch?.[1] ?? 'SQL').toUpperCase();
  const tableMatch =
    /(?:FROM|INTO|UPDATE|JOIN)\s+"?([A-Za-z_][A-Za-z0-9_]*)"?/i.exec(clean);
  return tableMatch?.[1] ? `${verb} "${tableMatch[1]}"` : verb;
}

export function recordRequest(params: {
  method: string;
  route: string;
  statusCode: number;
  durationMs: number;
  slow?: boolean;
}): void {
  ensureLoopMonitor();
  requestsTotal++;
  if (params.statusCode >= 500) errors5xxTotal++;
  if (params.slow) slowRequestsTotal++;

  const safeMethod = params.method.toUpperCase();
  const safeRoute = params.route.split('?')[0] || 'unmatched';
  const key = `${safeMethod} ${safeRoute}`;

  let bucket = routeBuckets.get(key);
  if (!bucket) {
    if (routeBuckets.size >= MAX_ROUTES) {
      const oldestKey = routeBuckets.keys().next().value;
      if (oldestKey) routeBuckets.delete(oldestKey);
    }
    bucket = {
      method: safeMethod,
      route: safeRoute,
      count: 0,
      errors5xx: 0,
      samples: [],
      maxMs: 0,
    };
    routeBuckets.set(key, bucket);
  }

  bucket.count++;
  if (params.statusCode >= 500) bucket.errors5xx++;
  if (params.durationMs > bucket.maxMs) bucket.maxMs = params.durationMs;
  if (bucket.samples.length >= MAX_SAMPLES_PER_ROUTE) bucket.samples.shift();
  bucket.samples.push(params.durationMs);
}

export function recordDbQuery(params: { durationMs: number; slow?: boolean }): void {
  queryCount++;
  const d = Math.max(0, params.durationMs);
  totalQueryDurationMs += d;
  if (d > maxQueryMs) maxQueryMs = d;
  if (params.slow) slowQueriesTotal++;
  if (dbSamples.length >= MAX_DB_SAMPLES) dbSamples.shift();
  dbSamples.push(d);
}

export function getMetricsSnapshot() {
  const monitor = ensureLoopMonitor();
  const mem = process.memoryUsage();
  const sortedDb = [...dbSamples].sort((a, b) => a - b);

  const routes = [...routeBuckets.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 50)
    .map((b) => {
      const sorted = [...b.samples].sort((a, b) => a - b);
      return {
        method: b.method,
        route: b.route,
        count: b.count,
        errors5xx: b.errors5xx,
        p50Ms: percentile(sorted, 50),
        p95Ms: percentile(sorted, 95),
        p99Ms: percentile(sorted, 99),
        maxMs: Math.round(b.maxMs * 100) / 100,
      };
    });

  const nsToMs = (ns: number) =>
    Number.isFinite(ns) && ns > 0 ? Math.round((ns / 1_000_000) * 100) / 100 : 0;

  return {
    startedAt,
    uptimeSeconds: Math.round(process.uptime()),
    thresholds: {
      slowRequestMs: env.SLOW_REQUEST_MS,
      slowQueryMs: env.SLOW_QUERY_MS,
      requestTimeoutMs: env.REQUEST_TIMEOUT_MS,
    },
    requests: {
      total: requestsTotal,
      errors5xx: errors5xxTotal,
      slowRequestsTotal,
    },
    routes,
    db: {
      queryCount,
      slowQueriesTotal,
      avgQueryMs: queryCount > 0 ? Math.round((totalQueryDurationMs / queryCount) * 100) / 100 : 0,
      p95QueryMs: percentile(sortedDb, 95),
      maxQueryMs: Math.round(maxQueryMs * 100) / 100,
    },
    process: {
      memoryRssBytes: mem.rss,
      heapUsedBytes: mem.heapUsed,
      heapTotalBytes: mem.heapTotal,
      externalBytes: mem.external,
      eventLoopLagP50Ms: nsToMs(monitor.percentile(50)),
      eventLoopLagP95Ms: nsToMs(monitor.percentile(95)),
      eventLoopLagMaxMs: nsToMs(monitor.max),
    },
  };
}
