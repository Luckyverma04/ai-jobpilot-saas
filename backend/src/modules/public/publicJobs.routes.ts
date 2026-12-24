import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import {
  DiscoveryPlatform,
  PublicJobQuerySchema,
  PublicJobsResponseSchema,
  SEO_CITIES,
  SEO_ROLES,
} from '@jobpilot/shared';
import { db } from '../auth/session.js';
import { endpoint, limit } from '../../utils/endpoint.js';
import { salaryNormalized } from '../jobs/quality.js';

export const publicJobsRouter = Router();

const PUBLIC_CACHE_HEADER = 'public, s-maxage=600, stale-while-revalidate=86400';

const ciContains = (term: string) => ({
  contains: term.replace(/[\\%_]/g, (c) => '\\' + c),
  mode: 'insensitive' as const,
});

function roleFilter(rawRole: string | undefined): {
  filter: Prisma.JobWhereInput | null;
  label: string | null;
} {
  const input = rawRole?.trim();
  if (!input) return { filter: null, label: null };

  const slugMatch = SEO_ROLES.find(
    (r) => r.slug === input.toLowerCase() || r.label.toLowerCase() === input.toLowerCase(),
  );
  const terms = slugMatch ? [...slugMatch.terms, slugMatch.label] : [input];
  return {
    label: slugMatch ? slugMatch.label : input,
    filter: {
      OR: terms.flatMap((t) => [
        { title: ciContains(t) },
        { description: ciContains(t) },
        { skills: { has: t } },
      ]),
    },
  };
}

function cityFilter(rawCity: string | undefined): {
  filter: Prisma.JobWhereInput | null;
  label: string | null;
} {
  const input = rawCity?.trim();
  if (!input) return { filter: null, label: null };

  const slugMatch = SEO_CITIES.find(
    (c) => c.slug === input.toLowerCase() || c.label.toLowerCase() === input.toLowerCase(),
  );
  if (slugMatch?.slug === 'remote-india') {
    return {
      label: slugMatch.label,
      filter: {
        OR: [
          { location: ciContains('remote') },
          { searchIndia: true, location: ciContains('remote') },
          { location: ciContains('india') },
        ],
      },
    };
  }
  const terms = slugMatch ? [...slugMatch.terms] : [input];
  return {
    label: slugMatch ? slugMatch.label : input,
    filter: {
      OR: terms.map((t) => ({ location: ciContains(t) })),
    },
  };
}

publicJobsRouter.get(
  '/jobs',
  limit(60),
  endpoint(async (req, res) => {
    const query = PublicJobQuerySchema.parse(req.query);
    const { filter: rFilter, label: roleLabel } = roleFilter(query.role);
    const { filter: cFilter, label: cityLabel } = cityFilter(query.city);

    const conditions: Prisma.JobWhereInput[] = [
      { importedById: null },
      { sourcePlatform: { in: DiscoveryPlatform.options } },
      { isExpired: false },
      { duplicateOfId: null },
      { OR: [{ riskLevel: null }, { riskLevel: { not: 'HIGH' } }] },
    ];
    if (rFilter) conditions.push(rFilter);
    if (cFilter) conditions.push(cFilter);

    const where: Prisma.JobWhereInput = { AND: conditions };
    const prisma = db();

    const [total, rows] = await Promise.all([
      prisma.job.count({ where }),
      prisma.job.findMany({
        where,
        take: query.limit,
        orderBy: [{ postedAt: 'desc' }, { searchRank: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          title: true,
          location: true,
          employmentType: true,
          experienceLevel: true,
          postedAt: true,
          skills: true,
          jobUrl: true,
          applyUrl: true,
          sourcePlatform: true,
          salaryMinInrYearly: true,
          salaryMaxInrYearly: true,
          noticePeriodDays: true,
          fresherFriendly: true,
          campusDrive: true,
          company: { select: { name: true } },
        },
      }),
    ]);

    res.set('Cache-Control', PUBLIC_CACHE_HEADER);

    return PublicJobsResponseSchema.parse({
      role: roleLabel,
      city: cityLabel,
      total,
      items: rows.map((row) => ({
        id: row.id,
        title: row.title,
        companyName: row.company?.name ?? 'Hiring company',
        location: row.location,
        employmentType: row.employmentType,
        experienceLevel: row.experienceLevel,
        postedAt: row.postedAt ? row.postedAt.toISOString() : null,
        skills: row.skills.slice(0, 8),
        jobUrl: row.jobUrl,
        applyUrl: row.applyUrl,
        sourcePlatform: row.sourcePlatform,
        salaryLabel: salaryNormalized(row)?.label ?? null,
        noticePeriodDays: row.noticePeriodDays,
        fresherFriendly: row.fresherFriendly,
        campusDrive: row.campusDrive,
      })),
      generatedAt: new Date().toISOString(),
    });
  }),
);
