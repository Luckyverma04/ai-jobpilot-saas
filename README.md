# AI JobPilot — Career Workspace, Multi-Provider AI & Interview Copilot

Production-oriented SaaS career platform built with **Node.js, Express, TypeScript, Prisma, PostgreSQL (Neon), Redis/BullMQ, React, Vite, Tailwind CSS, Zod, Docker, and Vercel Serverless**. It combines **grounded resume intelligence, India & global job discovery, deterministic + AI-reviewed matching, multi-provider AI failover with hard cost budgets, live credit metering, an Admin AI Control Center, and an integrated Interview Copilot**.

> See [docs/deployment.md](docs/deployment.md), [docs/interview-run-1.md](docs/interview-run-1.md), and [docs/interview-run-2.md](docs/interview-run-2.md) for release runbooks, provider compliance matrices, and interview release checks.

---

## Screenshots & UI Showcase

### Sign-In & Dark-Theme Dashboard
| Sign-In Workspace | Dark Slate Dashboard & Pipeline Analytics |
| :---: | :---: |
| ![AI JobPilot Sign-In](docs/images/login.jpg) | ![AI JobPilot Dark Dashboard](docs/images/dashboard-dark.png) |

### Live Usage Meter, Job Discovery & Slide-Over Filters
| Plan & ChatGPT-Style Live Usage Meter | India & Global Job Discovery | Slide-Over Search & Filter Drawer |
| :---: | :---: | :---: |
| ![Dashboard Live Usage Meter](docs/images/dashboard-usage-meter.jpg) | ![Job Discovery Workspace](docs/images/job-discovery.jpg) | ![Job Filters Drawer](docs/images/job-filters-drawer.png) |

### Interview Copilot & Professional Profile
| Interview Copilot Studio | Interactive Mock Interview | Professional Profile |
| :---: | :---: | :---: |
| ![Interview Copilot Studio](docs/images/interview-studio.jpg) | ![Interactive AI Mock Interview](docs/images/interview-mock.jpg) | ![Professional Profile](docs/images/profile.jpg) |

---

## Platform Capabilities Added Beyond Phase 12

### 1. Multi-Provider AI Routing, Failover & Cost Control
- **Configurable priority order** (`AI_PROVIDER_PRIORITY` in `backend/src/modules/ai/provider.ts` & `catalog.ts`):
  1. `gemini` (Google Gemini, free-tier RPD tracked in `America/Los_Angeles` with key-pool support)
  2. `groq` (Llama / OSS models)
  3. `openrouter` (restricted by default to approved `:free` models)
  4. `mistral`
  5. `deepseek` *(paid, requires `ENABLE_PAID_AI_PROVIDERS=true` + admin opt-in)*
  6. `together` *(paid, opt-in)*
  7. `openai` *(paid, opt-in)*
  8. `ollama` *(optional local loopback inference)*
  9. Deterministic local fallback (zero external calls, zero user credit deduction)
- **Resilience controls**: Provider cooldowns and circuit breakers, `Retry-After` handling, bounded retries with jitter, strict Zod JSON validation, grounded evidence verification, and atomic global budget reservations (`AiProviderUsage`) shared across `FREE` and `PREMIUM` pools before issuing external requests.

### 2. Admin AI Control Center, Gemini API Key Pool & Footprint Analytics
- **Encrypted Credential Storage**: Protected by `requireAuth`, `requireAdmin`, and recent-authentication/password confirmation. Secrets are encrypted at rest with **AES-256-GCM** using `AI_CONFIG_ENCRYPTION_KEY`, masked on read, and validated without burning generation quota.
- **Gemini API Key Pool & Email Alerts** (`backend/src/modules/ai/geminiPool.ts`):
  - Multi-key rotation priority, per-key `dailyLimit`, `ping`/`reset` controls, and test alert triggers via `/api/v1/admin/ai/gemini-keys*`.
  - Cooldown-deduplicated **instant admin 429/exhaustion alerts**, **daily rotation reminders**, and **user capacity notices** (`GeminiQuotaNoticeLog`) with strict raw-key redaction in logs and templates.
- **Admin Footprint & System Health**: Aggregated workspace activity charts, device/window/email filters (`/api/v1/admin/activity`), provider telemetry (`/api/v1/admin/ai/overview`), and system/billing snapshots (`/api/v1/admin/system-analytics`).

