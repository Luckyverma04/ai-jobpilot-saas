# Scaling Plan: 100 -> 1,000 -> 10,000 -> 100,000 Users

All architectural choices prioritize ₹0 free-tier infrastructure first. Any step requiring paid tiers or billing upgrades is explicitly marked **`needs Lucky's approval`**.

---

## 1. Local Load Smoke Results (`npm run load:smoke`, local machine, indicative only)

Measured locally against isolated in-process PGlite + compiled Express server (`AI_PROVIDER=deterministic`, `ENABLE_BULLMQ_WORKERS=false`, 150 seeded jobs, 30 matches, 15 applications):

| Endpoint / Flow | Requests | Throughput (RPS) | p50 (ms) | p95 (ms) | p99 (ms) | Error % | Pass Threshold (p95) | Status |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `GET /health` | 100 | 100 | 3 | 15 | 15 | 0.00% | <= 150 ms | PASS |
| `POST /api/v1/auth/login` | 5 | 5 | 78 | 110 | 110 | 0.00% | <= 800 ms | PASS |
| `POST /api/v1/auth/refresh` | 6 | 6 | 7 | 15 | 15 | 0.00% | <= 250 ms | PASS |
| `GET /api/v1/jobs?q=Engineer&limit=20` | 80 | 26.7 | 91 | 188 | 191 | 0.00% | <= 400 ms | PASS |
| `GET /api/v1/matches?limit=20` | 80 | 26.7 | 113 | 234 | 242 | 0.00% | <= 400 ms | PASS |
| `GET /api/v1/applications` | 80 | 40 | 49 | 81 | 85 | 0.00% | <= 300 ms | PASS |
| `GET /api/v1/resumes` | 80 | 80 | 10 | 18 | 20 | 0.00% | <= 300 ms | PASS |

For deeper stress runs locally, run `npm run load:full` (never point at production without explicit authorization).

---

## 2. `EXPLAIN ANALYZE` Review of Hot Queries

Executed on the seeded local PostgreSQL/PGlite schema (`npm run load:smoke`):

1. **`jobs_search_india`** (`WHERE "isExpired" = false AND "duplicateOfId" IS NULL AND "searchIndia" = true ORDER BY "postedAt" DESC, id ASC LIMIT 20`)
   - **Plan:** `Limit -> Sort (top-N heapsort) -> Index Scan using "Job_duplicateOfId_idx"` (`Execution Time: 0.566 ms`, 11 buffer hits).
   - **Assessment:** Already indexed (`Job_duplicateOfId_idx`, `Job_isExpired_searchIndia_searchBand_postedAt_id_idx`, GIN `Job_searchTags_idx`). At `> 100k` active listings, adding a partial index `WHERE "isExpired" = false AND "duplicateOfId" IS NULL` on `("searchIndia", "postedAt" DESC, id)` would remove the top-N sort completely. Not needed today; no extra migration added.
2. **`matches_feed`** (`WHERE "userId" = $1 ORDER BY score DESC LIMIT 20`)
   - **Plan:** `Limit -> Sort -> Bitmap Heap Scan -> Bitmap Index Scan on "JobMatch_userId_jobId_key"` (`Execution Time: 0.667 ms`, 2 buffer hits). At larger per-user match counts, Postgres transitions to existing `"JobMatch_userId_score_idx"`.
3. **`applications_list`** (`WHERE "userId" = $1 ORDER BY "createdAt" DESC LIMIT 20`)
   - **Plan:** `Limit -> Index Scan Backward using "Application_userId_createdAt_idx"` (`Execution Time: 0.366 ms`, zero sort, 2 buffer hits).
4. **`resumes_list`** (`WHERE "userId" = $1 AND "deletedAt" IS NULL ORDER BY "isDefault" DESC, "updatedAt" DESC`)
   - **Plan:** `Sort -> Index Scan using "Resume_userId_deletedAt_updatedAt_idx"` (`Execution Time: 0.236 ms`, 2 buffer hits).

---

## 3. Growth Stages (100 -> 1k -> 10k -> 100k Users)

