# AI JobPilot — AI Auto Job Apply SaaS

Production-oriented AI job discovery, matching, screening answer generation, and Playwright auto-apply SaaS platform.

---

## Phase 4 — Job preferences and core database schema

Sign in and open `/preferences` from the sidebar. Enter comma-separated search lists. An empty list leaves that filter unrestricted. Use a three-letter currency code with whole-unit salary amounts. Save changes to persist the selected automation state. ACTIVE is a stored preference only. Phase 4 starts no searches, matching, applications, background tasks or billing operations.

### Protected API

| Method | Path | Behavior |
| --- | --- | --- |
| GET | /api/v1/job-preferences | Return the signed-in user's settings and create missing preference, subscription and usage rows. |
| PUT | /api/v1/job-preferences | Save all or part of the strict shared preference contract. Omitted fields retain their values. Send null to clear a salary bound, currency or defaultResumeId. |
| PATCH | /api/v1/job-preferences/automation-state | Set automationState, submissionMode or both. Other fields are rejected. |

The first request copies explicit profile titles, countries, work arrangement, employment type and salary preferences, plus the user's current default resume when available. Subsequent preference edits are independent of profile and resume-library defaults. Deleting the selected resume clears its preference reference. Missing or foreign resume IDs return 404. Request bodies cannot set userId. The server locks the authenticated account while initializing or updating settings and validates the merged salary range.

Defaults are a 70% threshold, a daily cap of 10, MANUAL scheduling, SEARCH_ONLY submission and STOPPED automation. Other schedule presets are EVERY_6_HOURS, EVERY_12_HOURS and DAILY. Missing account records start with FREE, 25 AI credits, zero daily usage and a reset timestamp at the next UTC midnight. Loading preferences preserves existing balances. No reset scheduler runs in this phase.

### Table conventions

| Scope | Tables | Constraints |
| --- | --- | --- |
| Shared catalog | Company, JobSource, Job | Unique normalized company names, source type and base URL pairs, source and external ID pairs, and global job fingerprints. Use expiry flags to retain historical references. |
| Per account | JobPreference, Subscription, UsageCredit | One row each per user. |
| Per user and job | JobMatch, SavedJob, Application | Unique userId and jobId pairs. Application resume versions must belong to the selected resume and account. |
| Private child records | ApplicationAnswer, AutomationTask, AutomationLog, Notification | Answers reference an application with the same owner. When linking a log to a task, set taskUserId equal to userId. Deleting a task clears both task reference columns and keeps the log owner. |

Every private table has a user foreign key with cascading deletion. Account anonymization explicitly removes private records. Composite foreign keys enforce owner consistency and SQL checks protect scores, credit counters, salary ranges and nullable references. Keep these checks in migration history. Catalog and workflow records are fixtures only in isolated integration tests. No sample listings are seeded in Neon.


## Phase 3 — Private resumes

Run `npm run dev`, sign in and open `/resumes`. Upload a text-based PDF or DOCX. The newest version becomes active and older originals and corrections remain available from the version selector. Uploading a file can send its extracted text to OpenAI when configured. Only upload documents you are authorized to process.

### Storage and parsing configuration

Set these server-only values in `backend/.env`. Both example files list the resume settings. Do not place secrets in the frontend.

