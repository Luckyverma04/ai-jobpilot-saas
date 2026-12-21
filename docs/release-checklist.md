# Release checklist

Run this list for every production release. Migrations in this repository are additive, so the order below is safe to repeat.

## 1. Pre-flight

- [ ] CI is green on the release commit (`npm run typecheck`, `npm run lint`, backend and frontend tests, `cd backend && node check-migrations.mjs` prints "No difference detected.").
- [ ] Secrets are set in the Vercel project (and GitHub for the maintenance workflow):
  - `DATABASE_URL`, `DIRECT_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`
  - `CRON_SECRET` (at least 32 random characters) in Vercel **and** as a GitHub repository secret
  - `MAINTENANCE_URL` (`https://<domain>/api/v1/internal/maintenance/run`) as a GitHub repository secret
  - Mail, storage (`S3_*`) and provider keys the release depends on
- [ ] `ENABLE_LIVE_PAYMENTS=false` and `ENABLE_PAID_AI_PROVIDERS=false` unless the release explicitly enables them. Confirm Stripe/Razorpay keys are test-mode while live payments are off.
- [ ] Stripe webhook includes `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`, `checkout.session.completed` and `charge.refunded`.

## 2. Deploy order

1. **Run migrations first**, before the new code receives traffic: `npx prisma migrate deploy` from `backend/` against `DIRECT_URL`.
2. Deploy the application (Vercel).
3. Rebuild the job search index: `npm run jobs:index --workspace=@jobpilot/backend`. After the Phase 22 migration this also fills `applicationDeadline` for existing listings; run it before relying on deadline badges or expiry.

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
