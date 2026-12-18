# Interview preparation, Run 1

Apply the interview migrations in order through 20261219130000_interview_learning before enabling the routes. Check migration status in the intended environment first. The local replay uses PGlite.

ENABLE_INTERVIEW_PREP controls verified account access. ENABLE_INTERVIEW_CODING adds coding and design. ENABLE_INTERVIEW_VOICE exposes optional mock speech controls. All default off. ENABLE_INTERVIEW_RAG is optional for library links. No worker, paid provider or new secret is needed.

## Acceptance checks

- Create a study plan at /interview/roadmap. Each account has one active plan. Custom dates are 1–90 days ahead. Test completion, revision, rescheduling and saving from a stale tab. Opt-in reminders check on interview visits, with an hour of client caching and at most one notification per local date. No scheduled delivery.
- At /interview/companies try a preset and a custom company. Prompts use original templates. Notes are temporary. No verified external dataset is bundled.
- Save and reopen attempts at /interview/coding and /interview/system-design. Review estimates coverage only. Submissions are text and never executed.
- At /interview/mock try speech playback, permission denial, explicit start, stop, transcript editing and navigating away on HTTPS. Browser services may process audio externally. JobPilot stores submitted text only. Check text-only use without speech APIs.

## Next run

Use InterviewLearningPlan and InterviewPracticeAttempt alongside existing evaluations. Keep readiness evidence-based and distinguish rubric feedback from tested correctness. Check concurrent evaluation retries before adding quotas. Review the main bundle warning, test keyboard and mobile flows, replay migrations and verify the serverless build before deployment.

Run from the repository root in PowerShell.

```powershell
npm.cmd run prisma:generate
npm.cmd run typecheck
npm.cmd run build
Push-Location backend
node check-migrations.mjs
Pop-Location
npm.cmd run test -w backend -- interview --reporter=dot
npm.cmd run test -w frontend -- --exclude "**/AutomationPage.test.tsx" --maxWorkers=2 --reporter=dot
git diff --check
```