| Stage | Expected Load | Primary Bottlenecks | Required Changes | Trigger Metric -> Next Stage | Cost & Approval |
| --- | --- | --- | --- | --- | --- |
| **Stage 1: 100 Users** (Current) | ~1–3 RPS peak, < 50 MB DB, ~5k jobs, single daily/hourly maintenance run | Neon Free idle cold-start (1–2s), Vercel 60s function cap, free Gemini RPM/RPD quota | Single pooled `PrismaClient` (`pgbouncer=true&connection_limit=1&pool_timeout=20`), deterministic fallbacks, in-process metrics, Vercel `immutable` `/assets/` caching | `slowQueriesTotal > 20/day` or Neon compute hours > 75% free allowance | **₹0** (Vercel Hobby, Neon Free, GitHub Actions Free, free-tier AI keys) |
| **Stage 2: 1,000 Users** | ~5–15 RPS peak, ~250 MB DB, ~25k jobs, 200–400 daily digests | Per-instance in-memory rate limits reset across Vercel lambdas; maintenance cycle approaching 50s cron budget; free AI daily cap hit earlier | Connect free-tier **Upstash Redis** (`rediss://`) for shared rate limiting & distributed locks; shard digest/rematch batch sizes (`DIGEST_MAX_EMAILS_PER_RUN`); pool multiple rotated Gemini free-tier keys carefully via Admin AI Control Center; run `VACUUM ANALYZE` schedule / monitor `Job` TTL pruning (`cleanupStaleJobs`) | Vercel maintenance hitting 50s+ `stoppedEarly=true`, OR Upstash free commands > 80%, OR Neon storage > 400 MB | **₹0** with Upstash Free + Neon Free; **Pro/Launch Postgres or Redis tier requires `needs Lucky's approval`** |
| **Stage 3: 10,000 Users** | ~30–100 RPS peak, 1.5–4 GB DB, ~100k jobs, ~3k–5k digests/day | Vercel serverless max execution time for bulk matching/sync; Neon Free storage & compute hours exhausted; Brevo free 300 emails/day limit exceeded for digests | Move long-running matching, digest emails, and job sync off Vercel into a **dedicated Node worker container** (`Dockerfile` -> `worker:start`, `ENABLE_BULLMQ_WORKERS=true`, `ENABLE_JOB_SYNC_SCHEDULER=true`); upgrade **Neon Launch/Scale**, **Upstash Pay-as-you-go**, **Brevo/SMTP paid volume**; add partial composite index on `"Job"("searchIndia", "postedAt" DESC, id) WHERE "isExpired" = false AND "duplicateOfId" IS NULL` | Sustained DB pool wait > 50 ms, `p95 > 400 ms` on search/matches, OR > 300 emails/day needed | **Paid upgrades (`needs Lucky's approval`)**: Neon Launch, Upstash paid, dedicated worker host (Render/Fly/Railway), transactional email plan, optional Pro/Vertex AI budget |
| **Stage 4: 100,000 Users** | ~300–1,000+ RPS peak, 15–50 GB DB, >500k jobs, multi-region | Single primary Postgres CPU/IOPS during search/match bursts; full-table JSON/text scans; single Express process metrics/cache isolation | Split read replicas in Neon/Postgres for `/jobs` and `/matches` read traffic; move job search text/tag filtering to dedicated FTS (`tsvector` + GIN) or external search index; multi-worker BullMQ fleet with queue-per-workload autoscaling; external log/metrics aggregation (OpenTelemetry collector / Grafana Cloud free-or-paid) + CDN edge caching on public catalog (`/demo`, `/help`) | DB CPU > 70% sustained, read replica lag > 500 ms, OR single worker queue depth > 5,000 jobs | **Paid upgrades (`needs Lucky's approval`)**: Postgres read replicas & larger compute, multi-worker Redis/BullMQ cluster, Vercel Pro / dedicated Kubernetes or ECS cluster, AI enterprise quotas |

---

## 4. Scale switches (Phase 38B)

Both switches are off by default and cost ₹0 to leave off. Turn on one at a time.

### 4.1 Read database (`DATABASE_READ_URL`)

**Turn it on when:** database CPU stays above 70%, or p95 at peak is above 1 s for `/jobs` or `/matches`.

**What moves:** the job search list and the matches list. Writes, login, billing, saved jobs, digests and detail pages stay on the main database. A replica can be a little behind, so a new change may show a moment late in these lists.

**How:**
1. In Neon, add a read replica to the production branch. Check the plan and price first. Any paid step needs Lucky's approval.
2. Copy its pooled connection string. Add `pgbouncer=true&connection_limit=1&pool_timeout=20`.
3. In Vercel, set `DATABASE_READ_URL` to that string. Redeploy.

**Verify:** open job search and matches. Check that the replica shows queries in Neon monitoring. Watch p95 and main database CPU for a day. The log line `Read database unreachable; using the primary database` means the replica is not being used.

**If the replica is down:** the first list request waits for the connection to fail, then uses the main database. After that, the app skips the replica for 60 seconds before trying it again. If the warning keeps appearing, roll back.

**Roll back:** remove `DATABASE_READ_URL` in Vercel and redeploy.

### 4.2 Queue-specific workers (`WORKER_QUEUES`)

**Turn it on when:** queue lag grows (tasks wait for minutes), or one slow queue holds up the others.

**How:**
1. On a free host, run a second worker process: `npm run worker:start` in `backend/`. Any paid host needs Lucky's approval.
2. Give it the same database and Redis settings as the first worker. Do not change them.
3. Set `ENABLE_BULLMQ_WORKERS=true` and, for example, `WORKER_QUEUES=JOB_SYNC`.
4. Optionally set the first worker to the rest: `WORKER_QUEUES=JOB_MATCHING,APPLICATION_PREP,BROWSER_AUTOMATION`.
5. Keep `ENABLE_JOB_SYNC_SCHEDULER=true` on one process only.

Names are `JOB_SYNC`, `JOB_MATCHING`, `APPLICATION_PREP` and `BROWSER_AUTOMATION`. Empty means all. A wrong name stops startup with a clear message.

**Important:** every queue must have at least one worker. The app still accepts tasks for a queue with no worker, and they just wait. The "workers detected" status does not show which queues are covered.

**Verify:** enqueue one task from each queue you use and check that it completes. Watch Redis command usage on the free tier, because each worker adds commands.

**Roll back:** remove `WORKER_QUEUES` and restart the workers. Then stop the second worker.