### 3. Provider-Independent Credits, Plan Entitlements & Live Usage Meter
- **Server-enforced tier entitlements** (`FREE`, `PRO`, `SCALE`, configurable in Admin via `planAllowances`) covering daily quick searches (`3 / 20 / 50`), daily match runs (`3 / 15 / 30`), jobs per run (`30 / 200 / 500`), resume slots (`1 / 5 / 15`), saved jobs (`20 / 200 / unlimited`), advanced analytics, and monthly AI credits (`3 / 100 / 300`). Draft INR pricing (`₹199` PRO / `₹499` SCALE) and payment gateways remain test-only while `ENABLE_LIVE_PAYMENTS=false`.
- **Fair credit ledger** (`backend/src/modules/billing/ledger.ts`): Discovery, deterministic matching, basic extraction, failed AI calls, and deterministic fallbacks charge **0 credits**; only validated successful AI generations debit idempotently (`UsageCredit` + `AiOperationLedger` + `BillingEvent`).
- **Live Usage Meter** (`GET /api/v1/billing/usage-meter`): Real-time dashboard widget showing remaining AI credits, bonus balance, daily searches, match runs, saved jobs, resume slots, and reset timestamps.

### 4. Expanded Job Discovery — India & Worldwide
- **Verified ATS & Public Boards**: Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Recruitee, Himalayas, Arbeitnow, Jobicy, RemoteOK, We Work Remotely, HN Who Is Hiring, The Muse, Remotive (compliance-gated), `PUBLIC_FEED`, and private JD imports.
- **India & Aggregator Connectors**: Jooble India (`JOOBLE_IN_API_KEY`), JSearch via OpenWebNinja (`OPENWEBNINJA_API_KEY`) or RapidAPI (`JSEARCH_API_KEY`) with strict daily/monthly budgets, Adzuna India (`ADZUNA_APP_ID` / `ADZUNA_APP_KEY`), and Careerjet India (`CAREERJET_API_KEY`), all enforcing SSRF/DNS checks, transaction-safe upserts, and source health tracking.

### 5. Interview Copilot & RAG Studio (`/interview`)
- **Feature-gated module** (`ENABLE_INTERVIEW_PREP`, `ENABLE_INTERVIEW_AI`, `ENABLE_INTERVIEW_RAG`, `ENABLE_INTERVIEW_VOICE`, `ENABLE_INTERVIEW_CODING`) nested cleanly inside the sidebar with slide-over navigation drawers:
  - **Overview & Resume Intelligence** (`/interview`): Extracts categorized skills and project evidence with user-owned corrections separate from raw resume data.
  - **Question Bank & Job Prep** (`/interview/questions`, `/interview/jobs/:jobId`): Grounded deterministic + batched AI questions and job skill-gap readiness reports.
  - **Project Deep-Dive, Coding, System Design & Companies** (`/interview/projects`, `/interview/coding`, `/interview/system-design`, `/interview/companies`).
  - **Knowledge Library (RAG)** (`/interview/library`): Document & chunk indexing with tenant isolation and opt-in admin-shared resources.
  - **Mock Interviews, Study Plan & Readiness Analytics** (`/interview/mock`, `/interview/roadmap`, `/interview/analytics`, `/interview/history`): Turn-by-turn mock sessions with pause/resume state, answer evaluation rubrics, study task roadmaps, per-user concurrency leases (`InterviewOperation`), and `GET /api/v1/interview/analytics`.

### 6. Vercel Serverless Consolidation & Schema-Lag Resilience
- **Dual Deployment Support**: Runs as a traditional Express/Docker server (`backend/src/server.ts`) or Vercel Serverless function (`vercel.json` + `api/index.mjs` exporting `createApp()`), serving `/api/*`, `/ready`, `/health`, and the built Vite SPA (`frontend/dist`).
- **Transaction-Safe Schema-Lag Handling**:
  - `getConfiguredPlanAllowances()` in [ledger.ts](backend/src/modules/billing/ledger.ts) uses an explicit minimal `select: { planAllowances: true }` plus PostgreSQL `SAVEPOINT` / `ROLLBACK TO SAVEPOINT` protection inside `db().$transaction` so pending optional `AiGlobalSettings` migrations never trigger `25P02` aborted-transaction errors on `/api/v1/job-preferences`, `/api/v1/billing/usage-meter`, `/api/v1/interview/analytics`, or `/api/v1/analytics/dashboard`.
  - Scoped `select` projections and `P2021`/`P2022` fallbacks also protect runtime AI loading (`provider.ts`), Gemini pool overviews (`geminiPool.ts`), Admin Control Center (`controlCenter.ts`), and analytics/interview parsers (`analytics.service.ts`, `controls.ts`, `progress.ts`), verified in `backend/tests/schema-lag-regression.test.ts`.

