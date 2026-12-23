# Disaster Recovery, Backups & Standby Guide

This runbook explains how AI JobPilot protects production data at **₹0 cost** using:
- **Primary database:** Neon free PostgreSQL
- **Standby database:** Supabase free PostgreSQL (refreshed nightly from Neon)
- **Encrypted archives:** `age`-encrypted PostgreSQL custom dumps uploaded nightly to a private GitHub repository (`14` daily backups + `1` weekly backup for `8` weeks)

No plaintext database dump is ever uploaded or saved in GitHub Actions artifacts, and GitHub never stores the `age` private key.

---

## 1. One-Time Setup Checklist (Lucky)

Complete these steps once before relying on automated backups and cloud migrations:

### A. Create your private backups repository & token
1. Create a **private** GitHub repository named e.g. `Luckyverma04/ai-jobpilot-backups`, and tick **Add a README file** while creating it. A completely empty repository cannot hold releases, so the upload would fail. The backup also refuses to upload if this repository is not private.
2. Create a **Fine-grained Personal Access Token** (`github.com` → Settings → Developer settings → Personal access tokens → Fine-grained tokens):
   - Repository access: **Only select repositories** → `ai-jobpilot-backups`
   - Repository permissions → **Contents: Read and write** (all other permissions: none)
3. Note the expiry date of the token and set a **calendar reminder one week before it**. When it expires, create a new one the same way and replace the `BACKUP_REPO_TOKEN` secret, otherwise nightly uploads stop.

### B. Generate your `age` encryption key on Windows
1. Open PowerShell and install `age`:
   ```powershell
   winget install FiloSottile.age
   ```
2. Generate a keypair:
   ```powershell
   age-keygen -o "$env:USERPROFILE\jobpilot-backup-key.txt"
   ```
3. Open `jobpilot-backup-key.txt`:
   - Line 2 shows `# public key: age1...` → copy the `age1...` value (`BACKUP_AGE_RECIPIENT`).
   - Line 3 shows `AGE-SECRET-KEY-1...` → **private key**.
4. **Save the private key file in two safe offline/private places** (e.g. a password manager + an encrypted USB or second device). **Never put the private key in GitHub, Vercel, or any repo.**

