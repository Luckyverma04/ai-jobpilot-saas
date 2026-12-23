# Free Monitoring & Backup Email Setup Guide

This guide walks through setting up **₹0 external uptime monitoring, privacy-safe error monitoring, and a backup email provider** using only free plans — **one account per provider**, **no credit card required**.

---

## 1. UptimeRobot Free (5-Minute Health Monitoring)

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

---

## 2. Sentry Free (Privacy-Filtered Error Tracking)

AI JobPilot already ships with optional Sentry integration (`@sentry/node` on the backend and lazy-loaded `@sentry/react` on the frontend). **Nothing loads or leaves the server unless the DSN variable is set.** All reports pass through the Phase 31D `scrubEvent` allowlist filter, which removes CVs, emails, tokens, cookies, headers, and query strings.

### One-time setup
1. Create one free **Sentry** account (Developer Free tier, no card required) at <https://sentry.io>.
2. Create a **Node.js / Express** project and copy its **DSN** (`https://...@...ingest.sentry.io/...`).
3. *(Optional)* Create a **React** project in the same Sentry organization if you also want browser UI errors tracked, and copy its DSN.
4. Open **Vercel → `ai-jobpilot-saas` → Settings → Environment Variables** (`Production`):
   - **Backend error tracking (exact variable name):** `SENTRY_DSN` → paste your Node.js DSN.
   - **Frontend browser tracking (optional, exact variable name):** `VITE_SENTRY_DSN` → paste your React DSN.
5. Trigger a **Redeploy** in Vercel so both runtime and Vite build variables take effect.
6. Leave `SENTRY_DSN` and `VITE_SENTRY_DSN` empty anytime you want monitoring completely off.

---

## 3. Second Email Provider (Backup SMTP — Zero Card)

AI JobPilot uses **Brevo API first (`300` emails/day free)** and automatically falls back across **Brevo API → Primary SMTP → Backup SMTP (`SMTP_BACKUP_*`)** for *every* app email (signup verification, password resets, admin alerts, and digests) whenever a provider rejects before accepting (`4xx`/`5xx`, `429` daily limit, or connection failure). Never create duplicate accounts on the same provider — instead, use a **different** free provider as backup.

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

> **Important:** Because Brevo is checked first (`BREVO_API_KEY` + `BREVO_FROM` / `SMTP_FROM`), healthy traffic uses Brevo and only switches to Mailjet when Brevo returns a pre-acceptance error or hits its daily cap. You can monitor combined daily email usage in **Admin → Sources & Billing → Free limits**.
