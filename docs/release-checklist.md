# Release checklist

Run this list for every production release. Migrations in this repository are additive, so the order below is safe to repeat.

## 1. Pre-flight

- [ ] CI is green on the release commit (`npm run typecheck`, `npm run lint`, backend and frontend tests, `cd backend && node check-migrations.mjs` prints "No difference detected.").
- [ ] Secrets are set in the Vercel project (and GitHub for the maintenance workflow):
  - `DATABASE_URL`, `DIRECT_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`
  - `CRON_SECRET` (at least 32 random characters) in Vercel
  - Only if maintenance, including the job provider sync, should run: `ENABLE_MAINTENANCE_CRON=true` in Vercel. For hourly runs, also `CRON_SECRET` and `MAINTENANCE_URL` (`https://<domain>/api/v1/internal/maintenance/run`) as GitHub repository secrets
  - Mail, storage (`S3_*`) and provider keys the release depends on
- [ ] `ENABLE_LIVE_PAYMENTS=false` and `ENABLE_PAID_AI_PROVIDERS=false` unless the release explicitly enables them. Confirm Stripe/Razorpay keys are test-mode while live payments are off.
- [ ] Stripe webhook includes `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `checkout.session.completed` and `charge.refunded`.

## 2. Deploy order

1. **Run migrations first**, before the new code receives traffic: `npx prisma migrate deploy` from `backend/` against `DIRECT_URL`.
2. Deploy the application (Vercel).
3. Rebuild the job search index: `npm run jobs:index --workspace=@jobpilot/backend`. After the Phase 22 migration this also fills `applicationDeadline` for existing listings; run it before relying on deadline badges or expiry. After the Phase 25 migration (`20261226090000_phase25_discovery_quality`) it re-indexes every row whose `searchVersion` is missing or older (risk, normalized salary, eligibility tags, dedupe) and merges cross-source duplicates; run it right after the migration and before routing traffic, otherwise search answers `INDEX_PENDING` while it repairs 200 rows per request.

## 3. Smoke checks

- [ ] `GET /ready` returns `ok`.
- [ ] Log in with an existing account.
- [ ] Sign up a new account and receive the OTP email.
- [ ] Resume: upload, download and delete a file.
- [ ] Job search returns results.
- [ ] Trigger the maintenance workflow with **Run workflow** (`workflow_dispatch`) and confirm it succeeds.
- [ ] Admin → maintenance history shows the new run with status `SUCCESS` (or an explained `PARTIAL`) and a `reservations.released` count.
- [ ] Billing page loads; credits balance matches the previous release.
- [ ] Phase 22: maintenance history summary contains `digests` with `failed: 0`; `DIGEST_MAX_EMAILS_PER_RUN` / `DIGEST_MAX_EMAILS_PER_DAY` fit the mail provider's daily allowance.
- [ ] Phase 22: open an unsubscribe link from a test digest (`/api/v1/notifications/unsubscribe?t=…`) and confirm the confirmation page and that Settings shows both email toggles off.
- [ ] Phase 23A: Interview → Projects → connect a small public repository (for example `https://github.com/octocat/Hello-World`). It appears in the list with a short commit SHA, the repository page shows Implemented / Suggestion chips with working GitHub line links, Ask returns a cited answer for something in the repo and "I couldn't find this in your repository" for something unrelated, Refresh reports it is up to date, and Delete removes it. If `GITHUB_TOKEN` is set, confirm it is not required for this smoke test.

## 4. After release

- Watch error rates and the billing events ledger for unexpected `AI_REFUND` or `PAYMENT_*` spikes for the first hour.
- Record the deployed commit and migration name in the release notes.

## Phase 23B staging smoke checks

