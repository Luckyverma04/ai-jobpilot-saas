# JobPilot release runbook

## Build and migrate

Use Node 22.12 or newer on the Node 22 line and npm 11.21.3 for the lockfile and overrides. Run commands from the repository root. Install dev dependencies in the build stage. The postinstall step generates the Prisma client.

```sh
npm ci --include=dev
npm run prisma:generate
(cd backend && node check-migrations.mjs)
npm run typecheck
npm run build
npm run test
npm audit
```

With Chromium installed, set `ROUTE_SMOKE=1` for the test command after building. It serves the compiled SPA on loopback, uses a disposable PGlite database and tests all signed-in routes at 375px and 1366px. It requires a host that supports the Chromium sandbox. The optional Redis test described in the main README must use a separate, empty test instance.

Before rollout, take a restorable database backup and rehearse the migration on a separate branch. Run once as a release job with the migration credentials.

Set the database address in your terminal first (PowerShell shown; use a placeholder in notes, never save the real value):

```powershell
$env:DATABASE_URL="<DIRECT_DATABASE_URL>"
$env:DIRECT_URL="<DIRECT_DATABASE_URL>"
```

```sh
cd backend
npx prisma migrate status
npx prisma migrate deploy
npx prisma migrate status
```

Inspect pending migrations before applying them. Never run migrate dev or reset against production. The billing migration adds two usage columns and an account-owned event table. Existing accounts adopt their opening balance on first access. Verify migrations before accepting traffic. If a release fails, drain workers, roll back the application to a compatible build and reconcile account events before re-enabling writes. Restore a backup only after assessing later writes.

Check migration 20261215080000_phase2abc_sources_payments and 20261216210000_ai_control_entitlements_discovery before enabling the new API. After deployment run `npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code` in backend. Require exit code 0. The CI migration check independently replays all SQL on disposable PostgreSQL.

Run the Docker health check only for API containers. Disable the HTTP health check for dedicated workers and monitor the Redis heartbeat. When Redis is unavailable rate limits and locks are local to a process. Keep scheduling on one instance. For a gateway test use fresh orders created by this release and confirm one payment credit event after duplicate delivery. Stripe requires a paid checkout or invoice. Razorpay grants 30 days after capture. Reconcile outstanding orders from the previous build separately.

## Configuration checklist

Put secrets in the host secret manager. For local development copy backend/.env.example to backend/.env and frontend/.env.example to frontend/.env. Only public values belong in VITE variables. Use separate databases and credentials for tests and production. The billing sandbox writes real records to its configured database.

