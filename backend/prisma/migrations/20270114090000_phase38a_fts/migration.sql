-- Phase 38A: PostgreSQL Full-Text Search (tsvector + GIN) and Trigram fuzzy search (pg_trgm)
-- Additive migration; search.ts keeps an automatic ILIKE fallback if this migration is pending.

CREATE OR REPLACE FUNCTION jobpilot_join_text(text[])
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT coalesce(array_to_string($1, ' '), '');
$$;

-- Only the first 4000 characters of a description are indexed: descriptions may be up to 500,000
-- characters, which would bloat storage and can exceed the tsvector size limit.
ALTER TABLE "Job"
  ADD COLUMN IF NOT EXISTS "searchDocument" tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('simple', jobpilot_join_text(skills)), 'B') ||
    setweight(to_tsvector('simple', coalesce("importedCompany", '')), 'B') ||
    setweight(to_tsvector('simple', left(coalesce(description, ''), 4000)), 'C')
  ) STORED;

CREATE INDEX IF NOT EXISTS "Job_searchDocument_idx"
  ON "Job" USING GIN ("searchDocument");

-- Enable pg_trgm and title trigram GIN index wherever the extension is available (Neon, Postgres, PGlite+pg_trgm).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_trgm') THEN
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
    CREATE INDEX IF NOT EXISTS "Job_title_trgm_idx"
      ON "Job" USING GIN (title gin_trgm_ops);
  END IF;
END $$;