- [ ] Apply the single Phase 23B migration in staging. Verify existing repositories still open and private controls are absent without configuration.
- [ ] Open Interview Prep → Projects, connect a public fixture, generate or open a guide, select its repository and reload. Check cited implementation lines, resume or manual provenance and suggestions. Unlink and reload.
- [ ] Compare Resume vs code for supported, missing and unclaimed technologies. Verify the resume remains unchanged.
- [ ] Save and apply to the same job. Follow Knowledge gaps from Dashboard. Verify one vote per skill and job and labelled practice ideas.
- [ ] Ask about a known implementation and an unrelated topic. Check the code link and the no-evidence response.
- [ ] Optional configured app: install for a selected test repository, authorize on the same origin, select it and verify read-only lines. Test denied consent and expired authorization. Verify another account cannot see, query or link it.
- [ ] Disconnect GitHub and verify private snapshots, documents, chunks and guide links disappear while public snapshots remain. Verify account deletion against isolated fixtures.

### Phase 24 · Resume Intelligence

- [ ] Verify migration `20261225120000_resume_intelligence` on staging and run the isolated migration drift check.
- [ ] Upload a PDF and DOCX, open Review → Intelligence and analyze with and without a job. Confirm weak skills, citations and learn-or-skip gaps.
- [ ] Tailor for a job. Reject one change, save another and compare the uploaded and derived versions. Verify a second account cannot open the draft.
- [ ] Open both templates, export PDF using browser print, and check TXT and Markdown. Check that page navigation and controls are absent from the PDF.
- [ ] Check free limit, paid fallback, application link removal, and account erasure with test accounts.

### Phase 25 · Job discovery quality

- [ ] Run migration `20261226090000_phase25_discovery_quality`, then `npm run jobs:index --workspace=@jobpilot/backend` (see step 2), then smoke test the items below. `cd backend && node check-migrations.mjs` must print "No difference detected."
- [ ] Job search returns results without `INDEX_PENDING`; the same posting from an ATS and an aggregator appears once, and its detail lists the other source under "Also listed on".
- [ ] A posting that asks for a fee and WhatsApp-only contact is hidden by default and appears (with a warning) with "Show risky postings"; a single-signal posting shows a caution with its reasons.
- [ ] Cards show the freshness badge, "₹ LPA (approx.)", eligibility chips and the US/EU-only note for an India profile. The "Posted within", eligibility, batch, "Followed companies only" and risky filters change results.
- [ ] Follow a company from a card; it appears in Settings with Unfollow; the FREE limit (`WATCHLIST_FREE`) is enforced; the next digest lists new jobs from followed companies once.
- [ ] Mark a job Interested, then check Settings → Recommendations → Reset recommendations clears the learning.
- [ ] Report a job: it disappears for the reporter only; Admin → System shows the report in "Job reports"; Confirm on a SCAM report makes the job HIGH risk, Dismiss leaves it unchanged.
- [ ] Account erasure with test accounts removes the follows, reports and discovery profile.

## Phase 26 — Personal AI Career Agent smoke test

- [ ] Apply migration `20261227090000_phase26_career_agent` (`cd backend && node check-migrations.mjs` prints `No difference detected.`).
- [ ] Open `/agent` with AI off (built-in deterministic mode) and run the six core prompts:
  - "Find the best backend jobs for my profile"
  - "Why am I getting low match scores?"
  - "Which skills should I learn next?"
  - "Prepare me for a React interview tomorrow"
  - "Explain Redis and BullMQ using my actual project"
  - "What should I focus on this week?"
- [ ] Confirm one proposed action card (`SAVE_JOB` or `CREATE_SAVED_SEARCH`) and verify it executes once cleanly without triggering Auto-Apply.
- [ ] Save a suggested memory (or add a memory manually), edit it, and delete/clear it under Memory & Settings.
- [ ] Verify Today / This Week Plan and Career Roadmap tabs load without errors or console warnings.

## Phase 27 — Advanced Interview Preparation smoke test

