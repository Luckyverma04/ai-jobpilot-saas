import { Router } from 'express';
import type { Prisma } from '@prisma/client';
import {
  DiscoveryPlatform,
  PublicJobQuerySchema,
  PublicJobsResponseSchema,
  SEO_CITIES,
  SEO_ROLES,
  toPublicHttpsUrl,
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

function roleFilter(slug: string | undefined): {
  filter: Prisma.JobWhereInput | null;
  label: string | null;
} {
  const role = SEO_ROLES.find((r) => r.slug === slug);
  if (!role) return { filter: null, label: null };
  return {
    label: role.label,
    // Title only: descriptions and skill lists mention other roles ("reports to the software
    // engineering lead"), which put product manager listings on engineer pages.
    filter: {
      OR: [...role.terms, role.label].map((t) => ({ title: ciContains(t) })),
    },
  };
}

function cityFilter(slug: string | undefined): {
  filter: Prisma.JobWhereInput | null;
  label: string | null;
} {
  const city = SEO_CITIES.find((c) => c.slug === slug);
  if (!city) return { filter: null, label: null };
  if (city.slug === 'remote-india') {
    return {
      label: city.label,
      filter: {
        OR: [
          { location: ciContains('remote') },
          { searchIndia: true, location: ciContains('remote') },
          { location: ciContains('india') },
        ],
      },
    };
  }
  return {
    label: city.label,
    filter: {
      OR: city.terms.map((t) => ({ location: ciContains(t) })),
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
      // DB count: may include rows dropped below for lacking a usable https link.
      total,
      items: rows.flatMap((row) => {
        // Feed-supplied links end up as hrefs on our own domain, so only https is published.
        const jobUrl = toPublicHttpsUrl(row.jobUrl);
        const applyUrl = toPublicHttpsUrl(row.applyUrl);
        const link = applyUrl ?? jobUrl;
        if (!link) return [];
        return {
          id: row.id,
          title: row.title,
          companyName: row.company?.name ?? 'Hiring company',
          location: row.location,
          employmentType: row.employmentType,
          experienceLevel: row.experienceLevel,
          postedAt: row.postedAt ? row.postedAt.toISOString() : null,
          skills: row.skills.slice(0, 8),
          jobUrl: jobUrl ?? link,
          applyUrl: link,
          sourcePlatform: row.sourcePlatform,
          salaryLabel: salaryNormalized(row)?.label ?? null,
          noticePeriodDays: row.noticePeriodDays,
          fresherFriendly: row.fresherFriendly,
          campusDrive: row.campusDrive,
        };
      }),
      generatedAt: new Date().toISOString(),
    });
  }),
);
