# Interview preparation release review

Local Run 2, 18 December 2026. Base eeadec3 with earlier uncommitted changes. Keep all nine interview migrations and their associated application files together. No remote deploy or production migration was performed.

## Behavior and operational decisions

- /interview/analytics uses up to 300 recent saved bank assessments and assessments from completed mock interviews. Practice v1 requires three distinct prompts in at least two dimensions. Latest scores per question or standalone turn count toward readiness. Engineering technical and coding scores and senior design scores get double weight. Average and trends include retries. Coding and design text checks are listed as attempts and do not establish correctness. Reports exclude answers, job identifiers and topic text.
- /interview/history exposes recent sessions up to the configured window. The limit does not delete existing sessions. Owners can delete sessions and remove older coding and design attempts. Dashboard and notification links resume practice. Browser defaults apply to new profiles and roadmaps. Users who opt into study reminders also receive pause and feedback notifications.
- Admin → AI → Interview controls is guarded by verified account and database admin access. The latest INTERVIEW_POLICY audit event supplies request-scoped limits. Preserve this event during any future audit retention cleanup. Environment flags remain upper bounds. Public question prompts are plain text. Admin analytics exclude answers, user identifiers and résumé contents.
- Defaults in FREE, PRO, SCALE order are 10/60/200 generated deterministic questions per UTC day, 1/5/20 standard mocks per day, 1/7/30 AI mocks per UTC week starting Monday, 1/5/15 AI batches and 3/15/40 AI evaluations per day, 5/30/100 documents and 10/100/500 recent sessions. Existing FREE environment values may override the starting batch and evaluation limits. One active roadmap per user. Mock generation draws from the question allowance when new questions are generated. Cache hits cost no new generation credits.
- The daily interview budget starts at 20 attempted AI operations shared by all plans. Provider requests including retries also pass through existing vendor budgets. The operation budget is separate from a vendor request cap. Deterministic fallback releases the personal AI reservation without refunding a provider attempt. Abrupt process termination may leave a reservation until reset.
- InterviewOperation serializes costly operations per user across instances. A busy user receives 409 after bounded waits. Retry the same input with the same key. The 180 second lease expires after a crash. A stale owner cannot commit through serializedInterview. P2034 and P2024 retry twice with jitter around database writes only. Evaluation and credit ledger writes share a transaction. InterviewFailure stores a hashed receipt and attempt metadata for failed requests. Successful client resubmission clears the receipt. There is no autonomous replay, raw answer in the failure table or new background queue. A database outage can also prevent writing the receipt.
- Admin controls and user limits take effect on subsequent requests. Feature visibility may take up to the client cache lifetime to refresh. Review settings before enabling. Keep paid provider, live payment and sandbox switches off in production.

## Run 2 file inventory

- backend/prisma/schema.prisma and backend/prisma/migrations/20261219150000_interview_operations/migration.sql
- backend/src/modules/interview/{controls,progress,interview.routes,interview.policy,interview.repository,evaluation.repository,project.repository,knowledge.repository,session.repository,learning}.ts
- backend/tests/{interview,interview-evaluation,interview-learning}.test.ts and backend/interview-check.mjs
- frontend/src/components/interview/{InterviewProfileForm,InterviewSubNav,PracticeAnswer,PracticePreferences}.tsx and frontend/src/components/layout/NotificationBell.tsx
- frontend/src/pages/{AdminPage,ApplicationsPage,DashboardPage,InterviewControls,InterviewMockPage,InterviewProgress,InterviewQuestionsPage,PreparationPage,ProfilePage,ResumePage}.tsx
- frontend/src/routes/AppRouter.tsx, frontend/vite.config.ts, .vercelignore and this document

## Verification

PowerShell from D:\Auto-Agent. The browser check needs Playwright Chromium or system Chrome. It uses the production build, a synthetic refresh response, a signed test session, local Express requests and disposable PGlite. No production authentication, AI or worker credentials are needed.

```powershell
npm.cmd run prisma:generate
npm.cmd run typecheck
npm.cmd run build
Push-Location backend
node check-migrations.mjs
Pop-Location
node backend/interview-check.mjs
$env:INTERVIEW_BROWSER='1'; npm.cmd run test -w backend -- interview --reporter=dot
npm.cmd run test -w frontend -- --exclude "**/AutomationPage.test.tsx" --maxWorkers=2 --reporter=dot
$env:INTERVIEW_BROWSER='1'; npm.cmd run test -w backend -- interview ai-control-and-entitlements.test.ts billing.test.ts --reporter=dot --reporter=json --outputFile.json=../test-results/interview/backend.json
npm.cmd run test -w backend -- auth.test.ts isolation.test.ts resume.test.ts health.test.ts --reporter=dot --reporter=json --outputFile.json=../test-results/interview/security.json
npm.cmd run test -w frontend -- --exclude "**/AutomationPage.test.tsx" --maxWorkers=2 --reporter=dot --reporter=json --outputFile.json=../test-results/interview/frontend.json
node_modules\.bin\prettier.cmd --check --single-quote --print-width 100 "backend/interview-check.mjs" "backend/src/modules/interview/{controls,progress,interview.policy,interview.routes,evaluation.repository,interview.repository,knowledge.repository,project.repository,session.repository,learning}.ts" "backend/tests/interview-learning.test.ts" "frontend/src/components/interview/{PracticeAnswer,PracticePreferences,InterviewSubNav}.tsx" "frontend/src/pages/{InterviewControls,InterviewProgress}.tsx" "frontend/src/components/layout/NotificationBell.tsx" "frontend/vite.config.ts"
git diff --check
```

The combined backend run passed 26 tests, including the interview subset, billing and provider tests. The security group passed 21 and frontend passed 55. The larger set includes the reruns. Avoid double counting. The repository has no separate lint command. The local evidence folder test-results/interview is excluded from Git and Vercel. The readiness check starts from an isolated environment, expects /health 200, /ready 503 without a database and anonymous analytics 401. Production must independently return /ready 200. The bundle check scans built JavaScript for common key and credential formats. It is not a complete secret audit. Browser coverage counts executed V8 functions for this journey, not overall statement coverage.

The ContextVault venv lacked pytest. In a separate PowerShell session use the installed pytest runner with the project dependencies. 509 passed and 81 skipped. No live PostgreSQL integration target was provided.

```powershell
cd D:\ContextVault_AI-main\backend; $env:PYTHON_DOTENV_DISABLED='true'; $env:PYTHONDONTWRITEBYTECODE='1'; $env:TEST_DATABASE_URL=''; $env:PYTHONPATH=(Resolve-Path venv\Lib\site-packages).Path; python -m pytest -q -p no:cacheprovider
```

## Before release

1. Review untracked and tracked changes against the base, including the earlier work. Include the complete migrations, shared sources, Vercel entry point and routes. Keep local environment files and reports out of Git.
2. Rehearse migrations and concurrent requests on staging PostgreSQL. Confirm the pooled runtime URL has an appropriate connection limit, a separate direct migration connection, and a backup. Run migration status before and after applying reviewed migrations. Confirm AI and payment settings, private storage, SMTP and exact HTTPS origins. No new secret is required.
3. Inspect Vercel's actual traced function size and native dependencies in a preview. Verify /ready 200, login, cookie refresh, legacy redirect, administration, tenant boundaries, replay from multiple instances, microphone permissions and upload sizes. Keep optional features off until their checks pass. Disable Interview Prep through the admin switch if rollback is needed. Do not drop user tables during rollback.
