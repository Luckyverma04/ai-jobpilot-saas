# Disaster Recovery Runbook

## 1. Recovery Objectives (Free / Low-Cost Tier)

| Tier / Scenario | RPO Target | RTO Target | Mechanism |
| --- | --- | --- | --- |
| Neon PostgreSQL (Free tier) | Within PITR window (24h history on Free; 7d on Launch) | 15–30 minutes | Neon Point-in-Time Restore / instant branch |
| Logical `pg_dump` backups | Last daily/manual backup (`<= 24h`) | 30–60 minutes | `npm run db:backup` + `pg_restore` into fresh DB |
| Private S3 object storage (resumes) | Near-zero if bucket versioning enabled | 15–45 minutes | Bucket versioning restore / lifecycle recovery |
| Vercel deployment / static UI | `0` (immutable deploy snapshots) | `< 2 minutes` | Vercel **Promote to Production** |

> **Neon Free Tier Note:** Neon Free tier provides instant copy-on-write branching and a 24-hour Point-in-Time Restore (PITR) window (subject to Neon's current free-plan limits). Any upgrade to longer PITR retention requires Lucky's explicit approval.

## 2. Automated & Manual Database Backups (`backend/scripts/backup.mjs`)

Create a logical PostgreSQL custom-format dump (`--format=custom`) locally:

```sh
# Local/scratch Postgres:
npm run db:backup -- --url="postgresql://jobpilot:jobpilot_dev_password@127.0.0.1:5432/jobpilot" --out=./tmp/backup.dump

# Production/remote read-only dump (requires explicit acknowledgement):
npm run db:backup -- --url="$DIRECT_URL" --out=./tmp/prod-snapshot.dump --i-understand
```

**Safety Guard:** `backup.mjs` inspects the host and refuses to run against non-local/production URLs (`neon.tech`, `supabase`, `amazonaws`, `render`, etc.) unless `--i-understand` is explicitly supplied. Credentials are never printed in logs.

## 3. Monthly Restore Drill (`backend/scripts/restore-verify.mjs`)

Never restore onto production! Always restore into a **separate scratch database** (for example a temporary Neon branch or local Docker Postgres `postgres://.../scratch_restore`):

```sh
# 1. Start local scratch Postgres (or create an isolated Neon branch)
docker compose up -d postgres

# 2. Restore dump into scratch database & verify schema + row counts
npm run db:restore-verify -- --dump=./tmp/backup.dump --target-url="postgresql://jobpilot:jobpilot_dev_password@127.0.0.1:5432/jobpilot_scratch"
```

`restore-verify.mjs` checks:
1. Refuses production/primary `DATABASE_URL` or `DIRECT_URL` unless `--i-understand` is passed.
2. Runs `pg_restore --clean --if-exists --no-owner --no-privileges`.
3. Queries `_prisma_migrations` and core tables (`User`, `Job`, `JobMatch`, `Application`, `Subscription`, `Invoice`, `AiProviderConfig`).
4. Executes `prisma migrate diff --exit-code` against `backend/prisma/schema.prisma`.

## 4. Object Storage (S3) Recovery

1. Enable S3/R2 bucket **object versioning** and block public ACLs.
2. Ensure `storage:cleanup` (`drainStorage`) is paused if diagnosing unintended object deletions.
3. Restore soft-deleted or overwritten resume keys from prior object versions using the provider console or AWS CLI, matching `ResumeVersion.storageKey`.
4. Never commit bucket keys or pre-signed URLs to logs or source files.

## 5. Secrets Rotation Procedure

Rotate immediately if any secret exposure is suspected:

1. **`JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`:** Generate two distinct >=32-byte random secrets (`openssl rand -hex 32`), update host secrets, and redeploy. Existing sessions cleanly re-authenticate on next request/refresh.
2. **`AI_CONFIG_ENCRYPTION_KEY`:** Decrypt stored provider keys using the old key and re-encrypt (`rotate` via Admin AI Control Center -> replace keys after updating key) in a brief maintenance window.
3. **Database credentials (`DATABASE_URL`, `DIRECT_URL`):** Rotate role password in Neon, update Vercel/worker env vars, redeploy.
4. **External provider keys (`BREVO_API_KEY`, `STRIPE_*`, `RAZORPAY_*`, `GEMINI_*`):** Revoke and regenerate at each provider dashboard, update Admin Control Center (for DB-encrypted Gemini keys) or Vercel env vars.

## 6. Incident Checklist

- [ ] Freeze risky traffic using kill switches (see `docs/rollback.md`).
- [ ] Capture `X-Request-Id`, exact UTC window, and recent deployments.
- [ ] Take a read-only Neon branch or `backup.mjs` snapshot before running any manual SQL repair.
- [ ] Confirm `/health` and `/ready` return `200`, then verify login, job search, and billing overview.
- [ ] Document root cause, affected timeframe, and follow-up test in post-incident notes.