| Area | Values and checks |
| --- | --- |
| API | NODE_ENV=production, host-supplied PORT, APP_NAME, APP_VERSION and LOG_LEVEL=info. Set APP_BASE_URL to the HTTPS frontend origin. CORS_ORIGIN is a comma-separated allowlist of exact HTTPS origins with no trailing slash, credentials, wildcard or path. |
| Session | JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different, independently generated high-entropy secrets of at least 32 characters. Configure JWT_ACCESS_EXPIRES_IN and JWT_REFRESH_EXPIRES_IN. Serve the API and SPA on the same site for the Strict refresh cookie. Prefer a same-origin /api reverse proxy. |
| PostgreSQL | DATABASE_URL is the pooled Neon connection. DIRECT_URL is the direct connection for Prisma migrations. Require TLS and isolate the schema. Restrict migration credentials to release jobs wherever possible. |
| Storage | S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, optional HTTPS S3_ENDPOINT and S3_FORCE_PATH_STYLE. Use private objects, least-privilege access, and test upload, download and deletion. MAX_RESUME_SIZE_MB controls multipart uploads separately from JSON limits. |
| Email | BREVO_API_KEY with BREVO_FROM or SMTP_FROM. For SMTP fallback configure SMTP_HOST, SMTP_PORT, SMTP_FROM and paired SMTP_USER / SMTP_PASS. Verify TLS and test links with a staging mailbox. |
| Queues | REDIS_URL with rediss:// or REDIS_HOST, REDIS_PORT, REDIS_PASSWORD and REDIS_TLS=true. Use the same isolated Redis instance and NODE_ENV across API and consumers. Set ENABLE_BULLMQ_WORKERS=true only where consumers should run. Run the optional ENABLE_JOB_SYNC_SCHEDULER on a single instance. |
| AI and browser | `AI_PROVIDER=auto`, `AI_PROVIDER_PRIORITY=gemini,groq,openrouter,mistral,deepseek,together,openai,ollama`, `ENABLE_AI_FAILOVER=true`, `ENABLE_PAID_AI_PROVIDERS=false`, `GEMINI_DAILY_BUDGET=20`, `AI_CONFIG_ENCRYPTION_KEY` (64 hex chars or 32-byte base64 for encrypted Admin AI Control Center secrets), plus optional provider keys (`GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `TOGETHER_API_KEY`, `OPENAI_API_KEY`, loopback `OLLAMA_BASE_URL`). Keep `ENABLE_BULLMQ_WORKERS=false`, `ENABLE_JOB_SYNC_WORKER=false`, `ENABLE_JOB_SYNC_SCHEDULER=false` unless running a dedicated worker. |
| Interview Copilot | Keep `ENABLE_INTERVIEW_PREP=false`, `ENABLE_INTERVIEW_AI=false`, `ENABLE_INTERVIEW_RAG=false`, `ENABLE_INTERVIEW_VOICE=false`, `ENABLE_INTERVIEW_CODING=false` disabled until explicitly enabled (`INTERVIEW_MAX_QUESTIONS=5`, `INTERVIEW_MAX_ANSWER_LENGTH=4000`, `INTERVIEW_MAX_SESSION_MINUTES=30`). Zero external AI quota is consumed when disabled. |
| Billing | Keep `ENABLE_BILLING_SANDBOX=false` and `ENABLE_LIVE_PAYMENTS=false` in test mode. Configure Stripe test keys (`STRIPE_SECRET_KEY=sk_test_...`, `STRIPE_WEBHOOK_SECRET`, optional `STRIPE_PRICE_PRO`/`STRIPE_PRICE_SCALE`) and/or Razorpay test keys (`RAZORPAY_KEY_ID=rzp_test_...`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`). Webhooks (`/api/v1/billing/webhooks/stripe` and `/api/v1/billing/webhooks/razorpay`) verify HMAC signatures on raw JSON bodies, validate amounts/currencies, deduplicate idempotently via `BillingEvent.externalEventId`, and issue sequential GST invoices (`INVOICE_PREFIX`, `GST_RATE_BPS`) and refund `CreditNote` records. Phase 28 adds optional `REFERRAL_BONUS_CREDITS`, `REFERRAL_MONTHLY_CAP`, `REFERRAL_HOLD_DAYS`, `DUNNING_GRACE_DAYS`, and `USD_TO_INR_PAISE`; scheduled downgrades and matured referrals process inside the existing maintenance cycle without extra crons. To go live later (not yet): add live provider keys in the host secret manager, register both webhook URLs with the provider, run a sandbox purchase/refund end-to-end, then set `ENABLE_LIVE_PAYMENTS=true`. Razorpay plan terms (interval, total, coupon) are taken only from the server-written order receipt, never from customer-settable payment notes. Follow the [payments go-live checklist](payments-go-live.md) before switching live payments on. |
| Proxy & Cookies | TRUST_PROXY_HOPS defaults to 0. Configure a positive count only for a fixed trusted path with direct access blocked and forwarded headers overwritten. Keep `SESSION_COOKIE_SECURE=auto` (or `true`) behind HTTPS. For the refresh cookie and other sign-in protections see [security.md](security.md). Rate limiting uses Redis when `REDIS_URL` is connected and falls back cleanly to memory. Check client IP attribution before relying on rate limits. See [Express proxy guidance](https://expressjs.com/en/guide/behind-proxies.html). |

## Docker & Dedicated Worker Containers

The root `Dockerfile` builds `@jobpilot/shared`, `@jobpilot/backend`, and `@jobpilot/frontend`, installs Playwright Chromium dependencies, runs as non-root `node`, and exposes `/health` on port `4000`.
- **API service**: run the default image command (`npm run start --workspace=@jobpilot/backend`) with `ENABLE_BULLMQ_WORKERS=false` so HTTP request workers do not run browser automation inline under queue traffic.
- **Dedicated worker service**: run the same image with command `npm run worker:start --workspace=@jobpilot/backend`, `ENABLE_BULLMQ_WORKERS=true`, and optional `ENABLE_JOB_SYNC_SCHEDULER=true` (enabled on one worker instance to run distributed-locked syncs, stale job expiration/cleanup, and scheduled user matching).
- Ensure both API and worker containers share the same `DATABASE_URL`, `REDIS_URL`, secrets, S3 bucket, and persistent screenshot volume at `backend/storage/private/screenshots`.

## Render or equivalent Node deployment

1. Build the monorepo with the commands above. Run the database release job once. Start a [web service](https://render.com/docs/web-services) using `npm run start -w backend`. Health check path is `/ready`. Use a runtime that includes the generated Prisma engine, shared dist and backend dist.
2. Serve `frontend/dist` as the static site. Set VITE_API_BASE_URL=/api/v1 when routing /api to the backend first, or use an absolute HTTPS API base ending in /api/v1 on the same site. Set Vite variables before building. Configure a [SPA rewrite](https://render.com/docs/redirects-rewrites) to /index.html for non-asset frontend routes. Apply security headers on the static host independently of API Helmet. Restrict scripts to self, connections to the API and images to self and blob previews. Disallow framing of your app. If using Razorpay Standard Checkout, allow its checkout.js from https://checkout.razorpay.com and the payment provider frames and connections required by your checkout configuration. Verify with test credentials before enabling live payments. Test direct navigation to /billing.
3. For a single instance with browser automation use a sandbox-capable runtime with durable private storage at backend/storage/private/screenshots. For a [separate worker](https://render.com/docs/background-workers) start `npm run worker:start -w backend` with the same runtime dependencies and secrets. Browser workers and the API must see the same private screenshot files. Independent local disks will not provide this. Use shared protected storage or keep browser work and the API together on one persistent instance. A private S3 resume bucket alone does not store screenshots.
4. Allow the shutdown window for browser work and set proxy request timeouts for synchronous runs. Rate limiting is process-local. Enforce aggregate limits at the edge when scaling. Avoid recording request bodies, cookies, query strings, auth headers or sensitive path values in upstream access logs. The app generates a fresh request ID and logs the route template, status, method and duration. Follow [OWASP logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).

## Job Discovery Providers — Compliance, Attribution & Limits

| Source | Auth & Env Vars | Commercial Use | Attribution & Links | Rate Limits & Caching |
| --- | --- | --- | --- | --- |
| Greenhouse / Lever / Ashby / SmartRecruiters / Workable / Recruitee | None (public ATS boards) | Permitted for job discovery routing | Direct `jobUrl` & `applyUrl` preserved | Sequential 350–750ms polite delays, SSRF/DNS pinned |
| Himalayas (`HIMALAYAS`) | Optional `HIMALAYAS_API_KEY` | Permitted with attribution | Visible source link & exact `applicationLink`; no onward aggregator redistribution | Paginated 20/page; 14-day stale expiration |
| Arbeitnow (`ARBEITNOW`) | None | Public job board API | Direct `url` preserved | Paginated up to 6 pages; 350ms delay |
| Jobicy (`JOBICY`) | None | Public remote feed | Direct `url` preserved | Bounded single pull (`count=100`); 6h+ sync interval recommended |
| RemoteOK (`REMOTEOK`) | None | Public JSON feed with attribution | Link back to RemoteOK `url` / `apply_url` | Respectful polling (60m+); 14-day stale expiration |
| We Work Remotely (`WEWORKREMOTELY`) | None (public RSS) | RSS feed routing | Direct RSS `link` preserved | Bounded XML size & 150 items |
| HN Who Is Hiring (`HN_HIRING`) | None (Firebase API) | Public thread comments | Link to HN item & employer `applyUrl` | Bounded 60 comments in chunks of 8 |
| The Muse (`THE_MUSE`) | None | Public jobs API | Link to `refs.landing_page` | Paginated 5 pages max |
| Remotive (`REMOTIVE`) | None (`ENABLE_REMOTIVE=false` in prod by default) | Public API prohibits commercial aggregation/resale without paid plan | Mandatory `"Via Remotive"` link to `jobUrl` | Minimum 6-hour sync throttle enforced |
| Jooble / Jooble India (`JOOBLE`) | `JOOBLE_IN_API_KEY` (India `in.jooble.org`), `JOOBLE_API_KEY` | Traffic-routing widget/portal use; do not strip tracking links | Preserve `link` redirect verbatim | ~100 req/day; bounded to 3 India/Remote queries |
| JSearch (`JSEARCH`) | `OPENWEBNINJA_API_KEY` (`x-api-key`) or `JSEARCH_API_KEY` (RapidAPI) | Subject to OpenWebNinja/RapidAPI tier & upstream terms | Preserve `job_apply_link` / `job_google_link` | Hard `JSEARCH_DAILY_BUDGET` (default 5/day) & `JSEARCH_MONTHLY_BUDGET` (default 180/mo inside 200/mo free cap) |
| Adzuna India (`ADZUNA_IN`) | `ADZUNA_APP_ID`, `ADZUNA_APP_KEY` | Free tier is 14-day evaluation / personal use; commercial requires license | Attribute Adzuna & preserve `redirect_url` | `ADZUNA_MAX_PAGES=1` (50 jobs/call) & `ADZUNA_DAILY_BUDGET=2` to protect low test-call allowances |
| Careerjet India (`CAREERJET_IN`) | `CAREERJET_API_KEY`, `CAREERJET_REFERER` | Permitted via Careerjet Publisher Program (`en_IN`) | Preserve `url`, send `Referer`, `user_ip`, `user_agent` | Bounded 2 India queries (`page_size=50`) |

### Channel posts (admin paste)

Admins can paste messages from WhatsApp or other channels under Admin > Sources & Billing. The app never connects to a channel. It reads up to 20 public links per paste, follows short links through the same SSRF checks as other sources, and publishes only the jobs an admin approves. Login-walled boards (LinkedIn, Naukri and the others in `postingPage.ts`) are never requested, including through a short link. Approved jobs belong to one inactive `PUBLIC_FEED` source that is never synced, and they expire 30 days after they were last pasted or at their closing date. Each publish is recorded in the admin audit log.

## Payment Test-Mode Matrix

With `ENABLE_LIVE_PAYMENTS=false` (default):
- **Checkout creation**: Rejects `sk_live_` and `rzp_live_` keys; accepts Stripe/Razorpay test keys only.
- **Successful payment**: Stripe (`checkout.session.completed` / `invoice.paid`) activates subscription & monthly credits; Razorpay (`verify` or `payment.captured` / `order.paid`) activates 30-day one-time access.
- **Failed payment**: `invoice.payment_failed` (Stripe) sets subscription `PAST_DUE` and logs `PAYMENT_FAILED`; `payment.failed` (Razorpay) logs `PAYMENT_FAILED` without granting credits.
- **Duplicate webhooks**: Deduplicated atomically via `BillingEvent.externalEventId` (`duplicate: true`, 0 extra credits).
- **Subscription renewal**: Stripe `invoice.paid` renews `currentPeriodEnd` and resets `monthlyUsed` while preserving bonus credits; Razorpay recurring subscriptions use `subscription.charged`.
- **Cancellation**: `customer.subscription.deleted` (Stripe) or `subscription.cancelled` / `subscription.halted` (Razorpay) downgrades non-complimentary plans to `FREE` (`CANCELED`).
- **Refund handling**: `charge.refunded` (Stripe) and `refund.processed` / `payment.refunded` (Razorpay) record `PAYMENT_REFUNDED` idempotently and revert active non-complimentary paid tiers to `FREE`.
- **Expired subscriptions**: Automatically downgraded on access via `ledger.refresh()` (`PAST_DUE` for paid, `ACTIVE` `FREE` for timed complimentary grants).
- **Verification failures**: Timing-safe HMAC verification (`timingSafeEqual`) rejects invalid/expired signatures with HTTP `400` and rejects cross-user/amount mismatches with `403`/`409`.

## Probes and acceptance

- GET /health, /api/health or /api/v1/health reports API health and a bounded database query. A failed database probe returns 503. An unconfigured local database preserves the legacy degraded response.
- GET /ready, /api/ready or /api/v1/ready returns 503 for any failed required check. PostgreSQL is mandatory. Embedded workers require Redis and a fresh heartbeat. Email delivery (Brevo or SMTP) and private storage are required configuration in production. Provider flags report configuration only. Chromium detection checks the executable path, not a browser launch. Validate email delivery, storage permissions, worker execution and sandbox launch separately in staging.
- Confirm cross-account denial, trial sandbox controls disabled, secure cookie rotation, malformed JSON rejection, rate limiting and safe logs. Exercise browser flows only against permitted fixtures. Do not enable real submissions for smoke testing.

### Render web service with background processing off

The root `render.yaml` defines an optional ₹0 spare web service (`ai-jobpilot-standby`, `plan: free`, `runtime: docker`, `autoDeploy: false`, health check `/health`, no Render DB or Redis). Setting `SERVE_FRONTEND=true` lets the Docker API server serve `frontend/dist` and SPA routes directly, while `DISABLE_SCHEDULED_JOBS=true` keeps **every** background loop and scheduled cron endpoint (`startWorkers`, `startSyncWorker`, `startScheduler`, `startAiNotificationScheduler`, `/api/v1/internal/maintenance/run`, `/api/v1/internal/ingestion/run`) off so only Vercel/GitHub runs scheduled work. Note that free Render web services sleep after 15 minutes of inactivity (~50–60s cold start), and Gmail OAuth (`/admin/ingestion`) or GitHub App (`/interview/projects`) redirects on the spare URL only succeed if that second callback URL is also registered in Google Cloud / GitHub App settings. For CORS from multiple hosts without hard-coding, set `APP_BASE_URL` to the public URL of that deployment and pass any additional HTTPS origins in `EXTRA_ALLOWED_ORIGINS`.

Keep ENABLE_BULLMQ_WORKERS, ENABLE_JOB_SYNC_WORKER and ENABLE_JOB_SYNC_SCHEDULER false on the web service. Check separate worker services too. Health probes use process-local limits and skip Redis when both consumers are off. With REDIS_URL configured, normal API rate limiting, control center status, configuration version checks and distributed locks still use Redis.

Keep ENABLE_PAID_AI_PROVIDERS and ENABLE_LIVE_PAYMENTS false during validation. Use test webhook secrets only. The server switch takes precedence over paid AI preferences. Use free-tier credentials and provider-side spending controls. Monthly AI costs are estimates recorded after completion. Parallel calls can exceed an estimate. If upgrading from openrouter/free, select an approved explicit :free model in both Render and any saved provider configuration. Preserve the same AI_CONFIG_ENCRYPTION_KEY across deployments.

Jooble reserves one unit per query (up to three per sync). Adzuna reserves one per page. JSearch reserves one per request. These metered requests have automatic HTTP retries disabled. Reuse the same UUID Idempotency-Key header when retrying a coach or match POST. A new user action receives a new UUID.

### Transactional email

Set BREVO_API_KEY in the backend environment only. Use a verified Brevo sender in BREVO_FROM or reuse SMTP_FROM. Set APP_BASE_URL to the public frontend origin (HTTPS in production). Restart or redeploy after changing server variables.

Signup, resend, password resets and system alerts try Brevo first. On an HTTP error or connection failure, configured SMTP takes over. After a five-second Brevo timeout, or an SMTP connection lost while the message was being handed over, nothing else is tried, because the message may already have been accepted and would arrive twice. No fallback runs after acceptance. Check Brevo transactional logs for bounces or blocks. Confirm inbox delivery with a staging account before rollout. With neither provider configured, development uses a local preview for account mail and skips system alerts.

### Email verification before workspace access

Signup creates a pending session. Use the six-digit code within ten minutes or the link within 24 hours. Five bad guesses close the code path. Resending replaces both credentials, with a one-minute cooldown and six messages per account per hour including signup. Existing unverified accounts sign in and request a fresh code. No schema change is required.

For SMTP failover keep SMTP_HOST, SMTP_PORT, SMTP_FROM and paired credentials. For an optional second delivery service, configure SMTP_BACKUP_HOST, SMTP_BACKUP_PORT (default 587), SMTP_BACKUP_FROM, SMTP_BACKUP_USER and SMTP_BACKUP_PASS in server secrets. Use a verified sender and its own credentials. Within the SMTP fallback, signup tries the primary first and resend prefers the alternate. Only verification mail uses this alternate. A transport acceptance cannot guarantee inbox delivery. Test with a staging mailbox before rollout.

## Phase 17 — account erasure and file cleanup

Apply migration `20261221170000_storage_deletion_tasks` before rolling out this build. It adds a cleanup table and guards against late writes after erasure. It does not process previously deleted accounts. Review historical records separately before any backfill.

Deleting an account revokes its sessions and removes workspace content, including private imports, interview answers, checkpoints, and owned study documents. Removing a shared document also invalidates its dependent bookmarks. The disabled user ID remains linked to billing receipts and immutable audit entries. AI request metrics lose their user ID. Browser settings are removed only on the device making the request. External subscription cancellation, backups, and object version expiration require separate operational policies.

The application queues private file deletion in the database transaction and attempts up to eight due tasks after commit. Uploads also stage cleanup before writing an object. Successfully attached versions cancel that task. Interrupted uploads become eligible for cleanup after one hour.

Schedule `npm run storage:cleanup --workspace=@jobpilot/backend` from a built checkout every 5–15 minutes. Run it against the same database, bucket and protected screenshot volume as the application. Each run claims up to 50 due tasks. The command deletes files, so never point a test runner at production storage. Missing objects are safe to retry. A failed attempt backs off from one minute to one day. A crashed runner releases its claim after two minutes. Monitor nonzero exits, oldest outstanding due time and repeated failures. Correct storage access before retrying. Do not drop outstanding rows on rollback. Ensure any versioned bucket expires noncurrent versions according to the retention policy.

Check deletion with two disposable users. Confirm the removed token fails, the second workspace remains intact and no due file tasks remain after successful retries. Previously issued object download URLs may still work until the object is deleted or the 60-second URL expires.

## Phases 18 through 20

1. Build both workspaces and apply the additive Prisma migrations to an isolated staging database first. Pause legacy ingestion writers during cutover. Run `npm run jobs:index -w backend` against that database before routing requests to this version. Repeat until zero legacy rows remain. The repair path on search only handles 200 records per request and can return INDEX_PENDING for larger backlogs. Reindex after changing normalization rules. Use CATALOG_BENCH=1 with the discovery benchmark test alone for synthetic catalog checks.
2. Verify paid model rates in the provider catalog before enabling paid AI. Monthly limits use estimated USD, with outstanding reservations included. Reconcile UNCERTAIN and stale RESERVED AiCostHold rows against provider statements by vendor and month before releasing any amounts. Do not automatically clear holds after network failures. Reconcile refund webhooks missing amount evidence manually. Use sandbox payments for validation.
3. For serverless deployments schedule a single external runner with ENABLE_JOB_SYNC_SCHEDULER=true and `npm run maintenance:run -w backend` from the built checkout, for example every 15 minutes. Keep the web scheduler disabled when using the runner. No Auto-Apply workers are needed. Check Admin system analytics for recent runs and sync errors. A queue heartbeat describes the general worker group only. Without Redis the maintenance lock is process-local, so prohibit overlapping runs. Maintenance history expires after 30 days on the next cycle.
4. Confirm a verified sender and test signup and resend using a staging inbox. ACCEPTED means transport acceptance only. Check delivery and bounce logs with the mail provider. Offline logout clears this browser's app state and blocks silent restore when local storage is available. Clear cookies on shared devices if server logout could not be confirmed.

## Serverless maintenance trigger (Vercel)

Vercel only runs the Express app, so maintenance (job sync, stale-job cleanup, scheduled matching, storage cleanup) is triggered over HTTP at `/api/v1/internal/maintenance/run` (GET or POST).

- Set `CRON_SECRET` (at least 32 random characters) in the Vercel project environment. Without it the route returns 404. Requests must send `Authorization: Bearer <CRON_SECRET>`; Vercel Cron does this automatically.
- Set `ENABLE_MAINTENANCE_CRON=true` to let the route run maintenance. It is off by default, and an authorized request then returns `DISABLED` without doing any work. `CRON_SECRET` alone starts only the Gmail ingestion schedule.
- Storage housekeeping runs inside daily maintenance, in small batches. It deletes expired sign-in and verification tokens, expired GitHub and Gmail connection states, AI request and automation logs older than `LOG_RETENTION_DAYS` (default 45, minimum 31 so 30-day analytics stay complete), read notifications after the same period and any notification after four times it, finished maintenance and Gmail run histories, and digest and alert receipts after twice the period. Closed job listings nobody saved or applied to are deleted after `JOB_RETENTION_DAYS` (default 30). Invoices, credit notes, billing events, the credit ledger, the admin audit trail, profiles, resumes, saved jobs and applications are never deleted by it. Set `DB_STORAGE_LIMIT_MB` to the database plan's limit (for example `1024` for a 1 GB plan): above 80% of it every period is halved (never below 14 days) and a warning is logged. The run's summary records the database size and how many rows were removed from each table.
- Keyword job APIs (Adzuna, Jooble, JSearch, Careerjet) search the roles users set in their job preferences, one search per distinct role, most requested first, capped at `JOB_SEARCH_MAX_ROLES` (default 6) because each search uses metered quota. Each role is paired with the location most of its users chose. With no roles set yet, the previous software defaults are used.
- Gmail ingestion never reads email older than `EMAIL_SYNC_LOOKBACK_DAYS` (default 7), whatever the admin "first scan" setting says. An older email that a listing still returns is marked ignored after reading only its headers.
- `vercel.json` registers a daily Vercel Cron (Hobby plans allow daily only). For hourly runs, `.github/workflows/maintenance.yml` calls the endpoint. Add GitHub repository secrets `CRON_SECRET` (same value) and `MAINTENANCE_URL` (`https://<domain>/api/v1/internal/maintenance/run`). The job skips with a notice if `MAINTENANCE_URL` is empty.
- The route does not depend on `ENABLE_JOB_SYNC_SCHEDULER` or Redis. A database lease (single `RUNNING` row, 90 s lease for HTTP, 30 min for the CLI) guarantees one run at a time; overlapping calls return `SKIPPED`. Each HTTP run stops starting new work after 45 s.
- Deploy order: apply migrations (including `MaintenanceRun.leaseUntil`/`trigger`) before the new code. Run `npm run jobs:index -w backend` once after the Phase 18 migration.

## Phase 22 — discovery alerts, deadlines and tracker

Migration `20261223090000_phase22_retention` is additive (new tables `JobFeedback`, `HiddenCompany`, `SavedSearch`, `NotificationPreference`, `DigestDelivery`; new nullable columns on `Job`, `SavedJob` and `Application`). Apply it before the new code, then run `npm run jobs:index -w backend` once so existing listings get a parsed application deadline. Account erasure removes every new user-owned table.

New environment variables (both optional):

| Variable | Default | Range | Purpose |
| --- | --- | --- | --- |
| `DIGEST_MAX_EMAILS_PER_RUN` | `50` | 1–500 | Most digest/reminder emails one maintenance run sends. |
| `DIGEST_MAX_EMAILS_PER_DAY` | `250` | 1–5000 | Rolling 24-hour ceiling, counted from the persisted `DigestDelivery` log. |

Digest behaviour (maintenance step `digests`, after scheduled matching and before storage cleanup):

- Runs inside the normal maintenance cycle and stops when the cycle deadline passes. Nothing extra needs scheduling; on Vercel Hobby the daily cron is enough for DAILY and WEEKLY searches.
- Only verified, active, non-deleted users are processed. A DAILY search is due 23 hours after its last run, a WEEKLY search after 6 days 23 hours. Users are served oldest-run first; when a cap is reached the remaining users are picked up by the next run.
- Each user gets at most one email per run, combining new jobs from their due saved searches (first seen since the last notification, hidden jobs and companies excluded), saved jobs closing within 48 hours, and application follow-ups that are due. Every digest also creates one in-app notification (plus one per due follow-up). Users who switched off `digestEmail` or `followUpEmail` keep the in-app notifications.
- Idempotency: timestamps and in-app notifications are claimed in one transaction before the email is sent, so a crash cannot resend the same jobs. If the email is not delivered (provider error, or no mail transport configured) the claim is rolled back and the user is retried next run; the maintenance summary reports it under `digests.failed`.
- Each email links to `/api/v1/notifications/unsubscribe?t=<token>`, a public, rate-limited, token-only opt-out that switches both email types off and answers identically for unknown tokens. The link uses `t` because system mail redacts values after `token=`. This relies on `/api` being served from `APP_BASE_URL` (true for the Vercel rewrite in `vercel.json`).
- Brevo free tier: about 300 emails per day. Keep `DIGEST_MAX_EMAILS_PER_DAY` below the remaining allowance after verification and reset emails (the default 250 leaves a small margin; lower it if signups are busy). Digests are plain text.
- The maintenance summary gains `digests: { users, emails, notifications, skipped, failed }`; a non-zero `failed` makes the run `PARTIAL`.

Deadlines: connectors may supply an explicit `applicationDeadline` (stored as `SOURCE`); otherwise a conservative parser reads dates written right after phrases such as "last date", "apply by" or "deadline" (stored as `PARSED`, day-first for numeric dates, at most 183 days ahead). Maintenance marks listings expired once their deadline has passed.

## Phase 23A — Evidence Vault (public GitHub repositories)

Users connect a public `https://github.com/<owner>/<name>` repository at `/interview/projects`. The backend resolves the default branch and latest commit with the GitHub REST API, downloads that commit's `tar.gz` from `codeload.github.com`, and analyses it with deterministic rules. Repository code is never executed or imported. Only allow-listed text sources are read (no `.env`, keys, lockfiles, `node_modules`, binaries), secrets are redacted before storage and `.env.example` keeps variable names only. One migration (`20261224090000_phase23a_evidence_vault`) is additive: `KnowledgeSourceType` gains `CODE`, plus the `ProjectRepository` and `ProjectAnalysisRun` tables.

Environment (all optional; defaults shown):

| Variable | Default | Purpose |
| --- | --- | --- |
| `GITHUB_TOKEN` | unset | Sent only to `api.github.com` to raise the REST rate limit (60/hour per server IP unauthenticated). A fine-grained token with no scopes is enough. Private repositories are always rejected. |
| `GITHUB_MAX_REPO_KB` | `51200` | Rejects repositories whose reported size exceeds this (413 `REPOSITORY_TOO_LARGE`). |
| `GITHUB_MAX_ARCHIVE_MB` | `15` | Hard cap on the downloaded archive, enforced while streaming. |
| `GITHUB_MAX_UNPACKED_MB` | `60` | Decompression-bomb cap on the unpacked tar. |
| `GITHUB_ANALYSIS_BUDGET_MS` | `25000` | Total time for resolve + download + analysis (504 `ANALYSIS_TIMEOUT`; nothing partial is saved). |
| `PROJECT_REPOS_FREE` / `PROJECT_REPOS_PAID` | `3` / `10` | Connected repositories per user (Pro/Scale count as paid). |
| `PROJECT_ANALYSES_PER_DAY` | `5` | Analyses that download code per user per rolling 24 hours. Refreshing an unchanged commit is free. |

Fixed limits: at most 1500 files and 3 MB of text kept per repository, 200 KB per file.

Vercel: the function `maxDuration` in `vercel.json` is 60 s, so keep `GITHUB_ANALYSIS_BUDGET_MS` at or below roughly 55000 (the schema allows at most 55000). Analysis runs inside the request; the default 25 s leaves headroom for the database transaction that stores the chunks. Large repositories fail fast with 413 instead of timing out. The AI write-up (`POST /:id/ai-summary`) reuses the existing AI credit reservation and costs the same as a project guide (1 credit); it is cached per commit and never charged when the provider fails.

New endpoints (session + verified email, Interview Prep enabled): `/api/v1/projects/repositories` (`POST`, `GET`), `/:id` (`GET`, `DELETE`), `/:id/refresh`, `/:id/ask` (30 per hour per user), `/:id/ai-summary`. Account erasure removes repositories, analysis runs and the `CODE` knowledge documents.

## Phase 23B — project evidence and optional GitHub App

Deploy the additive 20261224120000_phase23b_evidence_depth migration after Phase 23A and regenerate Prisma before serving new requests. Existing snapshots default to public. No data backfill, scheduled job, vector service or additional package is required. Refresh earlier snapshots manually to pick up the new Docker Node.js detector.

### Register the GitHub App

1. In GitHub Settings → Developer settings → GitHub Apps → New GitHub App, choose a unique name. Use the public frontend origin for Homepage URL. Select installation on your account only for a smoke test, or any account when ready for other users. No Marketplace listing is needed.
2. Set Callback URL to **https://ai-jobpilot-saas.vercel.app/interview/projects**. For a different deployment use its exact APP_BASE_URL origin plus /interview/projects, without a trailing slash. The frontend must serve its SPA on direct navigation and proxy /api/v1. Use a separate development app for http://localhost:5173/interview/projects. Keep the browser on the same JobPilot account and origin throughout authorization.
3. Leave Setup URL empty. Disable redirects on installation updates, request for user authorization during installation, device flow and webhooks. Enable expiring user authorization tokens. Installation and authorization are two separate steps here. The signed-in user installs the app for selected repositories in a new tab, then returns to Projects and chooses Connect private repositories.
4. Under Repository permissions choose Contents **Read-only** and Metadata **Read-only**. Leave all other repository, organization and user permissions unset. Subscribe to no events.
5. Register, generate a client secret, and generate a private key. Store the following only in the backend runtime secret store. Never use a VITE_ prefix, paste tokens into the browser, or commit the PEM.

| Setting | Value |
| --- | --- |
| GITHUB_APP_ID | Numeric App ID |
| GITHUB_APP_SLUG | Exact slug following github.com/apps/ |
| GITHUB_APP_CLIENT_ID | App Client ID |
| GITHUB_APP_CLIENT_SECRET | Generated client secret |
| GITHUB_APP_PRIVATE_KEY | Complete RSA PEM including header and footer, with real newlines or literal backslash-n separators |
| AI_CONFIG_ENCRYPTION_KEY | Existing stable 32-byte application encryption key, hex or base64. Do not replace it to enable this feature. |
| APP_BASE_URL | Canonical frontend origin used in the callback |

The feature stays hidden and GitHub App endpoints return 404 unless all five GitHub settings and the encryption key are configured. GITHUB_TOKEN remains separate for public metadata requests.

### Privacy and recovery

The server validates the App identity with an RS256 JWT. OAuth uses PKCE and a user-bound HMAC state with a ten-minute lifetime. The SPA submits the returned code and state to authenticated POST /api/v1/projects/github/callback. Exclude query strings and authorization bodies from infrastructure logs and analytics. Access and refresh tokens are encrypted at rest. A failed refresh requires reauthorization.

Only the requested private snapshot is ingested. Archive redirects must point at the repository on codeload.github.com and receive no authorization header. Source text is filtered and redacted, never executed. Detection is heuristic. Exclude repositories containing sensitive material. Private write-ups are local only. Evidence links require separate GitHub access.

Disconnect GitHub deletes local credentials, outstanding authorization, private snapshots, documents and code chunks, and unlinks affected guides. Revoke the app in GitHub Settings → Applications to remove GitHub-side permissions as well. Revoking access on GitHub alone does not remove previously stored snapshots. Disconnect before disabling the configuration. Account erasure also removes these records.

Reports read up to 20 active resume versions, 300 profile skills and 100 ready repositories. Job demand counts a skill once per distinct job across the last 50 saves, 50 applications and 50 highest scoring matches. Requirement descriptions use a small vocabulary. Missing evidence is inconclusive. No resume changes are made.

References: [GitHub App registration](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app), [user authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app), [refresh](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/refreshing-user-access-tokens).

### Resume Intelligence (Phase 24)

Apply migration `20261225120000_resume_intelligence` before rolling out the new API. Regenerate Prisma and build shared, backend and frontend in order. The new tables store cached analysis and evidence-backed draft text. Drafts use no object storage. Existing uploads have no file layout flags until a new upload. Treat both tables as private resume data.

- `RESUME_DERIVED_FREE` defaults to 3 saved versions per account. Zero disables saving for free accounts.
- `RESUME_DERIVED_PAID` defaults to 0 (unlimited). A positive value caps active paid accounts.
- Analysis, comparison, review and export work offline from AI providers. Optional wording checks send one eligible line and a proposed revision through the existing free-provider configuration. Only successful validated changes cost one credit. No new service, keys or PDF runtime are needed.
- Scores average applicable category percentages and are estimates. File layout detection is heuristic. Comparisons use the second version’s job when available, otherwise the first version’s job. Linking a saved version records a tracking reference only.

## Phase 25 — job discovery quality

Migration `20261226090000_phase25_discovery_quality` is additive: new nullable/defaulted columns on `Job` (`dedupeKey`, `duplicateOfId`, `riskLevel`, `riskReasons`, `riskEscalated`, `salaryPeriod`, `salaryMinInrYearly`, `salaryMaxInrYearly`, `lastSeenAt`, `searchVersion`), the new tables `DiscoveryProfile`, `CompanyWatch` and `JobReport`, and indexes on `dedupeKey`, `duplicateOfId`, `searchVersion` and `(isExpired, duplicateOfId, riskLevel)`. Apply it before the new code.

**Re-index after migrating.** Rows indexed by an older release have `searchVersion IS NULL`. Run `npm run jobs:index --workspace=@jobpilot/backend` once (after building) so every row gets its risk level, normalized salary, eligibility/personalization tags and dedupe key, and duplicates are merged. Search also repairs 200 rows per request, but a large backlog answers `INDEX_PENDING` until the command has run. To re-index everything later (for example after tuning a rule), bump `SEARCH_VERSION` in `backend/src/modules/jobs/quality.ts` and run the command again. The command is idempotent and never deletes jobs.

What the index computes (deterministic rules only; no AI, no Redis, no extra services):

- **Dedupe**: `dedupeKey` hashes the company, a normalized title and the city (or "remote"); URLs are not part of it. Within a key, postings no more than 45 days apart are one group; the canonical is the live posting from the most trusted source (company ATS such as Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Recruitee or a career page, then aggregators), then the oldest. Other members get `duplicateOfId` and are excluded from search, matching and digests; saved jobs, applications and direct links to a duplicate keep working, and the job detail lists them under `alsoListedOn`. When a canonical expires, maintenance (and ingest) promotes the next live member.
- **Risk**: `riskLevel` LOW/MEDIUM/HIGH with `riskReasons`. HIGH needs at least two strong signals (fee or deposit asks, WhatsApp/Telegram-only contact, spam phrases, unrealistic fresher/intern pay); weak signals (free-mail apply address, shortened apply link, missing company) alone stay below HIGH. HIGH jobs are hidden unless `includeRisky=true`. Three distinct SCAM reporters, or an admin confirming a SCAM report, escalate a job to HIGH permanently (`riskEscalated`); re-indexing keeps it.
- **Salary**: LPA/lakh/CTC, per month, per hour and k/currency amounts are normalized to approximate yearly INR using a fixed table. Override rates with `SALARY_FX_USD` (default 84), `SALARY_FX_EUR` (91), `SALARY_FX_GBP` (106), `SALARY_FX_AUD` (54), `SALARY_FX_CAD` (60), `SALARY_FX_SGD` (62) and `SALARY_FX_AED` (23); hourly pay assumes 2,080 hours a year. Changing a rate only affects rows indexed afterwards, so bump `SEARCH_VERSION` and re-index to apply it everywhere. Salary filters and the salary sort use the normalized columns when present and fall back to the raw fields.
- **Freshness**: every ingest that still lists a job sets `lastSeenAt`. The API reports `NEW` (posted under 3 days ago), `CLOSING_SOON` (deadline within 7 days) or `STALE` (posted over 30 days ago or not seen for over 7 days).
- **Eligibility tags** are stored in `searchTags` (`fresher`, `internship`, `batch:YYYY`, `remote-india`, `remote-us-only`, `remote-eu-only`, `visa-sponsorship`, `degree-required`) and filtered with `eligibility=` (array overlap, GIN index).

| Variable | Default | Range | Purpose |
| --- | --- | --- | --- |
| `SALARY_FX_USD` … `SALARY_FX_AED` | see above | > 0 | INR per unit of currency for salary normalization. |
| `WATCHLIST_FREE` | `10` | 0–500 | Followed companies on the FREE plan. |
| `WATCHLIST_PAID` | `50` | 0–1000 | Followed companies on paid plans (PRO/SCALE). |

Personalization and community features:

- `DiscoveryProfile` stores per-user tag weights (skills, role family, experience band, city, company) learned from interested / not interested feedback, saves and applications. The ranking bonus is capped at ±4, below the role-fit weight of 8. `GET`/`DELETE /api/v1/jobs/discovery-profile` show and reset it.
- `CompanyWatch`: `GET /api/v1/jobs/companies/watched`, `POST`/`DELETE /api/v1/jobs/companies/:key/watch`, the `watchedOnly` search filter, and a "New at companies you follow" section in the digest, collected with one batched query per user.
- `JobReport`: `POST /api/v1/jobs/:jobId/report` (rate limited) hides the job for the reporter at once. Admins review the queue with `GET /api/v1/admin/job-reports` and `PATCH /api/v1/admin/job-reports/:id` (`{"action":"CONFIRM"|"DISMISS"}`; confirming a SCAM report makes the job HIGH risk, confirming EXPIRED expires it). Jobs are never deleted by reports.
- Account erasure removes `DiscoveryProfile`, `CompanyWatch` and `JobReport` rows of the erased user.

## Phase 26 — Personal AI Career Agent

Migration `20261227090000_phase26_career_agent` is additive only: new enums (`AgentMessageRole`, `AgentEngine`, `AgentActionType`, `AgentActionStatus`, `AgentMemoryKind`, `AgentMemorySource`) and tables (`AgentConversation`, `AgentMessage`, `AgentPendingAction`, `AgentMemory`, `AgentSettings`). Apply it (`prisma migrate deploy`) and regenerate Prisma before serving `/api/v1/agent` routes.

| Variable | Default | Range | Purpose |
| --- | --- | --- | --- |
| `AGENT_AI_DAILY_FREE` | `5` | `0–500` | Daily AI-enhanced Career Agent messages for FREE plan users (built-in deterministic mode stays unlimited). |
| `AGENT_AI_DAILY_PAID` | `50` | `0–5000` | Daily AI-enhanced Career Agent messages for paid plan users (`PRO` / `SCALE`). |

- AI-enhanced responses use `structuredWithMeta` with `freeOnly: true` / `pool: FREE`, wrapped in `reserveCredits` / `settleCredits` / `releaseCredits` (`AI_CAREER_AGENT: 1` credit). Failed AI responses release credits and fall back to deterministic answers.
- Private GitHub repositories (`topic: 'private-github'`, `visibility: 'PRIVATE'`) are excluded from all external AI prompt payloads.
- Write actions (`SAVE_JOB`, `HIDE_JOB`, `CREATE_APPLICATION`, `ADD_NOTE`, `CREATE_SAVED_SEARCH`, `FOLLOW_COMPANY`, `CREATE_REMINDER`) require explicit confirmation via `/api/v1/agent/actions/:id/confirm` and never touch Auto-Apply.
- Account erasure deletes `AgentPendingAction`, `AgentMessage`, `AgentConversation`, `AgentMemory`, and `AgentSettings` rows of the erased user.

## Phase 27 — Advanced Interview Preparation

Migration `20270102090000_phase31d_system_alert` is additive only (one table, `SystemAlert`). Deploy order and the optional monitoring variables are in [monitoring.md](monitoring.md).

Migration `20261228090000_phase27_interview_prep` is additive only: new enum `InterviewEventType`, new tables (`InterviewReviewItem`, `InterviewEvent`, `InterviewReadinessSnapshot`), and nullable/defaulted columns on `InterviewSession` (`difficultyPath`, `persona`), `InterviewTurn` (`difficulty`), and `InterviewEvaluation` (`starAnalysis`, `depthAnalysis`). Apply it (`prisma migrate deploy`) and regenerate Prisma before serving the extended interview endpoints.

- All interview AI endpoints (`generateQuestionSet`, `createOrUpdateProjectDeepDive`, `evaluateSessionTurn`, `evaluateQuestionBankAnswer`, `analyzeStar`) reserve credits upfront via `reserveCredits` / `settleCredits` / `releaseCredits` (`controls.ts#reserveInterviewAi`), skipping external AI calls when credits are exhausted and refunding credits on failures or invalid AI JSON.
- Adaptive mock interviews adjust per-turn difficulty deterministically (`>= 80` harder, `<= 40` easier), allow up to 2 follow-ups per primary question when concepts are missed, and support optional `friendly | neutral | tough` follow-up phrasing.
- Behavioral STAR coaching, 4-level technical depth analysis with public/ready repository file citations, SM-2 spaced repetition (`/api/v1/interview/reviews/due`, `/reviews/:id/grade`), upcoming interview events & countdown plans (`/api/v1/interview/events`), daily readiness snapshots (`/api/v1/interview/readiness/trend`), company-specific prep packs (`/api/v1/interview/company-prep?jobId=`), and 7-day revision schedules (`/api/v1/interview/revision-schedule`) operate with deterministic zero-cost fallbacks and never fabricate metrics or insider facts.
- Voice practice (`VoicePractice.tsx`) runs solely in the browser via `SpeechRecognition` / `speechSynthesis` with local WPM, filler-word, and pause tracking — no audio is ever uploaded or stored.
- Account erasure deletes `InterviewReadinessSnapshot`, `InterviewEvent`, and `InterviewReviewItem` rows of the erased user.

## Phase 29

Frontend only. No migration, new dependencies or paid services. Serve /demo
and /help through the SPA fallback. Keep VITE_ANALYTICS_ENABLED unset by default.
Only true enables a local jobpilot:view event for public views, respecting Do Not
Track. No transport, identifiers or storage. A future self-hosted collector could
aggregate counts on existing infrastructure after privacy review.

## Phase 30 — Infrastructure & Scaling

- **Structured Monitoring & Metrics:** Pino JSON logging emits `requestId`, Express `route` pattern, `statusCode`, and `durationMs` (zero query params or PII). Configure `SLOW_REQUEST_MS` (default `1000`), `SLOW_QUERY_MS` (default `250`), `REQUEST_TIMEOUT_MS` (default `90000`; keep it above the longest AI deadline, 60s for resume parsing, so users are never shown a timeout while credits are still being spent), and `SHUTDOWN_TIMEOUT_MS` (default `30000`). Admins can inspect bounded in-process latencies, event-loop lag, RSS/heap, and slow-query counts at `GET /api/v1/admin/metrics`.
- **Optional Uptime Workflow:** `.github/workflows/uptime.yml` checks `/health` and `/ready` hourly using the repository **Variable** `JOBPILOT_UPTIME_BASE_URL` (no-op if unset).
- **Neon Connection Pooling & Timeouts:** Always configure pooled `DATABASE_URL` (`?pgbouncer=true&connection_limit=1&pool_timeout=20` on Vercel serverless, or `connection_limit=5..10` on long-running Node containers) and unpooled `DIRECT_URL` (for Prisma migrations / `pg_dump`). Production emits a startup warning if `DATABASE_URL` lacks pooling parameters.
- **Load Smoke & Backups:** `npm run load:smoke` runs local `autocannon` checks against an isolated PGlite database (`--full` via `npm run load:full`). `npm run db:backup` and `npm run db:restore-verify` enforce strict production host guards (`--i-understand` required for non-local targets; `RESTORE_VERIFY_DATABASE_URL` points only to a scratch DB).
- **Caching & Containers:** `vercel.json` sets 1-year `immutable` caching on `/assets/(.*)` and `no-cache, no-store, must-revalidate` on `/` and `/index.html`. `docker-compose.yml` defines Postgres and Redis healthchecks alongside the `Dockerfile` `/health` probe.

## Cloud Migrations & Nightly Backups (Phase 32A)

- **Always run `.github/workflows/migrate.yml` ("Migrate production") with your feature branch as `ref` BEFORE merging to `main`** (first update the branch from `main`, so it contains every migration and fix already merged), because Vercel deploys automatically as soon as `main` changes. If new code reaches Vercel before its additive migration has been applied to Neon, live requests can fail against missing tables or columns.
- One-time setup: **Settings → Environments → New environment `production` → Required reviewers → Lucky**. Each migration then waits for that approval. The destructive-SQL check always runs from `main`'s copy of the script.
- Required workflow inputs for **Migrate production**:
  - `ref`: branch or commit SHA containing the pending migration(s) (defaults to `main`)
  - `confirm`: must be `MIGRATE`
  - `allow_destructive`: defaults to `no`; any pending migration containing `DROP TABLE`, a dropped column (with or without the word `COLUMN`), `DROP TYPE` / `SCHEMA` / `DATABASE`, `DROP ... CASCADE`, `DELETE FROM`, `RENAME`, `ALTER COLUMN ... TYPE`, or `TRUNCATE` blocks the run unless explicitly overridden with `yes`.
- Required GitHub Actions secret: `PROD_DIRECT_URL` (Neon direct connection string).
- Nightly backups (`.github/workflows/backup.yml`) run daily at `20:47 UTC` (`02:17 IST`) and verify dumps, encrypt with `age` (`BACKUP_AGE_RECIPIENT`), upload to the private `BACKUP_REPO` using `BACKUP_REPO_TOKEN`, prune old releases (`14` daily + `8` weekly), refresh the Supabase standby (skipped while the `STANDBY_IS_LIVE` variable is `true`), and notify admins via the existing `MAINTENANCE_URL` / `CRON_SECRET` alert endpoint on failure. See [docs/disaster-recovery.md](disaster-recovery.md) for the one-time setup checklist and restore steps.

## Gmail job ingestion

Finds recruitment senders in an administrator's own Gmail, extracts each job, and sends a weekly digest. Page: `/admin/ingestion`.

### Database

Two migrations: `20261230090000_gmail_ingestion` adds the tables `GmailConnection`, `GmailAuthState`, `IngestionSettings`, `RecruitmentSource`, `EmailMessage`, `JobEmailReference`, `GmailSyncRun` and `JobAlertDelivery`, and `20261230100000_gmail_sync_progress` adjusts those new tables only. **Apply both before deploying the code** (`npx prisma migrate deploy` from `backend/`). Without them `/admin/ingestion` shows a notice, but account deletion fails, because deletion also clears these tables. To roll back, redeploy the previous code and leave the tables in place.

### Environment variables

| Variable | Use |
|---|---|
| `GMAIL_OAUTH_CLIENT_ID`, `GMAIL_OAUTH_CLIENT_SECRET` | Google OAuth client. Without them, Connect Gmail stays disabled |
| `AI_CONFIG_ENCRYPTION_KEY` | Already used for AI keys. Also encrypts the Gmail tokens. Changing it requires reconnecting |
| `CRON_SECRET` | Already used for maintenance. Also starts the ingestion schedule. It does not start maintenance unless `ENABLE_MAINTENANCE_CRON=true` |
| `APP_BASE_URL` | The redirect address is this value plus `/admin/ingestion` |

### Google Cloud

1. Sign in to <https://console.cloud.google.com> with the same Gmail account that will be connected, and create a project.
2. Enable **Gmail API** under APIs & Services, Library.
3. Open Google Auth Platform and fill in the app name and contact email. As the audience choose **Personal** if it is offered: only the account that created the project can connect, and no verification is needed. With **External** and the status "Testing", add the Gmail address as a test user, and expect to reconnect every 7 days.
4. Under Data Access add only `https://www.googleapis.com/auth/gmail.readonly`.
5. Under Clients create a **Web application** client with the redirect URI `https://<app domain>/admin/ingestion`. It must match exactly.
6. Save the client ID and secret as the two variables above, and redeploy.

### Schedule

Six daily Vercel Cron entries call `/api/v1/internal/ingestion/run`, one for each time that can be chosen (`ingestionTimes` in `packages/shared/src/ingestion.ts`; a test keeps both lists equal). A call does nothing unless a chosen day and time has passed, a scan is unfinished, or an email is waiting for a retry. On the Hobby plan an entry can run any time within its hour. It never starts the job provider synchronization.

Leave `ENABLE_MAINTENANCE_CRON` and `MAINTENANCE_URL` unset while portal ingestion is on hold. The first allows daily maintenance and the second adds hourly runs, and maintenance also synchronizes the job providers.

### Behaviour and privacy

- A scan lists matching emails first and moves its checkpoint only when that list is saved. Work happens in slices of about 40 seconds and continues where it stopped.
- Headers are read first. The body is opened only when the sender and subject look like a job alert. Subjects and bodies are never stored.
- Links to LinkedIn, Naukri, Indeed and similar sites are never requested. Other career pages are read once, for software and preferred roles only, and only where `robots.txt` allows it.
- Jobs are private to the mailbox owner, and are scored by rules only, never by an AI provider. Email references are deleted after `retentionDays`; companies and jobs stay. A job closes at its deadline or 60 days after the last alert that mentioned it.
- The shared admin audit log records ingestion changes without company names or email addresses.

## Phase 33A: guided setup and welcome trial (two migrations)

Apply **both** with the **Migrate production** workflow (branch as `ref`) before merging, or right after:

1. `20270105090000_phase33a_onboarding_trial`: `UserOnboarding` and `TrialCreditGrant`.
2. `20270105100000_phase33a_trial_holds`: `TrialCreditHold`.

The code runs without them, but:

- Accounts that sign up after the deploy and before the first migration get **no trial credits**: the migration marks every account that already exists as ineligible.
- Until then nobody is sent into the setup wizard, and its progress is not saved.
- With only the first applied, a released AI reservation does not return credits to the trial, so those credits stop expiring.

## Admin two-factor login

Administrators (`ADMIN_EMAILS`) can protect the admin pages with a code from Google Authenticator, Microsoft Authenticator or any TOTP app. Once an admin has turned it on, each sign-in asks for a code before the admin pages open, and again after 12 hours.

**Apply migration `20270122090000_phase35c_admin_totp` before deploying the code** (`npx prisma migrate deploy` from `backend/`). The new columns are read at sign-in, so the code does not run without them. `AI_CONFIG_ENCRYPTION_KEY` must be set; it encrypts the authenticator secrets.

Turn it on in this order:

1. **Enrol:** sign in as an admin, open Settings, "Two-factor login (admins)", and add the setup key to the authenticator app.
2. **Test the code:** sign out, sign in again, open the admin page and enter a code.
3. **Save the recovery codes:** the ten codes are shown once. Each works once. Keep them away from the phone.
4. Only then, when every admin has done steps 1 to 3, set `ADMIN_TOTP_REQUIRED=true` on Vercel and redeploy. Admins who have not enrolled can then only reach Settings to enrol.

Changing `JWT_ACCESS_SECRET` stops all recovery codes from working (create new ones in Settings). Changing `AI_CONFIG_ENCRYPTION_KEY` stops authenticator codes from working; sign in with a recovery code, then use the reset below and enrol again.

The requirement covers the admin pages and admin API routes. It does not change what a signed-in admin can do elsewhere in the app.

### Recovery when the phone and the recovery codes are lost

An operator sets `ADMIN_TOTP_REQUIRED=false` (and redeploys), then runs this against the production database for that account only. The admin signs in with the password and enrols again.

```sql
UPDATE "User" SET "totpSecretEnc" = NULL, "totpEnabledAt" = NULL, "totpLastStep" = NULL WHERE email = 'admin@example.com';
```

Enrolling again replaces the old recovery codes. Set the flag back to `true` afterwards.