---

## Architecture Reference (Phases 1–12)

## Phase 10 — Dashboard and notifications

Open `/dashboard` (also the signed-in home page). The dashboard refreshes every 30 seconds while visible. The header bell checks for notifications every 20 seconds and refreshes when opened. All endpoints require a bearer session. The server uses the authenticated account for every personal query.

| Method and path | Behavior |
| --- | --- |
| GET /api/v1/analytics/dashboard?rangeDays=30 | Account KPIs, current status breakdown, UTC activity, eight most frequent missing skills, five latest updated applications and eight latest automation logs |
| GET /api/v1/notifications | Newest first. Optional page (default 1), limit (default 10, maximum 50), unreadOnly (true or false). unreadCount always covers the account |
| PATCH /api/v1/notifications/:notificationId/read | Mark an owned notification read |
| POST /api/v1/notifications/read-all | Mark all your unread items read |
| DELETE /api/v1/notifications/:notificationId | Remove one owned notification |

The 7, 30 or 90 day selector controls the daily series through today in UTC. Zero days represent no recorded events. A match counts on its original creation date. Submission uses appliedAt, including manually tracked submissions. Current pipeline stages are mutually exclusive. Interview rate is the share of submitted applications currently in INTERVIEW. Past stages are not inferred. Totals and gaps use all retained personal records. Each missing skill counts once per job, ignoring case and surrounding spaces. The active catalog count is shared across accounts. Onboarding uses catalog availability because job sources are shared.

After a successful workflow, the API or worker attempts an in-app notification for newly strong matches (80 or higher), manual action, submission or terminal worker failure. Cached matches and intermediate retries produce no duplicate alerts. Delivery is best effort. A failed notification insert does not undo the workflow.

## Phases 11 and 12 — Billing sandbox and deployment readiness

Open **Billing & credits** at `/billing` for the plan comparison, available AI credits, today's usage and 20 most recent account events. Prices are illustrative. No card is collected, no payment is made, and this release has no checkout or payment webhook. Production always rejects test changes. Keep test databases separate from production.

| Plan | Illustrative monthly USD | Monthly AI credits | Daily application ceiling |
| --- | ---: | ---: | ---: |
| FREE | 0 | 25 | 10 |
| PRO | 19 | 250 | 30 |
| SCALE | 49 | 1,000 | 75 |

Set `ENABLE_BILLING_SANDBOX=true` only in a development API environment with a disposable or dedicated test database and restart it to enable the confirmation controls. It defaults to false. Test changes persist. All endpoints use the signed-in account. A plan change adjusts the remaining allowance by subtracting monthly usage from the new allocation with a floor of zero. A previous default daily cap follows the plan ceiling. Lower custom caps remain subject to the new ceiling. Downgrade does not erase past submissions.

| Authenticated endpoint | Behavior |
| --- | --- |
| GET /api/v1/billing/overview | Subscription, effective quotas, plans, sandbox availability and recent credit history |
| POST /api/v1/billing/change-plan | Sandbox only, send planCode FREE, PRO or SCALE |
| POST /api/v1/billing/credits/topup | Sandbox only, send amount 1–1000 and optionally a short reason. Avoid personal or secret information in the reason |
| POST /api/v1/billing/quota/reset-daily | Sandbox only, send an empty object. Reset usage through the next UTC midnight |

The first ledger access carries forward existing balances. UTC monthly renewal replaces unused monthly credits on first use after the boundary. Bonus credits roll over and are spent after the monthly allowance. The service serializes plan changes, resets, grants and metered AI debits by account. The existing AI pricing rules for matching and draft generation still apply. Daily usage counts confirmed browser submissions.

See [Deployment and verification](docs/deployment.md) for environment requirements, Node and Render service setup, migrations, health probes, production restrictions and release checks.

## Phase 9 — Optional Redis and BullMQ workers

