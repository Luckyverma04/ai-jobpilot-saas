# Monitoring & Alerting (Zero-Cost Stack)

AI JobPilot relies strictly on built-in Node/Express structured logs, Prisma query instrumentation, in-process metrics, and optional GitHub Actions checks (₹0 extra infrastructure). Error reporting through Sentry's free tier is optional and off by default (section 6).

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

## 6. Error reporting (Sentry, optional, free tier)

Off by default. With no DSN the server never loads the Sentry library and the web build does not
contain it. Nothing else changes.

### Set up

1. Create a free account at sentry.io (the Developer plan). Do not add a payment method.
2. Create two projects: one of type **Node.js / Express**, one of type **React**. Copy each DSN
   from Project Settings → Client Keys. Skip the wizard's code: the app is already wired.
3. In each project, under Security & Privacy, turn on **Prevent Storing of IP Addresses** and keep
   **Data Scrubber** on.
4. In Vercel → Project → Settings → Environment Variables (Production):
   - `SENTRY_DSN` = the Node project's DSN. A separate worker process needs it too.
   - `VITE_SENTRY_DSN` = the React project's DSN. It is built into the web app and is public.
5. Redeploy. `VITE_SENTRY_DSN` only takes effect at build time.

To turn it off, delete the variables and redeploy.

### What is reported

- Server: unexpected errors (the requests that log `Unhandled server error`) and queue jobs that
  failed for good with an unexpected error. Expected 4xx/503 answers are not reported.
- Browser: uncaught errors, unhandled rejections and errors caught by the page error boundary.

No tracing, session replay, sessions or breadcrumbs.

### What is scrubbed

`packages/shared/src/monitoring.ts` builds a **new** event from an allowlist, so a field that is
not listed cannot be sent:

- event id, time, level, platform, release (the commit, server only) and environment;
- error type, message, and stack frames (file, function, line, column, in-app flag only);
- the request method (server) and path without query or fragment, with identifier-like parts
  replaced by `:id`; the server also tags the random request id and the route pattern.

Dropped: user, headers, cookies, request bodies, query strings, contexts, extra data,
breadcrumbs, local variables and source lines.

Messages keep their first line only, up to 1000 characters. Email addresses, phone and long
numbers, links, ids, tokens, keys and quoted text are replaced; the server also applies the same
identifier removal used before AI calls. **Limit:** this is pattern matching. A name or free text
written unquoted into an error message by some library would not be recognised, so never put user
content in an error message.

## 7. Administrator alerts by email

Uses the existing mail setup (Brevo or SMTP) and `ADMIN_EMAILS`; no new service. With no
`ADMIN_EMAILS` nothing is sent. Each alert is sent at most once every 6 hours per kind, across all
server instances (table `SystemAlert`), and contains fixed wording only.

| Alert | When |
| --- | --- |
| Maintenance is failing | Two maintenance runs in a row threw or finished as `PARTIAL`. A `SUCCESS` resets the count; skipped runs are ignored. |
| Rate limiting is using memory | Redis is configured but could not be reached, so limits are counted per instance. |

If delivery fails, the alert is not retried until the 6 hours have passed; check the logs.

## 8. Uptime check variable

For section 5: GitHub → repository → Settings → Secrets and variables → Actions → **Variables** →
New repository variable, name `JOBPILOT_UPTIME_BASE_URL`, value the site address.

## 9. Deploy order (migration `20270102090000_phase31d_system_alert`)

It only adds the `SystemAlert` table.

1. Apply migrations: `npx prisma migrate deploy --schema=backend/prisma/schema.prisma`
   (after the earlier pending ones, in order).
2. Deploy the code.
3. Add the DSN variables whenever you are ready, then redeploy.

Deploying the code first is safe: until the table exists, alerts do nothing and no request fails.
Rolling the code back needs no database change.
