# Job Full-Text & Trigram Search (`searchDocument` + `pg_trgm`)

Phase 38A (`20270114090000_phase38a_fts`) adds PostgreSQL full-text and fuzzy trigram indexing on `"Job"` inside the existing PostgreSQL / Neon database at ₹0 extra infrastructure cost.

## How it works

1. **Generated `tsvector` column (`"Job"."searchDocument"`)**
   - Stored generated column built from:
     - Weight `A`: `title`
     - Weight `B`: `skills` (via immutable `jobpilot_join_text(text[])`) and `importedCompany`
     - Weight `C`: the first 4,000 characters of `description`. Descriptions may be up to 500,000
       characters; indexing all of it would use up storage and can exceed PostgreSQL's `tsvector`
       size limit. In full-text modes, a word that appears only after that point is not found
       (punctuated terms such as `c++` or `node.js` are still matched against the whole description).
   - Uses PostgreSQL `'simple'` configuration so tech terms like `go`, `ml`, `ai`, and `react` are never stripped as English stop words.
   - Indexed with a GIN index (`"Job_searchDocument_idx"`).
   - Catalog company names live on `"Company"."name"` and are matched alongside `"Job"."searchDocument"`.

2. **Trigram fuzzy matching (`pg_trgm`)**
   - Migration conditionally enables `pg_trgm` when available in `pg_available_extensions` (always true on Neon / standard PostgreSQL) and builds `"Job_title_trgm_idx"` (`USING GIN (title gin_trgm_ops)`).
   - Misspelt or partial terms (e.g., `kubernets`, `reac`, `typescrpt enginer`) match via `<%` / `word_similarity` without sacrificing explicit `websearch_to_tsquery` operators (`-exclude`, `"exact phrase"`, `OR`).

3. **Ranking & Graceful Schema-Lag Fallback (`backend/src/modules/jobs/search.ts`)**
   - `ts_rank` (`10x` weight, capped) and title `word_similarity` are folded into the existing `RELEVANCE` score inside `CASE WHEN j."searchRank" ...` so down-ranked junk postings stay at the bottom and `searchBand` / `searchIndia` / `CompanyWatch` preferences keep working identically.
   - If the migration has not yet applied in PostgreSQL (missing `"searchDocument"` or `pg_trgm`), `search.ts` catches `42703` / `42883` / `isMissingSchema`, caches the fallback for 5 minutes (no restart needed once applied), and automatically degrades to `fts_only` or the original `ILIKE` path.

## What the indexes do and do not speed up

- The search filter is one `OR`. `Job_searchDocument_idx` can serve the `searchDocument @@ ...` arm on its own, but the other arms (title, location, skills, company) still read the `"Job"` row, so the full query is not an index-only lookup and may scan the table.
- In full-text modes those arms no longer read the large `description` (except for punctuated terms), which is where the time went. The `ILIKE` fallback mode still reads it.
- If the `"Job"` table grows a lot, the next step is splitting the `OR` into a `UNION` of indexed subqueries.
- To check that an index itself is valid and usable (this does not show the plan of the real search query):

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, title
FROM "Job"
WHERE "searchDocument" @@ websearch_to_tsquery('simple', 'react typescript');
```

- Check index bloat / maintenance (Postgres autovacuum updates GIN pending lists automatically; if needed after a huge bulk backfill):

```sql
REINDEX INDEX CONCURRENTLY "Job_searchDocument_idx";
REINDEX INDEX CONCURRENTLY "Job_title_trgm_idx";
```

## Rollback

Because the migration is purely additive (`jobpilot_join_text`, `"searchDocument"`, `"Job_searchDocument_idx"`, `"Job_title_trgm_idx"`), `search.ts` keeps serving `ILIKE` searches automatically even before migration deploy or if dropped.