- `MAX_RESUME_SIZE_MB` defaults to 5 (1–25). Extraction rejects empty or scanned files and text longer than 100,000 characters. There is no OCR.
- In development, leave all bucket credentials and endpoint blank to use `backend/storage/private/`. Keep this directory outside public web roots. Back it up alongside the database. Local links expire in 60 seconds and require the owner's access token.
- Production requires a private bucket with public access blocked. Set `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. Use the bucket region for AWS. For compatible providers, set `S3_ENDPOINT` to an HTTPS endpoint and `S3_FORCE_PATH_STYLE` to true if required. Limit access to get, put and delete objects. Treat signed URLs as secrets until they expire after 60 seconds. If bucket versioning is enabled, configure retention for noncurrent objects. Changing providers does not migrate existing files.
- Set `OPENAI_API_KEY` and optionally `OPENAI_MODEL` (default `gpt-4o-mini`). Restart the backend after changing configuration. Without a key, uploads remain available with FAILED status. Enter corrections manually or re-parse after configuration. No sample data is substituted.
- The parser requests strict structured JSON and checks values against source text. Review associations and dates before syncing. A successful re-parse replaces the selected version's corrections. Failure retains previously saved data.

### Authenticated endpoints under /api/v1/resumes

| Method | Relative path | Operation |
| --- | --- | --- |
| GET | /limits | Upload size cap in MB |
| GET | / | List active metadata and version counts |
| POST | / | Multipart file, title, optional targetRole and isDefault (true or false) |
| GET | /:resumeId | Version history, extracted text and structured data |
| POST | /:resumeId/versions | Add a multipart file |
| PATCH | /:resumeId/default | Make this the only default for the current user |
| DELETE | /:resumeId | Permanently remove originals, versions and parsed records |
| GET | /:resumeId/versions/:versionId/download-url | Get a temporary S3 or authenticated local link |
| GET | /:resumeId/versions/:versionId/download | Redeem the signed local link |
| PUT | /:resumeId/versions/:versionId/parsed-data | Save structuredData using the shared resume schema |
| POST | /:resumeId/versions/:versionId/reparse | Parse the stored text again |
| POST | /:resumeId/versions/:versionId/apply-to-profile | Apply saved sections with explicit confirmation in the UI |

Sync accepts a sections array containing basics, skills, education or experience and an optional overwrite flag (default false). Login email and work authorization are never changed. Exact start dates (YYYY-MM-DD) and explicit current status or an end date are needed for dated profile entries. The response counts applied and skipped updates. Projects and certifications remain in resume history.

Tests use generated documents, temporary PostgreSQL and a mocked OpenAI response. They require no external bucket or model credentials.


## Phase 2 — Authentication and professional profiles

Use Node 24 and npm 11.21.3. Older npm releases may ignore workspace overrides. After setup, open /signup to create an account or /login to sign in. The dashboard, /profile and /settings require a session. The public /verify-email and /reset-password pages accept a private token in the link fragment. /forgot-password always displays the same confirmation for valid email addresses.

### API under /api/v1

| Method | Path | Purpose |
| --- | --- | --- |
| POST | /auth/signup | Send fullName, email and password. Creates a profile and sends verification mail. |
| POST | /auth/login | Send email and password. Returns an access token and user. |
| POST | /auth/refresh | Rotate the HttpOnly refresh cookie. Replaying a used token revokes its session family. |
| POST | /auth/logout | Revoke the current family and clear the cookie. |
| GET | /auth/me | Get the authenticated account. |
| POST | /auth/verify-email | Submit a single-use token within 24 hours. |
| POST | /auth/forgot-password | Request a reset link by email. |
| POST | /auth/reset-password | Send token and password within 30 minutes. Revokes all sessions. |
| GET, PUT | /profile | Read the complete profile or update personal details and preferences. Account email is read-only. |
| GET, POST | /profile/{collection} | List or create entries for skills, education or experience. |
| GET, PUT, DELETE | /profile/{collection}/{id} | Read, edit or remove an owned entry. Use YYYY-MM-DD dates. |
| PATCH | /profile/password | Send currentPassword and newPassword. Signs out all sessions. |
| DELETE | /profile/account | Remove profile records and tokens, anonymize and disable the account. |

Use Authorization Bearer with the access token for /auth/me and all /profile routes. The browser keeps the access token in memory. Refresh cookies are SameSite Strict and Secure on HTTPS. Serve the API under /api/v1 on the same site. Never include userId in form data. See packages/shared/src/phase2.ts for exact fields.

### Authentication configuration

Set JWT_ACCESS_SECRET and JWT_REFRESH_SECRET to distinct random values of at least 32 characters in backend/.env. Use a secret manager for deployment. JWT_ACCESS_EXPIRES_IN defaults to 15m and JWT_REFRESH_EXPIRES_IN defaults to 7d. Use integer durations with s, m, h or d. Set APP_BASE_URL to the frontend origin without a trailing slash and include that origin in CORS_ORIGIN.

Set SMTP_HOST, SMTP_PORT (default 587), SMTP_FROM and optional paired SMTP_USER and SMTP_PASS. Production requires SMTP, HTTPS and DATABASE_URL. For local development without SMTP the server prints a single-use loopback preview address valid for five minutes. Open it directly on the development machine and copy the displayed private link into the browser. Use this mode only on a trusted single-user machine. Never share the preview address. No email is sent in this mode.

Backend integration tests apply both migrations to a temporary in-memory PGlite instance on loopback. They do not use Neon. The root dependency overrides pin patched deepmerge-ts and effect for Prisma 6 configuration. Review those pins on Prisma updates.

## Phase 1 — Project Foundation

Phase 1 establishes the monorepo, shared contracts, Express REST API, Prisma + Neon PostgreSQL configuration, health endpoint, and React + Tailwind + shadcn/ui dashboard shell.

### What Was Implemented in Phase 1
- **Monorepo (`package.json`)**: npm workspaces connecting `packages/shared`, `backend`, and `frontend`.
- **Shared Contracts (`packages/shared`)**: Core enums (`ApplicationStatus`, `AutomationMode`, `JobSourcePlatform`, `WorkMode`, `EmploymentType`, `PlanTier`) and API envelope/health types.
- **Backend (`backend/`)**:
  - Express + TypeScript (`src/app.ts`, `src/server.ts`)
  - Security & observability middleware (`helmet`, `cors`, `requestIdMiddleware`, `pino`, `errorHandler`, `notFoundHandler`)
  - Zod environment validation (`src/config/env.ts`)
  - Prisma ORM schema (`prisma/schema.prisma`) configured for Neon PostgreSQL (`DATABASE_URL` + `DIRECT_URL`) with baseline `User` and `UserProfile` models
  - Health endpoint (`GET /api/v1/health` and `GET /api/health`) verifying API uptime and PostgreSQL connectivity
- **Frontend (`frontend/`)**:
  - React + Vite + TypeScript + Tailwind CSS + shadcn/ui base components
  - React Router + TanStack Query live health polling
  - Responsive `AppShell` and `DashboardPage`

---

## Prerequisites
- **Node.js** 20.19+ or 22.12+ (verified on v24.12.0)
- **npm** 11.21.3 for dependency installation
- **Neon PostgreSQL** account (https://neon.tech) — or local PostgreSQL via `docker-compose.yml`

---

## Setup & Running Locally

### 1. Install Dependencies
```powershell
npx --yes npm@11.21.3 ci
```

### 2. Configure Environment Variables
Only for a fresh checkout without existing .env files, run the following commands.
```powershell
Copy-Item backend\.env.example backend\.env
Copy-Item frontend\.env.example frontend\.env
# Generate independent signing keys once for a new local environment.
node -e "const fs=require('fs'),p='backend/.env';fs.writeFileSync(p,fs.readFileSync(p,'utf8').replace(/^JWT_(ACCESS|REFRESH)_SECRET=$/gm, key=>key+require('crypto').randomBytes(48).toString('hex')))"
```

Edit `backend\.env` and add your Neon PostgreSQL connection strings when ready:
```env
DATABASE_URL=postgresql://USER:PASSWORD@ep-xxxx-pooler.REGION.aws.neon.tech/neondb?sslmode=require
DIRECT_URL=postgresql://USER:PASSWORD@ep-xxxx.REGION.aws.neon.tech/neondb?sslmode=require
```

> **Note:** In development mode, if `DATABASE_URL` is not set yet, the API server still starts cleanly and `/api/v1/health` reports `database.status = "unconfigured"`. In `production`, `DATABASE_URL` is strictly required.

### 3. Generate Prisma Client & Run Migrations (Once `DATABASE_URL` is set)
```powershell
npm run prisma:generate
npm exec --workspace=@jobpilot/backend -- prisma migrate deploy
```

### 4. Start Backend & Frontend
```powershell
npm run dev
```
- Backend API: `http://localhost:4000` (`http://localhost:4000/api/v1/health`)
- Frontend Web: `http://localhost:5173`

