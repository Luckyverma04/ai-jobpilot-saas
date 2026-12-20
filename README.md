# AI JobPilot

**Find relevant jobs, understand your skill gaps, and practice for the interview.**

[**Open the live app ↗**](https://ai-jobpilot-saas.vercel.app/) · [Product tour](#product-tour) · [Local setup](#local-setup) · [Architecture](#architecture) · [Developer reference](docs/technical-reference.md)

AI JobPilot brings your resume, job search, applications, and interview practice into one workspace. Start with a job you want, see how it compares with your experience, then turn the gaps into questions you can practice.

[![AI JobPilot dashboard in dark mode showing matched jobs, credits, daily activity and the application pipeline](docs/images/workspace/dashboard.jpg)](https://ai-jobpilot-saas.vercel.app/)

> The screenshots use sample data from a local build. Your workspace starts with your own data. Available features depend on the deployment, account and plan.

## Product tour

Imagine you're looking for a **backend engineering role in Bengaluru**. You know Node.js and PostgreSQL, but a posting also asks for Redis. Here's how you'd use JobPilot to decide what to do next.

### 1. Set your target and find jobs

Upload a PDF or DOCX in **Resumes**, check the extracted skills, and set your preferred roles, locations and experience level in **Job preferences**. In **Job Discovery**, search public boards, save an interesting role or import a job description you already have.

![Job Discovery showing the job feed, search and filters, source health and a sample engineering role](docs/images/workspace/discovery.jpg)

### 2. Understand the match before applying

Open **Job Matches** and run matching. Inspect the score breakdown, supporting evidence and missing skills. If Redis appears as a gap, check whether your resume already contains a relevant project. If it doesn't, you have a concrete topic to practice.

![Job Matches showing the search controls, recommendation tools and a scored engineering role](docs/images/workspace/matches.jpg)

A match score describes alignment with the posting. It does not predict whether an employer will call you. Review generated drafts against your real experience, then track their status in **Applications**.

### 3. Prepare for a specific role

Open **Interview Prep → Job Prep** to compare the role with your background. Use the report to choose what to revise, then practice explaining a project or answering a technical question. For example, *How would you keep cached data fresh after updating a database record?*

![Job-specific preparation report with technical evidence, gaps and targeted practice material](docs/images/workspace/job-prep.jpg)

### 4. Rehearse and review

Start a **Mock Interview**, answer one question at a time and review the feedback. Return to **Progress** to identify weak topics and use **Study Plan** to schedule your next practice session.

| Mock interview | Practice progress |
| --- | --- |
| [![Mock interview workspace with a question and answer editor](docs/images/workspace/mock.jpg)](docs/images/workspace/mock.jpg) | [![Interview progress showing readiness and practice history](docs/images/workspace/progress.jpg)](docs/images/workspace/progress.jpg) |

**First visit?** [Open AI JobPilot](https://ai-jobpilot-saas.vercel.app/), sign in and start with **Profile → Resumes → Job preferences**. Use **Ctrl/Cmd + K** to jump to a page or **Alt + I** inside Interview Prep to open Studio.

## Architecture

| Layer | Technology | Responsibility |
| --- | --- | --- |
| [Frontend](frontend/src) | React, TypeScript, Vite, Tailwind CSS | Search, dashboards, application tracking and interview practice |
| [Backend](backend/src) | Node.js, Express, TypeScript | Authentication, access control, ingestion, scoring and AI requests |
| [Shared contracts](packages/shared) | TypeScript, Zod | Request and response validation across the frontend and API |
| [Data](backend/prisma/schema.prisma) | PostgreSQL, Prisma | Users, resume versions, jobs, matches, practice sessions and usage records |
| Background tasks | Redis, BullMQ | Optional queues, retries and scheduled work |

### Where AI fits

- **Discovery** uses job sources and imported descriptions. A Gemini key is not required to browse existing jobs.
- **Matching** compares role, skills, experience, location, salary and recency. Configured AI providers can add a review.
- **Interview practice** can use resume and job evidence to generate questions and feedback. Some exercises have a local fallback. AI availability depends on provider configuration and quotas.

Resume text may be sent to a configured AI provider. Use sample documents when exploring the app, and check generated content before sharing it with an employer.

## Local setup

Use Node.js 20.19+ (20.x) or 22.12+, npm 10+ and a development PostgreSQL database. Run these commands from the repository root in PowerShell.

```powershell
npm ci
if (!(Test-Path backend/.env)) { Copy-Item backend/.env.example backend/.env }
if (!(Test-Path frontend/.env)) { Copy-Item frontend/.env.example frontend/.env }
```

Set the following values in `backend/.env`. Keep secrets out of the frontend and version control.

| Setting | Local configuration |
| --- | --- |
| `DATABASE_URL` | PostgreSQL application connection. Use the pooled URL on Neon. |
| `DIRECT_URL` | Direct PostgreSQL connection for migrations. |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Two independent random signing secrets. See the [setup instructions](docs/technical-reference.md#setup--running-locally). |
| `ENABLE_INTERVIEW_PREP` | Set to `true` to explore the interview workspace. |
| `ENABLE_BULLMQ_WORKERS` | Leave `false` for the basic walkthrough. |

Confirm both database URLs point to your **development database** before applying migrations.

```powershell
npm run prisma:generate
npm exec --workspace=@jobpilot/backend -- prisma migrate deploy
npm run dev
```

Open [the local frontend](http://localhost:5173) and check [API health](http://localhost:4000/api/v1/health). For a first match without setting up external job feeds, import a sample job description in Job Discovery.

## Development checks

```sh
npm run typecheck
npm run lint
npm run build
npm run test
```

## Further reading

- [Technical reference](docs/technical-reference.md) — API endpoints, configuration, provider routing, billing and worker setup
- [Deployment guide](docs/deployment.md) — environment settings, database migrations and operational checks
- [Interview Prep foundations](docs/interview-run-1.md) and [release checks](docs/interview-run-2.md)