- [ ] Apply migration `20261228090000_phase27_interview_prep` (`cd backend && node check-migrations.mjs` prints `No difference detected.`).
- [ ] Start a Mock Interview with `friendly` / `neutral` / `tough` persona and answer briefly; confirm adaptive difficulty badge on turns, up to 2 follow-ups, and session summary difficulty path + missed concepts.
- [ ] Evaluate a Behavioral answer (check STAR breakdown + `[add result]` placeholder) and a Technical answer (check 4-level depth meter + public project file citation if connected).
- [ ] Confirm Due Spaced Repetition Reviews (`/interview`) queue populates after evaluations and grading updates the next interval.
- [ ] Add an interview event for tomorrow and verify compressed "Interview Tomorrow — Final Checklist" + 7-day Weekly Revision Schedule + Readiness Trend chart (`30d` / `90d`) on `/interview/analytics` + Company-Specific Prep Pack on `/interview/jobs/:jobId`.

## Phase 28 — Monetization smoke test

- [ ] Apply migration `20261229090000_phase28_monetization` (`cd backend && node check-migrations.mjs` prints `No difference detected.`).
- [ ] Keep `ENABLE_LIVE_PAYMENTS=false` and `ENABLE_PAID_AI_PROVIDERS=false`; confirm `/billing` shows `"Payments are in test mode."`.
- [ ] Verify Monthly/Yearly toggle, prorated upgrade quote (`POST /billing/proration-preview`), scheduled downgrade + `"Undo scheduled change"` (`POST /billing/cancel-scheduled-change`), and over-limit preservation warning without data loss.
- [ ] Verify sequential invoice numbering (`JP-YYYY-...`), printable invoice modal (`View / Print`), refund `CreditNote` generation, and Admin → Sources & Billing reconciliation + cost-per-user + coupon manager.
- [ ] Confirm referral anti-abuse checks (`SELF_REFERRAL`, `DISPOSABLE_EMAIL`, duplicate device/IP signal) and invoice anonymization on account deletion.

## Phase 29

- Check / as a visitor and member, including cached sessions and slow chunks.
- Open /demo directly with network recording. Switch all four panels without API traffic.
- Search /help and test empty results. Confirm plan labels and disabled payments.
- Check six onboarding milestones and dismissal across reloads and different users.
- At 360px and 1440px in both themes, check dashboard, matches, resumes and billing.
- Open mobile navigation and use Escape to return focus. Try reduced motion and Ctrl/Cmd+K.

## Phase 30 — Infrastructure & Scaling

- [ ] Verify `GET /api/v1/admin/metrics` returns `200` for admins (with zero emails, tokens, or query strings) and `403` for standard users.
- [ ] Confirm production `DATABASE_URL` includes pooling parameters (`pgbouncer=true`, `connection_limit`, `pool_timeout`) and `DIRECT_URL` is kept separate for migrations.
- [ ] Verify `SIGINT`/`SIGTERM` graceful shutdown drains connections and disconnects Redis and Prisma cleanly on container restarts.
- [ ] Set optional GitHub Actions repository variable `JOBPILOT_UPTIME_BASE_URL` if automated `/health` + `/ready` alerting is desired.
- [ ] Confirm `vercel.json` cache headers serve hashed `/assets/*` as `immutable` and `/index.html` with `no-cache, no-store, must-revalidate`.
- [ ] Perform monthly `npm run db:backup` and `npm run db:restore-verify` drill against a scratch database (never production).

## Lighthouse (local)

Run bundle budget verification after building the production frontend:

```bash
npm run build
npm run check:bundle
```

To measure local mobile Lighthouse scores (`performance`, `accessibility`, `best-practices`, `seo` >= 80; `/` performance >= 85; median of 3 runs per route) against the built `frontend/dist` without adding dependencies to `package.json`:

```bash
npm install --prefix test-results/lighthouse --no-save lighthouse@12
node frontend/scripts/lighthouse.mjs
```

- Serves `frontend/dist` locally, stubs `POST /api/v1/auth/refresh` with `401` and other `/api/*` requests with `404`, and audits `/`, `/help`, and `/login` in mobile emulation.
- Fails if any category score drops below `80`, or `/` performance below `85`.
- `test-results/` is gitignored and used solely as a throwaway local tool directory.