Direct sync, scoring, draft generation and browser routes work without Redis. Open **Automation** to see Redis health, worker availability, your queue counts and recent runs. Set automation to ACTIVE to queue work. The quick actions sync all active sources or match recent jobs. Scoring and draft generation use the same credit rules as direct calls.

### Setup

1. Use a dedicated Redis 7 instance with persistence and a noeviction policy. For a local container with Docker installed run `docker run --name jobpilot-redis -p 127.0.0.1:6379:6379 -v jobpilot-redis:/data -d redis:7-alpine redis-server --appendonly yes --maxmemory-policy noeviction`.
2. Configure the backend environment. `REDIS_URL` accepts redis:// or rediss:// and takes precedence over `REDIS_HOST` (127.0.0.1), `REDIS_PORT` (6379) and `REDIS_PASSWORD` (empty by default). `REDIS_TLS=true` forces TLS. Use private credentials and TLS for remote Redis. The API and workers must share the same Redis database, NODE_ENV, PostgreSQL database, app secrets and private file storage. Install Chromium on each browser worker host.
3. For combined development set `ENABLE_BULLMQ_WORKERS=true` in backend/.env and run `npm run dev` from the root. To separate consumers leave this false on the API and set it true only in the worker environment. From the root build shared contracts with `npm run build -w packages/shared`, then run `npm run worker:dev -w backend`. For compiled workers run `npm run build` then `npm run worker:start -w backend`. Inside backend the commands are `npm run worker:dev` and `npm run worker:start`.
4. Check /automation. The API stays available if Redis is down. Enqueue returns 503 QUEUE_OFFLINE when unreachable. With Redis online the API can accept work before consumers start. The UI waits for a worker heartbeat. Offline workers retry connection every six seconds. Heartbeats expire after 18 seconds. SIGINT and SIGTERM drain consumers before disconnecting the database.

### Authenticated endpoints under /api/v1/automation

| Method and path | Input or result |
| --- | --- |
| GET /queue-status | Redis and worker health, personal counts from PostgreSQL by queue, active and recent tasks with logs |
| POST /enqueue/job-sync | Optional sourceId. Omit to sync the active shared catalog |
| POST /enqueue/matching | Optional jobIds, resumeId, minScore, limit, forceRecalculate |
| POST /enqueue/application-prep | jobId and optional resumeId, tone, customQuestions, regenerate |
| POST /enqueue/browser-run | applicationId and optional modeOverride. Approval remains an explicit action in Applications |

Successful enqueue returns 202 with queue, taskId, jobId and deduplicated. Redis carries only the task and account identifiers. Parameters remain on the owner-scoped database task. A user lock and request hash reuse an outstanding task for equivalent input. The task ID is the BullMQ job ID. A new request after completion can start a new run. Counts reflect stored task history, with manual intervention counted under PAUSED. Queue names are job-sync, job-matching, application-prep and browser-automation. Each worker process handles one sync, two matches, two drafts and one browser run concurrently.

Workers check account ownership and automation state on delivery. Paused or stopped tasks require a new request. Browser runs preserve the scheduled mode and draft revision, recheck policy and daily quota, and stop on manual intervention. Browser execution is never automatically repeated after a potentially irreversible action. Transient sync, matching and preparation failures get up to three attempts with 6 and 12 second delays. Interrupted running tasks require verification. For Redis integration tests use a disposable, empty loopback instance with `QUEUE_TEST_PORT` set to its port and run `npm run test -w backend -- queues.test.ts`. Ordinary tests need no Redis server.

## Phases 7 and 8 — Application drafts and browser runs

From Job Discovery or Job Matches choose **Prepare Application**. Pick a tone and resume, add custom questions one per line and prepare the package. The tracker at `/applications` opens an existing package for the same user and job. Regenerating replaces edited text and answers. Changing the attached resume alone preserves the text for manual revision. Save changes before starting a browser run.

### Upgrade Pack 1

On Jobs, use **Add Popular Tech Boards** to register and sync GitLab, JumpCloud, Linear and Freshworks. Public boards and their postings are shared. The starter selection belongs to your account. SmartRecruiters supplies summary fields, so read the original posting for full requirements. Workable takes a company slug. Remotive and Arbeitnow need only a display name. Adzuna India needs both `ADZUNA_APP_ID` and `ADZUNA_APP_KEY`. Arbeitnow and Adzuna retain listings for seven days after they leave the first page. Confirm availability before applying.