### C. Create your standby Supabase free database
1. Create a free project in [Supabase](https://supabase.com) (India/nearest region recommended). If Supabase lets you choose the Postgres version, pick the **same major version as your Neon database** (Neon console → your project → Settings shows it). A newer one is fine; an older one is not, and the nightly job will stop with a message asking you to upgrade the Supabase project.
2. Click **Connect** (or Project Settings → Database → Connection string) and copy the **Session pooler** URI, the one on **port 5432** (`postgresql://postgres.<ref>:<password>@aws-...pooler.supabase.com:5432/postgres`).
   - Do **not** use the "Direct connection" string: it only works over IPv6, and GitHub's machines do not have IPv6.
   - The standby must be a Supabase address (`*.supabase.co` / `*.supabase.com`). The backup job refuses any Neon address, and any address that is the same server as production.
   - Use this same Session pooler string in Vercel if you ever switch to the standby.

### D. Configure GitHub Actions Secrets & Variables on `Luckyverma04/ai-jobpilot-saas`
Go to **Repo Settings → Secrets and variables → Actions**:

**Secrets:**
- `PROD_DIRECT_URL` — Neon **direct** Postgres connection string (required for both migrations & backups)
- `STANDBY_DATABASE_URL` — Supabase **Session pooler** connection string (port 5432)
- `BACKUP_REPO_TOKEN` — Fine-grained GitHub token with `Contents: Read and write` on `ai-jobpilot-backups`
- `MAINTENANCE_URL` & `CRON_SECRET` — already set if 31D maintenance is configured; reused automatically to email admin alerts if a nightly backup fails

**Variables:**
- `BACKUP_AGE_RECIPIENT` — Public `age1...` key generated above
- `BACKUP_REPO` — e.g. `Luckyverma04/ai-jobpilot-backups`
- `STANDBY_IS_LIVE` — leave it unset (or `false`). Set it to `true` only during a failover (section 2).

### E. Make every production migration wait for your click
1. On `Luckyverma04/ai-jobpilot-saas` go to **Settings → Environments → New environment**.
2. Name it exactly `production`.
3. Tick **Required reviewers**, add yourself (`Luckyverma04`), and press **Save protection rules**. This is free for public repositories.

From now on **Migrate production** pauses until you press **Review deployments → Approve**. Approve or reject it soon: a waiting migration also holds back the nightly backup, because the two are never allowed to run at the same time.

---

## 2. Emergency Switch to the Standby Database (~5 minutes)

If Neon is unavailable or corrupted and you need the app online immediately:

**Do these two things first**, so the nightly job cannot overwrite the standby while people are using it:

1. Set the repository variable `STANDBY_IS_LIVE` to `true` (**Settings → Secrets and variables → Actions → Variables**).
2. Disable the Nightly backup workflow (**Actions → Nightly backup → ⋯ → Disable workflow**). If a run is already in progress, open it and press **Cancel workflow**.

Then switch the app:

3. **Expect up to 24 hours of data lag (RPO ≤ 24h):** the standby is refreshed nightly at `02:17 IST` (`20:47 UTC`), so signups, edits, or applications created after the last nightly backup are **not** on standby.
4. Open **Vercel → `ai-jobpilot-saas` → Settings → Environment Variables** (`Production`).
5. Copy your existing `DATABASE_URL` and `DIRECT_URL` values somewhere safe, then update **both** to the Supabase **Session pooler** string (port 5432).
6. Go to **Deployments → latest Production deployment → ⋯ → Redeploy**.
7. Wait ~1–2 minutes and verify `/health` and `/ready` both return `200 OK`.

**Switching back to Neon:**

1. Changes made while running on the standby do **not** copy back to Neon by themselves. If people used the app, first dump the standby (`pg_dump --format=custom`) and restore it into Neon. Skip this only if nothing was written on the standby.
2. Set Vercel's `DATABASE_URL` and `DIRECT_URL` back to Neon, **Redeploy**, and check `/health` and `/ready`.
3. Only after that: **Actions → Nightly backup → Enable workflow**.
4. Only after that: set the variable `STANDBY_IS_LIVE` back to `false`.

---

## 3. Decrypting a Backup & Restoring into Neon

Use this when you need to recover Neon from a nightly `.dump.age` archive:

1. Install PostgreSQL client tools matching Neon's server version (on Windows: PostgreSQL installer with `pg_restore`, or WSL2 Ubuntu `postgresql-client`) and `age` (`winget install FiloSottile.age`).
2. Download `jobpilot-backup-YYYY-MM-DD.dump.age` from the **Releases** page of your private `ai-jobpilot-backups` repository.
3. Decrypt using your saved `age` private key file:
   ```powershell
   age -d -i "$env:USERPROFILE\jobpilot-backup-key.txt" -o jobpilot-backup-YYYY-MM-DD.dump jobpilot-backup-YYYY-MM-DD.dump.age
   ```
4. Verify the decrypted dump archive locally before restoring:
   ```powershell
   npm run backup:verify -- --dump=jobpilot-backup-YYYY-MM-DD.dump
   ```
5. Restore into a **staging/fresh Neon branch first** (recommended) or directly into Neon when confirmed:
   ```powershell
   pg_restore --clean --if-exists --no-owner --no-privileges --dbname="<TARGET_DIRECT_URL>" jobpilot-backup-YYYY-MM-DD.dump
   ```
6. Immediately delete the unencrypted `.dump` file from disk once finished (`Remove-Item jobpilot-backup-YYYY-MM-DD.dump`).
7. Verify schema parity against `backend/prisma/schema.prisma`:
   Tell PowerShell which database to check first (replace the placeholder; never save the real value in a file):
   ```powershell
   $env:DATABASE_URL="<TARGET_DIRECT_URL>"
   $env:DIRECT_URL="<TARGET_DIRECT_URL>"
   npx prisma migrate status --schema=backend/prisma/schema.prisma
   ```

---

## 4. Rotating Credentials After Any Suspected Leak

If a database URL, JWT secret, `AI_CONFIG_ENCRYPTION_KEY`, `CRON_SECRET`, `BREVO_API_KEY`, or `BACKUP_REPO_TOKEN` is suspected exposed:

1. Rotate the credential in its provider console (Neon/Supabase password reset, GitHub PAT revoke & recreate, Brevo, Gemini, etc.).
2. Update Vercel Environment Variables and GitHub Actions Secrets, then redeploy.
3. Remember:
   - Rotating `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` signs out all users cleanly.
   - Rotating `AI_CONFIG_ENCRYPTION_KEY` requires re-entering encrypted keys stored in Admin → AI Control Center and reconnecting Gmail ingestion.
   - Keep `ENABLE_AUTO_APPLY` / `ENABLE_BULLMQ_WORKERS` / `ENABLE_LIVE_PAYMENTS` set to `false`.

---

## 5. Local Manual Backup & Verification Commands

- Verify an existing `.dump` file locally (`pg_restore --list` + size check):
  ```bash
  npm run backup:verify -- --dump=backend/storage/backups/<file>.dump
  ```
- Create a verified backup against local Postgres:
  ```bash
  npm run db:backup
  ```
- Restore and verify table counts + schema diff against a **separate scratch** local Postgres DB:
  ```bash
  npm run db:restore-verify -- --dump=backend/storage/backups/<file>.dump --target-url=postgresql://postgres:postgres@127.0.0.1:5432/jobpilot_scratch
  ```
