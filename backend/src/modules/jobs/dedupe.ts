import type { Prisma } from '@prisma/client';
import { chooseCanonicals, type DedupeMember } from './quality.js';

type Client = Prisma.TransactionClient;
type Row = DedupeMember & { dedupeKey: string; duplicateOfId: string | null };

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
