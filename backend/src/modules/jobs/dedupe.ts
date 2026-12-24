import type { Prisma } from '@prisma/client';
import { chooseCanonicals, dedupeKey, type DedupeMember } from './quality.js';

type Client = Prisma.TransactionClient;
type Row = DedupeMember & { dedupeKey: string; duplicateOfId: string | null };

export type FeedJobLike = {
  id: string;
  title: string;
  location?: string | null;
  companyName?: string | null;
  importedCompany?: string | null;
  company?: { name: string } | null;
  dedupeKey?: string | null;
  duplicateOfId?: string | null;
  postedAt?: Date | string | null;
  createdAt?: Date | string | null;
};

/** Computes a deterministic dedupe cluster key using duplicateOfId, stored dedupeKey, or title+company+location. */
export function jobClusterKey(job: FeedJobLike): string {
  if (job.duplicateOfId) return job.duplicateOfId;
  if (job.dedupeKey) return job.dedupeKey;
  // A blank imported company falls back to the catalog company, as the feed displays it.
  const companyName = job.companyName ?? (job.importedCompany?.trim() || job.company?.name);
  return dedupeKey({ companyName, title: job.title, location: job.location }) ?? job.id;
}

const jobTimestampMs = (job: FeedJobLike): number => {
  const raw = job.postedAt ?? job.createdAt;
  if (!raw) return 0;
  return raw instanceof Date ? raw.getTime() : new Date(raw).getTime() || 0;
};

/**
 * Collapses items sharing a job cluster, picking the canonical row (duplicateOfId == null)
 * and breaking ties toward the freshest posting while preserving rank order of surviving clusters.
 */
export function pickFreshestCanonical<T>(items: T[], getJob: (item: T) => FeedJobLike): T[] {
  const firstPos = new Map<string, number>();
  const bestByCluster = new Map<string, T>();
  // A linked duplicate joins its canonical's cluster when the canonical is in the same list.
  const canonicalKeys = new Map<string, string>();
  for (const item of items) {
    const job = getJob(item);
    if (!job.duplicateOfId) canonicalKeys.set(job.id, jobClusterKey(job));
  }
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx]!;
    const job = getJob(item);
    const key = canonicalKeys.get(job.duplicateOfId ?? '') ?? jobClusterKey(job);
    if (!firstPos.has(key)) firstPos.set(key, idx);
    const current = bestByCluster.get(key);
    if (!current) {
      bestByCluster.set(key, item);
      continue;
    }
    const curJob = getJob(current);
    const itemCanon = !job.duplicateOfId;
    const curCanon = !curJob.duplicateOfId;
    if (itemCanon !== curCanon) {
      if (itemCanon) bestByCluster.set(key, item);
      continue;
    }
    if (jobTimestampMs(job) > jobTimestampMs(curJob)) {
      bestByCluster.set(key, item);
    }
  }
  return [...bestByCluster.entries()]
    .sort((a, b) => (firstPos.get(a[0]) ?? 0) - (firstPos.get(b[0]) ?? 0))
    .map(([, item]) => item);
}

/**
 * Re-evaluates duplicate groups for the given dedupe keys (catalog jobs only; private imports are
 * never merged). Writes with raw SQL so `updatedAt` - which drives aggregator expiry - is untouched.
 */
export async function resolveDuplicates(client: Client, keys: Iterable<string | null | undefined>) {
  const list = [...new Set([...keys].filter((k): k is string => !!k))];
  let changed = 0;
  for (let i = 0; i < list.length; i += 200) {
    const rows = await client.$queryRaw<Row[]>`SELECT id,"dedupeKey","duplicateOfId","sourcePlatform"::text AS "sourcePlatform","postedAt","createdAt","isExpired"
 FROM "Job" WHERE "dedupeKey"=ANY(${list.slice(i, i + 200)}::text[]) AND "importedById" IS NULL`;
    const groups = new Map<string, Row[]>();
    for (const row of rows) groups.set(row.dedupeKey, [...(groups.get(row.dedupeKey) ?? []), row]);
    const updates: { id: string; canon: string | null }[] = [];
    for (const members of groups.values()) {
      const current = new Map(members.map((m) => [m.id, m.duplicateOfId]));
      for (const [id, canon] of chooseCanonicals(members))
        if (current.get(id) !== canon) updates.push({ id, canon });
    }
    for (let j = 0; j < updates.length; j += 200) {
      const batch = JSON.stringify(updates.slice(j, j + 200));
      changed += await client.$executeRaw`UPDATE "Job" j SET "duplicateOfId"=r.canon
 FROM jsonb_to_recordset(${batch}::jsonb) AS r(id uuid, canon uuid)
 WHERE j.id=r.id AND j."duplicateOfId" IS DISTINCT FROM r.canon`;
    }
  }
  return changed;
}

/** Promotes the next listing when a canonical posting expired (or was removed) while duplicates live on. */
export async function promoteDuplicates(client: Client) {
  const keys = await client.$queryRaw<{ dedupeKey: string }[]>`SELECT DISTINCT d."dedupeKey"
 FROM "Job" d JOIN "Job" c ON c.id=d."duplicateOfId"
 WHERE d."dedupeKey" IS NOT NULL AND c."isExpired" AND NOT d."isExpired" LIMIT 500`;
  return resolveDuplicates(client, keys.map((k) => k.dedupeKey));
}