For private listings, paste the description and a public HTTPS application link under **Import a private job description**. The server does not fetch the page. Identical imports reuse the same job within your account. Review the text before requesting a match.

Set backend `AI_PROVIDER` to `auto`, `openai`, `gemini`, `groq`, `ollama` or `deterministic`. Auto selects the first configured provider in that order. Errors and unsupported claims fall back locally. A failed request never forwards personal data to another vendor. Set `GEMINI_API_KEY` and override the legacy default with `GEMINI_MODEL=gemini-3.6-flash` per [Google’s lifecycle table](https://ai.google.dev/gemini-api/docs/deprecations). Groq uses `GROQ_API_KEY` and defaults to `GROQ_MODEL=llama-3.3-70b-versatile`. Provider pricing and availability depend on your account. Restart the API and workers after configuration changes.

Set backend `ADMIN_EMAILS` to comma-separated addresses. Verify the account email and sign in again to open **Admin**. Plan grants reset daily overrides and retain spent allowance and bonus credits. Setting a balance replaces the available monthly amount and treats any excess as bonus. Suspension ends active sessions. Access changes append a protected audit event and an in-app notification in the same transaction.

The generator prioritizes profile experience, parsed resume projects and skills relevant to the posting. It uses the selected active resume version, preference default or account default. OpenAI, Gemini, Groq or local Ollama (`OLLAMA_BASE_URL`, `OLLAMA_MODEL`) can select verified evidence indices and a template opening. The model receives job text and candidate highlights, which may include personal information. Do not configure a remote provider unless this is appropriate. The server assembles text from the selected facts. Accepted OpenAI and Ollama drafts cost one JobPilot credit. Gemini and Groq drafts use no JobPilot credits. Unavailable models, invalid output, missing keys or exhausted credits use free templates. Unknown screening answers remain blank for the applicant. Verify all content and files before use.

### Browser setup

From the backend directory after installing dependencies run `npx playwright install chromium`. Provide sandbox support and a persistent private writable directory at `backend/storage/private/screenshots`. Use an isolated runtime with restricted outbound networking. Chromium runs headless with a new context per application. Hosted Greenhouse, Lever and Ashby forms use specific mappings. For generic employer sites configure `ATS_ALLOWED_HOSTS` in the API environment as comma-separated exact trusted hostnames, without schemes or paths. Restart the API after changes. Check the employer and URL before running. Only use sites where automation is permitted. Filling exposes data to the page. External scripts, multi-step forms, custom controls, separate upload services or redirects may require manual completion.

In `/automation` select ACTIVE and the permitted mode. STOPPED, PAUSED and SEARCH_ONLY block runs. A run may use a less permissive mode. FILL_ONLY fills, captures a private preview and closes the browser. REVIEW_BEFORE_SUBMIT pauses for approval, then reloads and checks the form fingerprint before a single submit attempt. AUTO_SUBMIT permits real submission on a user-triggered run. A challenge, login, ambiguous required field, missing browser or failed verification stops execution. Screenshots are best effort when the browser is available. Review the employer site directly after uncertain results to avoid duplicates. Confirmed browser submissions count toward the daily limit, reset on first use after UTC midnight. Manually tracking a status does not submit a form.

Direct browser runs execute in-process during the request. No scheduler, Redis or BullMQ is required. Allow time for the browser request at your reverse proxy. If the process exits during a run, verify the employer result before reconciling an in-progress record. The local fixture tests intercept the browser network and require no employer account.

### Authenticated API

Paths below are relative to `/api/v1`. All private records use the authenticated account.

| Method and path | Behavior |
| --- | --- |
| GET /applications | Filter by status or search, page, limit, sort (UPDATED, NEWEST, OLDEST), with status counts |
| POST /applications/generate | jobId, optional resumeId, tone, customQuestions, regenerate |
| GET /applications/:id | Draft, answers, resume, confirmation and execution timeline |
| PUT /applications/:id | Edit coverLetter, tailoredSummary, resumeId and answers. Edits invalidate review. |
| PATCH /applications/:id/status | Manually track SAVED, SUBMITTED, INTERVIEW, REJECTED or OFFER |
| DELETE /applications/:id | Remove a non-submitted draft and its preview |
| POST /applications/:id/automate | Start one run with optional modeOverride |
| POST /applications/:id/approve-submit | Approve the pending review. Send an empty object. |
| GET /applications/:id/screenshot | Use the signed screenshotUrl from detail with bearer authentication within 60 seconds. Refresh detail for a new URL. |
| GET /automation/logs | Paginated tasks with logs, mode, state and daily usage |
| PATCH /job-preferences/automation-state | Change automationState or submissionMode |

## Phase 6 — Job matching

Sync public jobs in `/jobs`, add your skills in `/profile`, then open **Job Matches** at `/matches` (also `/matching`). Choose a resume or use your preference default, falling back to the account default. Only the active version is considered. Edited parsed content supersedes raw text. Refresh compares the ten most recent active listings and reuses unchanged results. Force recalculation retries model review. Scores reflect the last run for each job. Refresh after changing your profile, preferences or resume.

All endpoints require authentication under `/api/v1/matches`. The session determines ownership.

| Method and path | Behavior |
| --- | --- |
| GET / | Feed with page, limit, minScore, recommendation, remoteOnly, savedOnly, search and sort (SCORE_DESC, NEWEST, SALARY_DESC). The default minimum comes from job preferences. |
| GET /summary | Counts, average and last computation across all active scored jobs, independent of filters. |
| GET /:jobId | Score breakdown with posting and bookmark status. |
| POST /score | Optional jobIds (up to 25), resumeId, limit (1–25), minScore and forceRecalculate. The minimum affects the returned aboveMinimum count. Lower scores remain available by lowering the feed threshold. |
| DELETE /:jobId | Removes your score. A later run can score the job again. |

Skills account for 55 points, title 20, stated experience 10, location and work mode 10, and comparable salary 5. Skill coverage uses the percentage of distinct posting skills and recognized requirements found in the profile or resume. A gap means evidence was absent. Text matching can miss synonyms or context. When skill targets exist, unknown alignment factors drop out of the denominator. Without skill targets the maximum is 45. False alignment flags include unknowns, which the explanation identifies. Strong starts at 80, good at 65, partial at 45, and lower scores are low.

No key is required. Set `ENABLE_MATCH_AI=false` in the backend environment to disable review. Auto mode checks Gemini and Groq after OpenAI and before Ollama. Otherwise `OPENAI_API_KEY` with `OPENAI_MODEL` (default gpt-4o-mini) takes priority over optional local `OLLAMA_BASE_URL=http://localhost:11434` and `OLLAMA_MODEL` (default llama3.2, install locally first). Restart the API after changes.

Only job titles, batch indices and posting-derived matched and missing labels are submitted for review. The model prioritizes a strength and gap. Exact membership checks reject invented labels. Scores and bands always follow the rules above. Each accepted OpenAI review uses one account credit. Local reviews, cache hits and deterministic results are free. No available credit, unavailable providers or invalid responses leave the rule-based result in place.

## Phase 5 — Job discovery

Open `/jobs`, choose **Sources & health**, and register an employer's public board. For ATS boards use the employer's actual company name and the board identifier. The name is used when the API supplies no company name. Use **Sync now** and switch to **Job feed**. No listings are seeded. Bookmarks and preference filters are private. Sources, source management and postings are shared by authenticated accounts. Only register public, trusted URLs. Do not submit API keys, private or signed URLs.

### Public sources

- [Greenhouse](https://developers.greenhouse.io/job-board.html) uses the board token and requests job content. The public posting URL serves as the application link.
- [Lever](https://github.com/lever/postings-api) uses the site slug on the global API. Requests use JSON with skip and limit pagination.
- [Ashby](https://developers.ashbyhq.com/docs/public-job-posting-api) uses the board name, requests compensation and skips unlisted postings.
- PUBLIC_FEED accepts an HTTPS JSON endpoint returning a complete array or a strict object with one `jobs` array. Each entry requires nonempty string fields `externalId`, `title`, `companyName`, `description`, `jobUrl` and `applyUrl`. Optional fields are `location`, `remote` (boolean), `employmentType`, `experienceLevel`, `salaryMin`, `salaryMax` (nonnegative whole units), `salaryCurrency` (three uppercase letters), `skills`, `requirements` (string arrays) and `postedAt` (ISO timestamp with zone). Use shared enum values. Reject extra fields, partial pages, invalid URLs or malformed entries. An empty array represents a complete empty board and expires its active jobs.

### API under /api/v1

All routes require a verified bearer session.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /job-sources | Shared source health, last sync attempt, error and active listing count |
| POST | /job-sources | Register name, type, optional isActive and either boardIdentifier or baseUrl |
| PATCH | /job-sources/:sourceId | Edit metadata or pause/resume ingestion. Register another source for a different board after jobs exist. |
| POST | /job-sources/:sourceId/sync | Run one active source and return fetched, created, updated, duplicate and expired counts, duration and errors |
| POST | /job-sources/sync-all | Return per-source summaries for active sources in sequence |
| GET | /jobs | Search with page, limit (1–50), q, location, employmentType, experienceLevel, sourcePlatform, remoteOnly, includeExpired, savedOnly, useMyPreferences and sort |
| GET | /jobs/:jobId | Read normalized posting details and the caller's saved status |
| POST or DELETE | /jobs/:jobId/save | Idempotently add or remove the caller's bookmark |

Sort values are NEWEST, SALARY_HIGH and TITLE_ASC. Use true or false for flags. Search uses the stored location text, including explicit workplace labels. Preference filtering combines job titles, locations, countries, work mode, employment, experience, salary overlap and company/keyword lists. There is no currency conversion, location inference or AI ranking. Check original postings for pay intervals and eligibility. Direct apply opens the employer's page and never submits a form.

### Sync and safety

Backend configuration defaults to `ENABLE_JOB_SYNC_SCHEDULER=false` and `JOB_SYNC_INTERVAL_MINUTES=60`. When enabled, the server checks once per minute for due active boards. Timers and in-flight guards are process-local. Enable scheduling on only one instance. Manual sync has a five-second cooldown per source. Requests in a batch are spaced by 750 ms. Pausing preserves existing listings.

Source fetches require HTTPS on port 443, valid TLS, no URL credentials or redirects, a public DNS result pinned to the connection, a 15-second deadline and a 12 MiB full-sync budget with at most 10,000 jobs. Local, private, link-local and reserved addresses are rejected. A DNS64 alias is discarded only when it exactly mirrors a validated public IPv4 answer. The alias is never dialed. Only public JSON endpoints are fetched. Login pages, challenges and malformed or incomplete responses fail the sync without expiring existing postings.

Snapshot writes are transactional. The source and external ID preserve identity across updates. A normalized company, title, location and canonical apply URL fingerprint suppresses duplicate postings. The Phase 4 schema stores one source per canonical job. If two feeds share a listing, the first active source retains it. A later sync can reclaim an expired listing. Absence from a complete successful snapshot expires a posting without removing bookmarks. Failed syncs keep the previous snapshot and record a sanitized error. No schema migration or live data seeding is required.


## Phase 4 — Job preferences and core database schema

Sign in and open `/preferences` from the sidebar. Enter comma-separated search lists. An empty list leaves that filter unrestricted. Use a three-letter currency code with whole-unit salary amounts. Save changes to persist the selected automation state. ACTIVE enables user-triggered Phase 8 browser runs subject to submission mode and quota.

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

Run `npm run dev`, sign in and open `/resumes`. Upload a text-based PDF or DOCX. The newest version becomes active and older originals and corrections remain available from the version selector. Uploading a file can send its extracted text to the selected AI provider when configured. Only upload documents you are authorized to process.

### Storage and parsing configuration

Set these server-only values in `backend/.env`. Both example files list the resume settings. Do not place secrets in the frontend.

- `MAX_RESUME_SIZE_MB` defaults to 5 (1–25). Extraction rejects empty or scanned files and text longer than 100,000 characters. There is no OCR.
- In development, leave all bucket credentials and endpoint blank to use `backend/storage/private/`. Keep this directory outside public web roots. Back it up alongside the database. Local links expire in 60 seconds and require the owner's access token.
- Production requires a private bucket with public access blocked. Set `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY`. Use the bucket region for AWS. For compatible providers, set `S3_ENDPOINT` to an HTTPS endpoint and `S3_FORCE_PATH_STYLE` to true if required. Limit access to get, put and delete objects. Treat signed URLs as secrets until they expire after 60 seconds. If bucket versioning is enabled, configure retention for noncurrent objects. Changing providers does not migrate existing files.
- Set `OPENAI_API_KEY` and optionally `OPENAI_MODEL` (default `gpt-4o-mini`). Restart the backend after changing configuration. Without a provider, local extraction reads explicitly labeled skills. Enter corrections manually or re-parse after configuration. No sample data is substituted.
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
