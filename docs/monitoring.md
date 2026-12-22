# Monitoring & Alerting (Zero-Cost Stack)

AI JobPilot relies strictly on built-in Node/Express structured logs, Prisma query instrumentation, in-process metrics, and optional GitHub Actions checks (₹0 extra infrastructure).

## 1. Structured JSON Logging

- **Logger:** `backend/src/config/logger.ts` (Pino) outputs structured JSON in `production` / staging with ISO timestamps, `service`, `env`, `requestId`, `method`, `route` (Express route pattern only), `statusCode`, and `durationMs`.
- **PII & Secret Redaction:** `req.body`, `req.query`, `req.url`, `authorization`, `cookie`, `email`, `apiKey`, and tokens are stripped/redacted at the logger level (`[REDACTED]`). Query parameters and raw IDs are never logged on HTTP access records.
- **Slow Request Warning (`SLOW_REQUEST_MS`, default `1000`):** Requests taking `>= SLOW_REQUEST_MS` emit `logger.warn` with `{ requestId, method, route, statusCode, durationMs, thresholdMs }`.
- **Slow Query Warning (`SLOW_QUERY_MS`, default `250`):** Prisma query event listeners in `backend/src/config/prisma.ts` emit `logger.warn` with `{ durationMs, thresholdMs, queryShape }` (table + SQL verb only; `e.params` and literal values are never logged).

## 2. In-Process Admin Metrics (`GET /api/v1/admin/metrics`)

- Protected by `requireAuth` + `requireAdmin` (unauthenticated -> `401`, non-admin -> `403`, matching all `/admin/*` endpoints).
- Returns strictly aggregated operational telemetry (zero emails, user IDs, prompts, resumes, or query strings):
  - `requests`: `{ total, errors5xx, slowRequestsTotal }`
  - `routes`: bounded top 50 route patterns with `{ method, route, count, errors5xx, p50Ms, p95Ms, p99Ms, maxMs }`
  - `db`: `{ queryCount, slowQueriesTotal, avgQueryMs, p95QueryMs, maxQueryMs }`
  - `process`: `{ memoryRssBytes, heapUsedBytes, heapTotalBytes, externalBytes, eventLoopLagP50Ms, eventLoopLagP95Ms, eventLoopLagMaxMs }`

## 3. Thresholds to Watch

| Signal | Healthy Baseline | Warning Threshold | Action |
| --- | --- | --- | --- |
| `/health` & `/ready` | HTTP 200 | Any non-200 | Check Neon DB / Vercel deploy logs |
| Route p95 latency (reads) | `< 250 ms` | `>= 1000 ms` (`SLOW_REQUEST_MS`) | Check `slowQueriesTotal` & Neon cold starts |
| DB query duration | `< 50 ms` | `>= 250 ms` (`SLOW_QUERY_MS`) | Inspect `queryShape` and `EXPLAIN ANALYZE` |
| Event loop lag (p95) | `< 20 ms` | `> 100 ms` | Check synchronous CPU loops or excessive concurrency |
| Heap used / RSS | `< 350 MB` | `> 80%` of container/lambda memory | Inspect large payload/file streams |
| HTTP 5xx rate | `0%` | `> 1%` over 5 min | Check error handler logs by `X-Request-Id` |

## 4. Reading Logs in Vercel

1. Open Vercel Dashboard -> Project -> **Logs** (`Runtime Logs`).
2. Filter by status (`>= 500`), function path (`/api/index`), or message (`Slow HTTP request detected`, `Slow database query detected`, `Unhandled server error`).
3. Correlate client error reports directly via the `X-Request-Id` response header (`requestId` JSON field).

## 5. Free Automated Uptime Alerting (`.github/workflows/uptime.yml`)

- Runs hourly (and via manual `workflow_dispatch`) on GitHub Actions free tier.
- Controlled by repository **Variable** (not Secret) `JOBPILOT_UPTIME_BASE_URL` (for example `https://ai-jobpilot-saas.vercel.app`).
- When unset, the job logs a notice and exits `0` cleanly (no-op).
- When set, it verifies HTTP `200` on both `$BASE/health` and `$BASE/ready`. Failures trigger standard GitHub Actions owner email notifications.
