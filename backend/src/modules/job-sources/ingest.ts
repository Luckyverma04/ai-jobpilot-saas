import { indexedFields } from '../jobs/priority.js';
import { deadlineFields } from '../jobs/deadline.js';
import { promoteDuplicates, resolveDuplicates } from '../jobs/dedupe.js';
import { REPORTED_REASON } from '../jobs/quality.js';
import { createHash, randomUUID } from 'node:crypto';
import type { JobSource } from '@prisma/client';
import type { NormalizedJobInput } from '@jobpilot/shared';
import { logger } from '../../config/logger.js';
import { db } from '../auth/session.js';
import { normalizeKey } from './connectors.js';
import { FeedError } from './http.js';

export function fingerprint(job: NormalizedJobInput) {
  const url = new URL(job.applyUrl);
  url.hash = '';
  for (const key of [...url.searchParams.keys()])
    if (/^(utm_|gh_src$|ref$|source$|lever-source$)/i.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  return createHash('sha256')
    .update(
      JSON.stringify([
        normalizeKey(job.companyName ?? ''),
        normalizeKey(job.title),
        normalizeKey(job.location ?? ''),
        url.href.replace(/\/$/, ''),
      ]),
    )
    .digest('hex');
}
export async function ingest(
  source: JobSource,
  jobs: NormalizedJobInput[],
  options?: {
    allowExpiration?: boolean;
    invalidCount?: number;
    /** Admin-reviewed batch for a source that is deliberately never synced. */
    reviewed?: boolean;
  },
) {
  const sourceId = source.id;
  const unique = new Map<string, NormalizedJobInput>();
  const external = new Map<string, string>();
  for (const job of jobs) {
    const key = fingerprint(job);
    const previous = external.get(job.externalId);
    if (previous && previous !== key) {
      logger.warn(
        { sourceId, externalId: job.externalId },
        'Skipping conflicting duplicate externalId in batch',
      );
      continue;
    }
    external.set(job.externalId, key);
    if (!unique.has(key)) unique.set(key, job);
  }
  return db().$transaction(
    async (tx) => {
      const now = new Date();
      const dedupCount = Math.max(0, jobs.length - unique.size);
      // Abort instead of committing results from an outdated source configuration.
      const claim = await tx.jobSource.updateMany({
        where: {
          id: sourceId,
          ...(options?.reviewed ? {} : { isActive: true }),
          updatedAt: source.updatedAt,
        },
        data: {
          healthStatus: 'HEALTHY',
          lastSyncedAt: now,
          lastSuccessAt: now,
          lastError: null,
          missingCredentialState: null,
          successfulSyncCount: { increment: 1 },
          lastFetchedCount: jobs.length,
          lastInvalidCount: options?.invalidCount ?? 0,
          lastDuplicateCount: dedupCount,
        },
      });
      if (!claim.count) throw new FeedError('Source changed during sync');
      const names = new Map<string, string>();
      for (const job of unique.values())
        if (job.companyName) names.set(normalizeKey(job.companyName), job.companyName);
      if (names.size)
        await tx.company.createMany({
          data: [...names].map(([normalizedName, name]) => ({ normalizedName, name })),
          skipDuplicates: true,
        });
      const companies = await tx.company.findMany({
        where: { normalizedName: { in: [...names.keys()] } },
        select: { id: true, normalizedName: true },
      });
      const ids = new Map(companies.map((c) => [c.normalizedName, c.id]));
      const existing = await tx.job.findMany({
        where: { OR: [{ sourceId }, { fingerprint: { in: [...unique.keys()] } }] },
        select: { id: true, externalId: true, sourceId: true, fingerprint: true, isExpired: true },
      });
      const byKey = new Map(existing.map((row) => [row.fingerprint, row]));
      const byId = new Map(
        existing.filter((r) => r.sourceId === sourceId).map((row) => [row.externalId, row]),
      );
      const keep = new Set<string>();
      const rows = [];
      let createdCount = 0,
        updatedCount = 0;
      for (const [hash, job] of unique) {
        const match = byKey.get(hash);
        const prior = byId.get(job.externalId);
        if (match && match.sourceId !== sourceId && !match.isExpired) {
          if (prior) keep.add(prior.id);
          continue;
        }
        if (prior && match && prior.id !== match.id) {
          keep.add(prior.id);
          if (match.sourceId === sourceId) keep.add(match.id);
          logger.warn(
            { sourceId, externalId: job.externalId },
            'Skipping conflicting catalog identity',
          );
          continue;
        }
        const row = prior ?? match;
        const id = row?.id ?? randomUUID();
        if (keep.has(id)) continue;
        keep.add(id);
        if (row) updatedCount++;
        else createdCount++;
        const { companyName, companySlug, applicationDeadline: _explicit, ...fields } = job;
        rows.push({
          ...fields,
          ...indexedFields({ ...fields, companyName }),
          ...deadlineFields(job, now),
          id,
          sourceId,
          companyId: companyName ? ids.get(normalizeKey(companyName)) : null,
          fingerprint: hash,
          isExpired: false,
          expiresAt: null,
          lastSeenAt: now,
          riskEscalated: false,
          createdAt: now,
          updatedAt: now,
        });
      }
      // Parameterized, set-based writes keep network round trips bounded on Neon.
      // Explicit column list omits generated columns such as "searchDocument" (Phase 38A).
      for (let i = 0; i < rows.length; i += 200) {
        const batch = JSON.stringify(rows.slice(i, i + 200));
        await tx.$executeRaw`INSERT INTO "Job" ("id","sourceId","externalId","companyId","title","location","salaryMin","salaryMax","salaryCurrency","employmentType","experienceLevel","description","skills","requirements","postedAt","jobUrl","applyUrl","sourcePlatform","atsIdentifier","fingerprint","isExpired","expiresAt","searchRank","searchIndia","searchBand","searchTags","riskLevel","riskReasons","riskEscalated","salaryPeriod","salaryMinInrYearly","salaryMaxInrYearly","noticePeriodDays","fresherFriendly","campusDrive","dedupeKey","searchVersion","lastSeenAt","applicationDeadline","deadlineSource","createdAt","updatedAt")
 SELECT "id","sourceId","externalId","companyId","title","location","salaryMin","salaryMax","salaryCurrency","employmentType","experienceLevel","description","skills","requirements","postedAt","jobUrl","applyUrl","sourcePlatform","atsIdentifier","fingerprint","isExpired","expiresAt","searchRank","searchIndia","searchBand","searchTags","riskLevel","riskReasons","riskEscalated","salaryPeriod","salaryMinInrYearly","salaryMaxInrYearly","noticePeriodDays","fresherFriendly","campusDrive","dedupeKey","searchVersion","lastSeenAt","applicationDeadline","deadlineSource","createdAt","updatedAt" FROM jsonb_populate_recordset(NULL::"Job",${batch}::jsonb)
 ON CONFLICT ("id") DO UPDATE SET
 "searchRank"=EXCLUDED."searchRank","searchIndia"=EXCLUDED."searchIndia",
 "searchBand"=EXCLUDED."searchBand","searchTags"=EXCLUDED."searchTags",
 "riskLevel"=CASE WHEN "Job"."riskEscalated" THEN 'HIGH' ELSE EXCLUDED."riskLevel" END,
 "riskReasons"=CASE WHEN "Job"."riskEscalated" THEN array_append(array_remove(EXCLUDED."riskReasons",${REPORTED_REASON}::text),${REPORTED_REASON}::text) ELSE EXCLUDED."riskReasons" END,
 "salaryPeriod"=EXCLUDED."salaryPeriod","salaryMinInrYearly"=EXCLUDED."salaryMinInrYearly",
 "salaryMaxInrYearly"=EXCLUDED."salaryMaxInrYearly","noticePeriodDays"=EXCLUDED."noticePeriodDays",
 "fresherFriendly"=EXCLUDED."fresherFriendly","campusDrive"=EXCLUDED."campusDrive","dedupeKey"=EXCLUDED."dedupeKey",
 "searchVersion"=EXCLUDED."searchVersion","lastSeenAt"=EXCLUDED."lastSeenAt",
 "applicationDeadline"=coalesce(EXCLUDED."applicationDeadline","Job"."applicationDeadline"),
 "deadlineSource"=CASE WHEN EXCLUDED."applicationDeadline" IS NULL THEN "Job"."deadlineSource" ELSE EXCLUDED."deadlineSource" END,
 "sourceId"=EXCLUDED."sourceId","externalId"=EXCLUDED."externalId","companyId"=EXCLUDED."companyId",
 "title"=EXCLUDED."title","location"=EXCLUDED."location","salaryMin"=EXCLUDED."salaryMin",
 "salaryMax"=EXCLUDED."salaryMax","salaryCurrency"=EXCLUDED."salaryCurrency",
 "employmentType"=EXCLUDED."employmentType","experienceLevel"=EXCLUDED."experienceLevel",
 "description"=EXCLUDED."description","skills"=EXCLUDED."skills","requirements"=EXCLUDED."requirements",
 "postedAt"=EXCLUDED."postedAt","jobUrl"=EXCLUDED."jobUrl","applyUrl"=EXCLUDED."applyUrl",
 "sourcePlatform"=EXCLUDED."sourcePlatform","atsIdentifier"=EXCLUDED."atsIdentifier",
 "fingerprint"=EXCLUDED."fingerprint","isExpired"=false,"expiresAt"=NULL,"updatedAt"=EXCLUDED."updatedAt"`;
      }
      const allowExpire = options?.allowExpiration !== false;
      const expired = allowExpire
        ? await tx.job.updateMany({
            // Aggregators show a moving first page, not a complete company snapshot.
            where: {
              sourceId,
              isExpired: false,
              id: { notIn: [...keep] },
              ...([
                'ADZUNA_IN',
                'JOOBLE',
                'JSEARCH',
                'CAREERJET_IN',
                'THE_MUSE',
                'ARBEITNOW',
                'HIMALAYAS',
                'JOBICY',
                'REMOTEOK',
                'WEWORKREMOTELY',
                'HN_HIRING',
              ].includes(source.type) ||
              (source.type === 'PUBLIC_FEED' &&
                [
                  'www.themuse.com',
                  'themuse.com',
                  'jooble.org',
                  'in.jooble.org',
                  'jsearch.p.rapidapi.com',
                  'api.openwebninja.com',
                ].includes(new URL(source.baseUrl).hostname))
                ? { updatedAt: { lt: new Date(now.getTime() - 7 * 86400000) } }
                : {}),
            },
            data: { isExpired: true, expiresAt: now },
          })
        : { count: 0 };
      // Merge cross-source duplicates of everything touched here, then promote where a canonical expired.
      await resolveDuplicates(
        tx,
        rows.map((row) => row.dedupeKey),
      );
      if (expired.count) await promoteDuplicates(tx);
      return {
        createdCount,
        updatedCount,
        deduplicatedCount: jobs.length - createdCount - updatedCount,
        expiredCount: expired.count,
      };
    },
    { timeout: 60000 },
  );
}
