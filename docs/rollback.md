# Rollback & Incident Kill Switches

## 1. Bad Deploy Checklist (Time-Budgeted)

| Window | Action | Target |
| --- | --- | --- |
| **T+0 to 2m** | Confirm blast radius via `GET /health`, `GET /ready`, Vercel Runtime Logs, and `GET /api/v1/admin/metrics` | Confirm DB/auth/5xx rates |
| **T+2 to 5m** | Flip relevant kill switches (AI / workers / payments) OR run **Vercel -> Promote to Production** on last known-good deploy | Stop user-facing impact immediately |
| **T+5 to 15m** | Pause GitHub Actions maintenance cron (`maintenance.yml`) if background jobs/digests caused load or errors; verify `BillingEvent`, `Invoice`, `AiOperationLedger` | Protect money & credit integrity |
| **T+15 to 30m** | Run `release-checklist.md` smoke suite and inspect logs for zero unhandled 500s | Confirm recovery stability |

## 2. Application Rollback

1. In Vercel, open **Deployments**, pick the last known-good deployment, and choose **Promote to Production** (or redeploy that commit).
2. Re-run the smoke checks in `docs/release-checklist.md`.

## 3. Existing Kill Switches & Safe Degradation Flags (`backend/src/config/env.ts`)

Every risky subsystem has an env-level kill switch (changes take effect immediately on restart/redeploy without code edits):

| Subsystem | Env Flag / Control | Safe Fallback Behavior When Disabled |
| --- | --- | --- |
| **Emergency AI Shutoff (DB, no redeploy)** | Admin -> AI Control Center `emergencyDisableExternalAi=true` | Immediately blocks all external AI calls across users |
| **External AI Mode** | `AI_PROVIDER=deterministic` or `ENABLE_AI_FAILOVER=false` | Built-in deterministic matching, coach, agent, and prep fallbacks |
| **Paid AI Guard** | `ENABLE_PAID_AI_PROVIDERS=false` | Strictly restricts routing to free-pool providers (`0` spend) |
| **Job Match AI** | `ENABLE_MATCH_AI=false` | Deterministic matching runs with 0 AI spend |
| **Interview Modules** | `ENABLE_INTERVIEW_PREP=false`, `ENABLE_INTERVIEW_AI=false`, `ENABLE_INTERVIEW_RAG=false`, `ENABLE_INTERVIEW_VOICE=false`, `ENABLE_INTERVIEW_CODING=false` | Gates interview endpoints/AI cleanly |
| **BullMQ Workers & Sync** | `ENABLE_BULLMQ_WORKERS=false`, `ENABLE_JOB_SYNC_WORKER=false`, `ENABLE_JOB_SYNC_SCHEDULER=false` | Keeps all background workers and Auto-Apply disabled |
| **Remotive Feed** | `ENABLE_REMOTIVE=false` | Stops Remotive polling if throttled/restricted |
| **Live Payments** | `ENABLE_LIVE_PAYMENTS=false`, `ENABLE_BILLING_SANDBOX=false` | Rejects live keys (`sk_live_`/`rzp_live_`) & sandbox mutations |

## 4. Pausing Cron & Dedicated Workers

1. **GitHub Actions Cron:** Open Actions -> `Scheduled maintenance` (`.github/workflows/maintenance.yml`) -> **Disable workflow** during incident triage.
2. **Vercel Cron:** Temporarily return early or disable scheduled trigger on `/api/v1/internal/maintenance/run` (protected by `CRON_SECRET`), or redeploy prior `vercel.json`.
3. **Dedicated Worker Containers (Docker/Node):** Send `SIGTERM` (`docker stop --time 35 ...`) so `server.ts` / `queues/runner.ts` drains in-flight tasks, stops schedulers, closes Redis/BullMQ, and disconnects Prisma cleanly before exiting.

## 5. Database Expand / Contract Migration Rules

Migrations in this repository are strictly **additive** (new tables, nullable/defaulted columns, additive indexes):

1. **Expand First:** Add new tables, columns (nullable or with defaults), or concurrent/non-breaking indexes BEFORE deploying code that depends on them.
2. **Schema-Lag Tolerance:** Core request paths (`Subscription` reads, `AiGlobalSettings` reads) keep core columns compatible so older application instances ignore newly added columns cleanly during rolling deploys or app rollbacks.
3. **Never Destructively Roll Back:** **Never** run `DROP COLUMN`, `DROP TABLE`, `prisma migrate reset`, or manually delete `_prisma_migrations` rows in production. Fix migration defects forward with a new additive migration.

## 6. Billing & Credit Reconciliation After Rollback

1. Compare `BillingEvent`, `Invoice`, and `CreditNote` rows for the incident window with `GET /api/v1/admin/billing/reconciliation` and Stripe/Razorpay dashboards.
2. Webhooks received while old code was active may have been ignored; replay missed events from the provider dashboard (handlers deduplicate idempotently via `BillingEvent.externalEventId` and `Invoice.externalEventId`).
3. Reservations: AI credit reservations (`AiOperationLedger.status = 'RESERVED'`) older than 15 minutes are automatically released by `releaseStaleReservations` in the maintenance cycle so users never lose credits after timeouts.
4. Confirm accounts deleted or canceled during the window no longer retain active Stripe subscriptions.
