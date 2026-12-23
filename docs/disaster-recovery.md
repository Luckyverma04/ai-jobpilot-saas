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
1. Create a **private** GitHub repository named e.g. `Luckyverma04/ai-jobpilot-backups` (keep it empty or with a short README).
2. Create a **Fine-grained Personal Access Token** (`github.com` → Settings → Developer settings → Personal access tokens → Fine-grained tokens):
   - Repository access: **Only select repositories** → `ai-jobpilot-backups`
   - Repository permissions → **Contents: Read and write** (all other permissions: none)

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
1. Create a free project in [Supabase](https://supabase.com) (India/nearest region recommended).
2. Open Project Settings → Database → Connection string → **Direct connection / Session pooler** URI (`postgresql://postgres.<ref>:<password>@...`).
   - **Important:** make sure the standby URL points to Supabase (`*.supabase.co` / `*.supabase.com`), never your Neon host. The backup script unconditionally refuses if production and standby share the same host.

### D. Configure GitHub Actions Secrets & Variables on `Luckyverma04/ai-jobpilot-saas`
Go to **Repo Settings → Secrets and variables → Actions**:

**Secrets:**
- `PROD_DIRECT_URL` — Neon **direct** Postgres connection string (required for both migrations & backups)
- `STANDBY_DATABASE_URL` — Supabase free connection string
- `BACKUP_REPO_TOKEN` — Fine-grained GitHub token with `Contents: Read and write` on `ai-jobpilot-backups`
- `MAINTENANCE_URL` & `CRON_SECRET` — already set if 31D maintenance is configured; reused automatically to email admin alerts if a nightly backup fails

**Variables:**
- `BACKUP_AGE_RECIPIENT` — Public `age1...` key generated above
- `BACKUP_REPO` — e.g. `Luckyverma04/ai-jobpilot-backups`

---

## 2. Emergency Switch to the Standby Database (~5 minutes)

If Neon is unavailable or corrupted and you need the app online immediately:

1. **Expect up to 24 hours of data lag (RPO ≤ 24h):** the standby is refreshed nightly at `02:17 IST` (`20:47 UTC`), so signups, edits, or applications created after the last nightly backup are **not** on standby.
2. Open **Vercel → `ai-jobpilot-saas` → Settings → Environment Variables** (`Production`).
3. Copy your existing `DATABASE_URL` and `DIRECT_URL` values somewhere safe, then update **both** `DATABASE_URL` and `DIRECT_URL` to the Supabase standby connection string.
4. Go to **Deployments → latest Production deployment → ⋯ → Redeploy**.
5. Wait ~1–2 minutes and verify `/health` and `/ready` both return `200 OK`.
6. **Before re-enabling writes back to Neon (switching back):**
   - Remember any changes made while running on Supabase standby will not automatically copy back to Neon!
   - Either dump standby (`pg_dump --format=custom`) and restore into Neon first, OR if Neon was only briefly offline and you made no standby writes, simply set Vercel's `DATABASE_URL` and `DIRECT_URL` back to Neon and **Redeploy**.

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
   ```powershell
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
