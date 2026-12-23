# If Something Breaks (Free-Stack Incident Runbook)

Use this page whenever an alert arrives, UptimeRobot reports downtime, or a user hits an error. Keep every service on free plans (`₹0`), keep Auto-Apply disabled, and never paste real keys or passwords into logs or chat.

## Quick Symptom Index

| What you see | Open this section |
| --- | --- |
| Site does not load, 500s right after a deploy, or Vercel quota/outage | [Vercel (Web & API)](#vercel-web--api) |
| `/ready` fails, database errors, Neon down, or storage limit full | [Neon (Main Database)](#neon-main-database) |
| "Rate limiting is using memory" email or Upstash Redis error | [Upstash (Redis Cache & Rate Limits)](#upstash-redis-cache--rate-limits) |
| Verification, password reset, or digest emails stop arriving | [Brevo (Primary Email)](#brevo-primary-email) |
| AI responses fall back to built-in rules or "quota reached" alerts | [AI Providers (Gemini, Groq, OpenRouter, Mistral)](#ai-providers-gemini-groq-openrouter-mistral) |
| "Nightly database backup failed", hourly job failure, or migration workflow error | [GitHub Actions (Backups, Maintenance, Uptime, Migrations)](#github-actions-backups-maintenance-uptime-migrations) |
| Monthly routine verification | [Test It Once a Month](#test-it-once-a-month) |

---

## Vercel (Web & API)

- **How you notice:** UptimeRobot alerts you on `/health`, Sentry sends a new error alert, or users report that `<app-url>` shows an error page right after a merge to `main`.
- **How to check:** Open **Vercel Dashboard → `ai-jobpilot-saas` → Deployments** (look for failed builds) and **Logs** (`Runtime Logs`, filter status `>= 500`). See [monitoring.md](monitoring.md#4-reading-logs-in-vercel).
- **Quick fix:** If the problem started right after a deploy, use **Deployments → last working deployment → ⋯ → Promote to Production** (`Instant Rollback`) — full steps in [rollback.md](rollback.md#2-application-rollback).
- **Switch to the backup:** If Vercel itself has an outage or hits free bandwidth/function limits, start the optional spare site defined in `render.yaml` from **Render Dashboard → Blueprints / Web Services → `ai-jobpilot-standby` → Manual Deploy**. First set it up as listed in [Spare site settings](#spare-site-settings-render), then send users the spare `https://<name>.onrender.com` address. **Connecting Gmail or the GitHub App will not work on the spare** unless its redirect addresses are also registered in Google Cloud / the GitHub App settings (see [deployment.md](deployment.md#google-cloud)). The free plan sleeps after 15 minutes without visitors, so the first visit after that takes about a minute. Scheduled jobs stay off there. More detail: [deployment.md](deployment.md#render-web-service-with-background-processing-off).
- **Switch back:** Once Vercel recovers, share the main site `https://ai-jobpilot-saas.vercel.app` again and leave `ai-jobpilot-standby` idle or suspended on Render. Users sign in again on the main site.

### Spare site settings (Render)

Type these in **Render → `ai-jobpilot-standby` → Environment**, then save and redeploy. Keep your own copy of the Vercel values in a password manager while everything still works: during an outage (or for values Vercel marks as sensitive) you may not be able to read them back.

- `APP_BASE_URL`: the spare's own address, `https://<name>.onrender.com` (copy it from the top of the Render service page). With the Vercel address here, verification and password reset emails would link to the broken site.
- `CORS_ORIGIN`: that same `https://` address. If you leave it out, the app refuses to start with `Production CORS origins must use HTTPS`.
- `AI_CONFIG_ENCRYPTION_KEY`: **exactly** the value used in Vercel. **Never generate a new one**, or saved AI keys and Gmail connections cannot be read.
- `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET`: copy the Vercel values, so that email codes and other signed items keep working on both sites. Users still have to sign in again on the spare, because a sign-in cookie belongs to one web address.
- `DATABASE_URL`, `DIRECT_URL` and `REDIS_URL`: the same as Vercel. During a Neon failover use the standby database strings instead.
- `CRON_SECRET`: do **not** add it. Without it the scheduled-job addresses answer "404 Not found" on the spare.
- Other settings in the list: copy what Vercel has. If Vercel does not have one, delete it from Render's list instead of saving it empty.
- Do **not** rename the Render service to `ai-jobpilot-web`: the web app sends visitors of that address back to Vercel.

---

## Neon (Main Database)

- **How you notice:** UptimeRobot reports `/ready` down (`503`), Vercel logs show Postgres connection errors, or Admin emails/Free limits warn about `DB_STORAGE_LIMIT_MB`.
- **How to check:** Open **Neon Console → `neondb` → Monitoring / Operations** and **Vercel → Logs**; also check **Admin → Sources & Billing → Free limits**.
- **Quick fix:** If Neon compute was only briefly paused or full, check active branches/storage in Neon Console (storage cleanup already halves retention above 80% — see [monitoring.md](monitoring.md#12-free-limit-alerts)). If Neon is still unreachable after 5 minutes, switch to the standby copy.
- **Switch to the backup:** Follow the ~5-minute Supabase standby failover in [disaster-recovery.md](disaster-recovery.md#2-emergency-switch-to-the-standby-database-5-minutes): **pause the nightly backup workflow and set repository variable `STANDBY_IS_LIVE=true` first** so standby data is not overwritten, then point `DATABASE_URL` and `DIRECT_URL` in Vercel to Supabase and redeploy. *(Standby data can be up to 24 hours old.)* If the Render spare is running, change its `DATABASE_URL` and `DIRECT_URL` too.
- **Switch back:** When Neon is healthy again (or restored from your nightly `.dump.age` archive per [disaster-recovery.md](disaster-recovery.md#3-decrypting-a-backup--restoring-into-neon)), follow "Switching back to Neon" in [disaster-recovery.md](disaster-recovery.md#2-emergency-switch-to-the-standby-database-5-minutes), in this order:
  1. Changes made while running on the standby do **not** copy back to Neon by themselves. If people used the app, first dump the standby (`pg_dump --format=custom`) and restore it into Neon. Skip this only if nothing was written on the standby.
  2. Set Vercel's `DATABASE_URL` and `DIRECT_URL` back to Neon, **Redeploy**, and check `/health` and `/ready`. If the Render spare is running, change its `DATABASE_URL`/`DIRECT_URL` too.
  3. Only after that: **Actions → Nightly backup → Enable workflow**.
  4. Only after that: set the variable `STANDBY_IS_LIVE` back to `false`.

---

## Upstash (Redis Cache & Rate Limits)

- **How you notice:** Admin email **"AI JobPilot: rate limiting is using memory"** arrives ([monitoring.md](monitoring.md#7-administrator-alerts-by-email)), or the Upstash dashboard shows that the free plan's command limit is reached (see your Upstash dashboard for the current limit).
- **How to check:** Open **Upstash Console → Redis database → Usage / Metrics** and **Admin → Sources & Billing** (`Redis Cache`).
- **Quick fix:** Verify `REDIS_URL` in Vercel still matches Upstash (`rediss://...`, no CLI flags). If there are no other errors, wait for the free plan's command limit to reset (see your Upstash dashboard for the current limit).
- **Switch to the backup:** **No manual switch is needed.** Request rate limiting automatically falls back to per-instance memory, AI config reads fall back to PostgreSQL, and BullMQ background workers stay off (`ENABLE_BULLMQ_WORKERS=false`). Only multi-instance Redis-shared rate limits and distributed lock dedupe degrade temporarily.
- **Switch back:** Once Upstash is healthy or its quota resets, the app automatically resumes using Redis on subsequent requests with no redeploy required.

---

## Brevo (Primary Email)

- **How you notice:** **"Emails today"** crosses 80% or 100% of the daily sending limit in **Admin → Sources & Billing → Free limits**, an alert email arrives ([monitoring.md](monitoring.md#12-free-limit-alerts)), or **Brevo → Transactional → Logs** shows `429` / blocks.
- **How to check:** Open **Brevo Dashboard → Transactional → Logs & Statistics** and **Admin → Sources & Billing → Free limits**.
- **Quick fix:** Check for suspended senders or bounced recipient lists in Brevo; confirm `BREVO_API_KEY` and `BREVO_FROM` in Vercel.
- **Switch to the backup:** **Automatic fallback is already wired.** Whenever Brevo returns `4xx`/`5xx`, `429`, or connection failures before accepting a message, AI JobPilot automatically tries **Primary SMTP → Backup SMTP (`SMTP_BACKUP_*`, e.g. Mailjet)** — see [monitoring.md](monitoring.md#11-second-email-provider-backup-smtp--zero-card). *(Timeouts stop without retrying to avoid duplicate emails.)* If `SMTP_BACKUP_*` was never set up yet, add Mailjet keys in Vercel and redeploy.
- **Switch back:** When Brevo's daily sending limit resets or the API recovers, normal traffic automatically returns to Brevo first with zero changes.

---

## AI Providers (Gemini, Groq, OpenRouter, Mistral)

- **How you notice:** Admin email says a provider hit 80% / 100% or Gemini keys exhausted quota, or **Admin → AI Control Center** shows provider cooldown / `QUOTA_EXHAUSTED`.
- **How to check:** Open **Admin → AI Control Center** and **Admin → Sources & Billing → Free limits**.
- **Quick fix:** Wait for daily reset (Gemini resets at midnight US Pacific Time; Groq/OpenRouter/Mistral at UTC midnight) or add/rotate a free Gemini API key in **Admin → AI Control Center**.
- **Switch to the backup:** Failover is automatic (**Gemini → Groq → OpenRouter `:free` → Mistral → built-in rules**). Even if every AI key runs out, matching, search, career coaching, resume tips, and interview practice continue working in **built-in rule-based mode** (`₹0`), with `ENABLE_PAID_AI_PROVIDERS=false` preventing unexpected charges. Also see [rollback.md](rollback.md#3-existing-kill-switches--safe-degradation-flags-backendsrcconfigenvts).
- **Switch back:** Re-enable the primary provider or save a fresh key in **Admin → AI Control Center** (this clears its circuit breaker right away without redeploying).

---

## GitHub Actions (Backups, Maintenance, Uptime, Migrations)

- **How you notice:** GitHub sends a **"Run failed"** email, **"AI JobPilot: nightly database backup failed"** email arrives, or **"Maintenance is failing"** triggers after two consecutive failing runs.
- **How to check:** Open **GitHub → `Luckyverma04/ai-jobpilot-saas` → Actions**, click the failing workflow (`Nightly backup`, `Scheduled maintenance`, `Uptime check`, or `Migrate production`), and inspect the red step log.
- **Quick fix:**
  - *Nightly backup failed:* verify `PROD_DIRECT_URL`, `STANDBY_DATABASE_URL`, `BACKUP_REPO`, `BACKUP_REPO_TOKEN` (fine-grained token expires periodically), and `BACKUP_AGE_RECIPIENT` per [disaster-recovery.md](disaster-recovery.md#1-one-time-setup-checklist-lucky), then click **Re-run all jobs**.
  - *Scheduled maintenance failed:* inspect **Admin → Sources & Billing → Scheduled maintenance** history or pause `.github/workflows/maintenance.yml` temporarily per [rollback.md](rollback.md#4-pausing-cron--dedicated-workers).
  - *Migrate production blocked:* check whether a migration contains forbidden destructive SQL (`DROP`/`RENAME`/`TRUNCATE`) and fix forward with additive SQL before re-running (`ref` branch, `confirm=MIGRATE`) per [deployment.md](deployment.md#cloud-migrations--nightly-backups-phase-32a).
- **Switch to the backup:** If GitHub Actions has an outage, take an immediate manual backup from your PC (`npm run db:backup`) and keep production running normally on Vercel + Neon.
- **Switch back:** Re-enable any paused workflow (`Actions → workflow → Enable workflow`) and run it once manually via **Run workflow** to confirm green status.

---

## Test It Once a Month

Run this 10-minute monthly drill (never against production data for destructive steps):

- [ ] Download the newest `jobpilot-backup-YYYY-MM-DD.dump.age` from your private `ai-jobpilot-backups` releases, decrypt locally with `age -d -i <key-file>`, and run `npm run backup:verify -- --dump=<file>.dump` (then delete the decrypted `.dump` file). See [disaster-recovery.md](disaster-recovery.md#3-decrypting-a-backup--restoring-into-neon).
- [ ] Open **Admin → Sources & Billing → Free limits** and verify every enabled meter shows realistic numbers (not stale errors) and zero alerts are stuck.
- [ ] Confirm **UptimeRobot** shows UP and email alerts are still verified.
- [ ] Run a password-reset or verification email test and confirm delivery succeeds (checking **Brevo** and `SMTP_BACKUP_*` credentials haven't expired).
- [ ] Confirm `BACKUP_REPO_TOKEN` fine-grained PAT expiration date in GitHub and check `ENABLE_AUTO_APPLY`, `ENABLE_LIVE_PAYMENTS`, and `ENABLE_PAID_AI_PROVIDERS` remain `false`.
