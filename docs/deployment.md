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

```sh
cd backend
npx prisma migrate status
npx prisma migrate deploy
npx prisma migrate status
```

Inspect pending migrations before applying them. Never run migrate dev or reset against production. The billing migration adds two usage columns and an account-owned event table. Existing accounts adopt their opening balance on first access. Verify migrations before accepting traffic. If a release fails, drain workers, roll back the application to a compatible build and reconcile account events before re-enabling writes. Restore a backup only after assessing later writes.

Check migration 20261215080000_phase2abc_sources_payments before enabling the new API. After deployment run `npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code` in backend. Require exit code 0. The CI migration check independently replays all SQL on disposable PostgreSQL.

Run the Docker health check only for API containers. Disable the HTTP health check for dedicated workers and monitor the Redis heartbeat. When Redis is unavailable rate limits and locks are local to a process. Keep scheduling on one instance. For a gateway test use fresh orders created by this release and confirm one payment credit event after duplicate delivery. Stripe requires a paid checkout or invoice. Razorpay grants 30 days after capture. Reconcile outstanding orders from the previous build separately.

## Configuration checklist

Put secrets in the host secret manager. For local development copy backend/.env.example to backend/.env and frontend/.env.example to frontend/.env. Only public values belong in VITE variables. Use separate databases and credentials for tests and production. The billing sandbox writes real records to its configured database.

| Area | Values and checks |
| --- | --- |
| API | NODE_ENV=production, host-supplied PORT, APP_NAME, APP_VERSION and LOG_LEVEL=info. Set APP_BASE_URL to the HTTPS frontend origin. CORS_ORIGIN is a comma-separated allowlist of exact HTTPS origins with no trailing slash, credentials, wildcard or path. |
| Session | JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different, independently generated high-entropy secrets of at least 32 characters. Configure JWT_ACCESS_EXPIRES_IN and JWT_REFRESH_EXPIRES_IN. Serve the API and SPA on the same site for the Strict refresh cookie. Prefer a same-origin /api reverse proxy. |
| PostgreSQL | DATABASE_URL is the pooled Neon connection. DIRECT_URL is the direct connection for Prisma migrations. Require TLS and isolate the schema. Restrict migration credentials to release jobs wherever possible. |
| Storage | S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, optional HTTPS S3_ENDPOINT and S3_FORCE_PATH_STYLE. Use private objects, least-privilege access, and test upload, download and deletion. MAX_RESUME_SIZE_MB controls multipart uploads separately from JSON limits. |
| Email | SMTP_HOST, SMTP_PORT, SMTP_FROM and paired SMTP_USER / SMTP_PASS. Verify TLS and test links with a staging mailbox. |
| Queues | REDIS_URL with rediss:// or REDIS_HOST, REDIS_PORT, REDIS_PASSWORD and REDIS_TLS=true. Use the same isolated Redis instance and NODE_ENV across API and consumers. Set ENABLE_BULLMQ_WORKERS=true only where consumers should run. Run the optional ENABLE_JOB_SYNC_SCHEDULER on a single instance. |
| AI and browser | OPENAI_API_KEY, OPENAI_MODEL, ENABLE_MATCH_AI and optional loopback OLLAMA_BASE_URL / OLLAMA_MODEL. Review provider data handling. Limit ATS_ALLOWED_HOSTS to approved employers. Install Chromium in the runtime image with npx playwright install --with-deps chromium from backend. Run as a non-root account with sandbox support and restricted egress. |
| Billing | Keep ENABLE_BILLING_SANDBOX=false. Configure Stripe (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, optional `STRIPE_PRICE_PRO`/`STRIPE_PRICE_SCALE`) and/or Razorpay (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`). Webhooks (`/api/v1/billing/webhooks/stripe` and `/api/v1/billing/webhooks/razorpay`) verify HMAC signatures on raw JSON bodies and deduplicate events idempotently via `BillingEvent.externalEventId`. |
| Proxy & Cookies | TRUST_PROXY_HOPS defaults to 0. Configure a positive count only for a fixed trusted path with direct access blocked and forwarded headers overwritten. Keep `SESSION_COOKIE_SECURE=auto` (or `true`) behind HTTPS. Rate limiting uses Redis when `REDIS_URL` is connected and falls back cleanly to memory. Check client IP attribution before relying on rate limits. See [Express proxy guidance](https://expressjs.com/en/guide/behind-proxies.html). |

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

## Probes and acceptance

- GET /health, /api/health or /api/v1/health reports API health and a bounded database query. A failed database probe returns 503. An unconfigured local database preserves the legacy degraded response.
- GET /ready, /api/ready or /api/v1/ready returns 503 for any failed required check. PostgreSQL is mandatory. Embedded workers require Redis and a fresh heartbeat. SMTP and private storage are required configuration in production. Provider flags report configuration only. Chromium detection checks the executable path, not a browser launch. Validate email delivery, storage permissions, worker execution and sandbox launch separately in staging.
- Confirm cross-account denial, trial sandbox controls disabled, secure cookie rotation, malformed JSON rejection, rate limiting and safe logs. Exercise browser flows only against permitted fixtures. Do not enable real submissions for smoke testing.