Or run individually:
```powershell
npm run dev:backend
npm run dev:frontend
```

---

## Phase 1 API Contract

### `GET /api/v1/health` (also aliased at `GET /api/health`)

Response (`200 OK` when `ok` or `degraded/unconfigured`, `503 Service Unavailable` if configured DB fails):
```json
{
  "success": true,
  "data": {
    "status": "ok",
    "service": "AI JobPilot API",
    "version": "0.1.0",
    "environment": "development",
    "uptimeSeconds": 4,
    "timestamp": "2026-12-14T10:35:00.000Z",
    "checks": {
      "api": {
        "status": "up",
        "message": "Express API server is responding"
      },
      "database": {
        "status": "up",
        "latencyMs": 18,
        "message": "Connected to PostgreSQL via Prisma"
      }
    }
  },
  "meta": {
    "requestId": "uuid",
    "timestamp": "2026-12-14T10:35:00.000Z"
  }
}
```

---

## Verification & Testing

```powershell
# Type-check all workspaces
npm run typecheck

# Build shared, backend, and frontend
npm run build

# Run backend & frontend test suites
npm run test
```

---

## Troubleshooting

- **`Invalid environment configuration: DATABASE_URL...`**: Ensure `DATABASE_URL` starts with `postgresql://` or `postgres://`, or leave it blank in `development` until you collect your Neon URL.
- **`database.status = "unconfigured"` on Dashboard**: Add `DATABASE_URL` and `DIRECT_URL` to `backend\.env`, run `npm run prisma:migrate`, and restart `npm run dev`.
- **Frontend shows `Health unavailable`**: Confirm the Express server is running on port `4000` and `frontend/vite.config.ts` proxy targets `http://localhost:4000`.
- **Prisma Client missing**: Run `npm run prisma:generate`.

## Multi-User Isolation Contract

Apply these rules to every module in Phases 2–12.

- Resolve the actor from verified server identity. Reject missing, suspended or soft-deleted users. Never accept ownership or roles from request bodies or headers. Normalize email before lookup and insertion.
- Scope every read, join, count, export, update and delete by userId in the query itself (User uses id). Set userId on creation from the actor. Never allow reassignment through input. Include userId in tenant-specific unique keys, indexes and composite foreign keys. UserProfile.userId already has a unique index. Hard deletion cascades to the profile.
- Use assertOwnership(actorId, record) as a second check before use. Missing and foreign resources both return 404. An admin role grants no implicit bypass.
- Only the normalized public jobs catalog is shared. Profiles, matches, answers, applications, credits, logs and notifications are private. Namespace caches by userId and clear client caches on account changes.
- Derive private file keys under the owner's prefix. Verify scoped metadata before reads, writes, deletion or issuing short-lived signed URLs.
- Enqueue server-derived userId and resource IDs. Recheck account state and scoped ownership on every execution and retry. Scope locks, quotas, deduplication and queue controls by userId. Keep secrets and personal content out of logs.
- Test with two users. Verify foreign reads, mutations, file access and queued work fail without disclosure or side effects.
