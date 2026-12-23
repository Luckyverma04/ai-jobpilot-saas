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
| Nightly database backup failed | The GitHub Actions backup workflow reports a failure. |
| A free limit is nearly or fully used | See section 12. |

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

## 10. UptimeRobot Free (5-Minute Health Monitoring)

GitHub Actions already checks `/health` and `/ready` hourly (`uptime.yml`). Adding UptimeRobot gives you an **independent 5-minute external check** and instant email alerts if the app goes down.

1. Sign up for one free **UptimeRobot** account at <https://uptimerobot.com> (no credit card needed).
2. Click **+ Add New Monitor**:
   - **Monitor Type:** `HTTP(s)`
   - **Friendly Name:** `AI JobPilot Production`
   - **URL (or IP):** `https://ai-jobpilot-saas.vercel.app/health`
   - **Monitoring Interval:** `5 minutes` (the free plan minimum)
   - **Alert Contacts to Notify:** check your email address
3. Click **Create Monitor**.
4. *(Optional)* Add a second HTTP(s) monitor for `https://ai-jobpilot-saas.vercel.app/ready` if you also want alerts when Neon Postgres loses connectivity.
5. Make sure your alert contact is confirmed in your inbox so UptimeRobot actually sends emails on downtime.

## 11. Second Email Provider (Backup SMTP — Zero Card)

AI JobPilot tries **Brevo API → Primary SMTP → Backup SMTP (`SMTP_BACKUP_*`)** for *every* app email (signup verification, password resets, admin alerts and digests). It moves to the next one only when a provider clearly did not take the email: a refusal (`4xx`/`5xx`, including `429` daily limit) or a failed connection. Never create duplicate accounts on the same provider; use a **different** free provider as backup.

**When a provider times out, nothing else is tried.** If Brevo does not answer in time, or an SMTP connection dies while the message is being handed over, the email may already be on its way. The app treats it as sent so nobody gets it twice, counts it towards the daily total, and logs `provider …: ambiguous (timeout), not retrying to avoid a duplicate`. Someone waiting for a verification or reset email can ask for it again.

### Setting up Mailjet Free (200 emails/day free, no credit card)
1. Create one free **Mailjet** account at <https://www.mailjet.com> (**no credit card required** for the free tier).
2. Verify your sender email address (or domain) under **Account Settings → Sender & Domains** — this exact verified address becomes `SMTP_BACKUP_FROM`.
3. Open **Account Settings → SMTP and SEND API Settings → Generate SMTP Credentials** to get your Mailjet SMTP **API Key** (`SMTP_BACKUP_USER`) and **Secret Key** (`SMTP_BACKUP_PASS`).
4. In **Vercel → `ai-jobpilot-saas` → Settings → Environment Variables** (`Production`), set:
   - `SMTP_BACKUP_HOST` = `in-v3.mailjet.com`
   - `SMTP_BACKUP_PORT` = `587`
   - `SMTP_BACKUP_USER` = `<your Mailjet SMTP API key>`
   - `SMTP_BACKUP_PASS` = `<your Mailjet SMTP secret key>`
   - `SMTP_BACKUP_FROM` = `<your Mailjet verified sender email>`
   - `EMAIL_DAILY_LIMIT` = `300` *(matches Brevo's daily free cap; admin alerts fire at 80% / 240 emails and 100% / 300 emails)*
5. Click **Redeploy** in Vercel.

> **Important:** Brevo is tried first (`BREVO_API_KEY` plus `BREVO_FROM` or `SMTP_FROM`), so normal traffic uses Brevo. Mailjet is used only when Brevo and the primary SMTP clearly did not take an email. The combined daily total is in **Admin → Sources & Billing → Free limits**.

## 12. Free-limit alerts

The hourly maintenance run measures each free allowance below. It emails `ADMIN_EMAILS` at 80%
(alert key `free-limit:<name>`) and again at 100% (alert key `free-limit-full:<name>`). The two keys
are separate, so the 100% email is sent even if the 80% one went out a moment earlier. Each key is
sent at most once every **6 hours**, and a failed delivery is not retried before then.

| `<name>` | What it measures | Limit comes from |
| --- | --- | --- |
| `email` | Emails sent today (UTC day), all providers combined | `EMAIL_DAILY_LIMIT` |
| `db_storage` | Database size in MB | `DB_STORAGE_LIMIT_MB` (`0`, the default, means not tracked) |
| `ai_<provider>` (for example `ai_gemini`) | AI requests today, counted on that provider's own day | AI control center budget, else `<PROVIDER>_DAILY_BUDGET` |
| `job_adzuna_in`, `job_jooble_in`, `job_jsearch` | Job search API requests today (UTC day) | `ADZUNA_DAILY_BUDGET`, `JOOBLE_DAILY_BUDGET`, `JSEARCH_DAILY_BUDGET` |

In **Admin → Sources & Billing → Free limits**:

- A free AI provider with no API key is not listed.
- A provider turned off in the AI control center shows **disabled** and sends no alerts.
- **not tracked yet** means there is no limit set or the number could not be read. A number that
  could not be read is counted under `freeLimits.errors` in the maintenance history.
- If a maintenance run is nearly out of time, remaining alerts wait for the next run.

## 13. Deploy order (migration `20270104090000_phase32b_email_send_daily`)

It only adds the `EmailSendDaily` table (the daily email counter).

1. Apply it with the **Migrate production** workflow in GitHub Actions **before merging** (branch as `ref`, see [deployment.md](deployment.md)).
2. Merge and let Vercel deploy.

The code is safe even if the table is missing: emails still send, only the email count shows as
**not tracked yet**.
