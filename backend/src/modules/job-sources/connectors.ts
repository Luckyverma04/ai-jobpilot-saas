import { z } from 'zod';
import { convert } from 'html-to-text';
import { setTimeout as delay } from 'node:timers/promises';
import {
  type DiscoveryPlatform,
  type NormalizedJobInput,
  NormalizedJobInputSchema,
  PublicFeedItemSchema,
  EmploymentType,
  ExperienceLevel,
} from '@jobpilot/shared';
import { readJson, readText, publicUrl, FeedError } from './http.js';

export type Source = { name: string; baseUrl: string; type: DiscoveryPlatform };
export interface JobSourceConnector {
  url(board: string): string;
  normalize(payload: unknown, source: Source): NormalizedJobInput[];
  fetch(source: Source): Promise<NormalizedJobInput[]>;
}
const identifier = z.union([z.string().trim().min(1), z.number().int()]).transform(String);
const str = z.string().nullish();
const number = z.number().nullish();
const tags = z.array(z.string()).nullish();
const lines = (v: string) =>
  v
    .split(/\n+/)
    .map((x) => x.replace(/^\s*[-*•]\s*/, '').trim())
    .filter(Boolean);
function plain(value: string | null | undefined) {
  if (!value) return '';
  const options = {
    wordwrap: false as const,
    selectors: [
      { selector: 'a', options: { ignoreHref: true } },
      { selector: 'img', format: 'skip' },
    ],
  };
  const first = convert(value, options);
  return (/&lt;\/?[a-z]/i.test(value) ? convert(first, options) : first).trim();
}
function requirements(description: string) {
  const entries = lines(description);
  const start = entries.findIndex((s) =>
    /^(requirements|qualifications|what you.ll need|what we.re looking for|minimum qualifications|required skills)[: ]*$/i.test(
      s,
    ),
  );
  if (start < 0) return [];
  return entries
    .slice(start + 1)
    .join('\n')
    .split(/\n(?:benefits|responsibilities|about us|what we offer)\b/i)[0]!
    .split('\n')
    .filter(Boolean);
}
function skills(description: string) {
  const line = lines(description).find((s) => /^(?:skills|technologies|tech stack)\s*:/i.test(s));
  return (
    line
      ?.split(':')
      .slice(1)
      .join(':')
      .split(/[,;|]/)
      .map((s) => s.trim())
      .filter(Boolean) ?? []
  );
}
function work(value: string | null | undefined) {
  const key = value?.replace(/[^a-z]/gi, '').toLowerCase();
  if (key === 'intern') return EmploymentType.INTERNSHIP;
  if (key === 'temporary') return null;
  return (
    Object.values(EmploymentType).find((v) => v.replace('_', '').toLowerCase() === key) ?? null
  );
}
function level(title: string) {
  if (/\b(senior|sr)\b/i.test(title)) return ExperienceLevel.SENIOR;
  if (/\blead\b/i.test(title)) return ExperienceLevel.LEAD;
  if (/\bmid[ -]level\b/i.test(title)) return ExperienceLevel.MID;
  if (/\b(entry[ -]level|junior|jr|intern)\b/i.test(title)) return ExperienceLevel.ENTRY;
  return null;
}
export const normalizeKey = (v: string) =>
  v.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
export const slug = (s: string) =>
  normalizeKey(s)
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '') || normalizeKey(s);
function date(v: string | number | null | undefined) {
  if (v == null) return null;
  return new Date(v).toISOString();
}
type Posting = Partial<NormalizedJobInput> &
  Pick<NormalizedJobInput, 'externalId' | 'title' | 'jobUrl' | 'description'> & {
    workplace?: string | null;
  };
export function normalize(s: Source, row: Posting) {
  const companyName = row.companyName || s.name;
  const mode = row.workplace?.toLowerCase().replace('-', '');
  const label =
    mode === 'remote' ? 'Remote' : mode === 'hybrid' ? 'Hybrid' : mode === 'onsite' ? 'Onsite' : '';
  const location =
    [row.location, label && !row.location?.toLowerCase().includes(label.toLowerCase()) ? label : '']
      .filter(Boolean)
      .join(' · ') || null;
  const description = row.description.trim();
  return NormalizedJobInputSchema.parse({
    externalId: row.externalId,
    title: row.title,
    companyName,
    companySlug: slug(companyName),
    location,
    salaryMin: row.salaryMin ?? null,
    salaryMax: row.salaryMax ?? null,
    salaryCurrency: row.salaryCurrency?.toUpperCase() ?? null,
    employmentType: row.employmentType ?? null,
    experienceLevel: row.experienceLevel ?? level(row.title),
    description,
    skills: row.skills ?? skills(description),
    requirements: row.requirements ?? requirements(description),
    postedAt: row.postedAt ?? null,
    jobUrl: publicUrl(row.jobUrl).href,
    applyUrl: publicUrl(row.applyUrl || row.jobUrl).href,
    sourcePlatform: s.type,
    atsIdentifier: [
      'PUBLIC_FEED',
      'REMOTIVE',
      'ARBEITNOW',
      'ADZUNA_IN',
      'HIMALAYAS',
      'JOBICY',
      'REMOTEOK',
      'WEWORKREMOTELY',
      'HN_HIRING',
    ].includes(s.type)
      ? null
      : boardOf(s),
  });
}
abstract class Connector implements JobSourceConnector {
  abstract url(board: string): string;
  abstract normalize(payload: unknown, source: Source): NormalizedJobInput[];
  async fetch(s: Source) {
    return this.normalize(await readJson(s.baseUrl, AbortSignal.timeout(15000)), s);
  }
}
const greenhouse = z.object({
  jobs: z.array(
    z.object({
      id: identifier,
      title: z.string(),
      absolute_url: z.string(),
      content: str,
      company_name: str,
      first_published: str,
      location: z.object({ name: str }).nullish(),
      departments: z.array(z.object({ name: str })).nullish(),
      metadata: z.array(z.object({ name: z.string(), value: z.unknown() })).nullish(),
      skills: tags,
    }),
  ),
  meta: z.object({ total: z.number().optional() }).optional(),
});
export class GreenhouseConnector extends Connector {
  url(board: string) {
    return 'https://boards-api.greenhouse.io/v1/boards/' + board + '/jobs?content=true';
  }
  normalize(input: unknown, s: Source) {
    const { jobs, meta } = greenhouse.parse(input);
    if (meta?.total != null && meta.total !== jobs.length)
      throw new FeedError('Incomplete Greenhouse result');
    return jobs.map((j) => {
      const department = j.departments
        ?.map((d) => d.name)
        .filter(Boolean)
        .join(', ');
      const metadata = (key: RegExp) => j.metadata?.find((m) => key.test(m.name))?.value;
      const skillList = metadata(/^skills$/i);
      const employment = metadata(/employment type|commitment/i);
      return normalize(s, {
        externalId: j.id,
        title: j.title,
        companyName: j.company_name,
        location: j.location?.name,
        description: [department ? 'Department: ' + department : '', plain(j.content)]
          .filter(Boolean)
          .join('\n\n'),
        skills:
          j.skills ??
          (Array.isArray(skillList)
            ? z.array(z.string()).parse(skillList)
            : typeof skillList === 'string'
              ? skillList
                  .split(',')
                  .map((t) => t.trim())
                  .filter(Boolean)
              : undefined),
        employmentType: work(typeof employment === 'string' ? employment : null),
        jobUrl: j.absolute_url,
        postedAt: date(j.first_published),
      });
    });
  }
}
const lever = z.array(
  z.object({
    id: identifier,
    text: z.string(),
    categories: z.object({ location: str, commitment: str }).nullish(),
    hostedUrl: z.string(),
    applyUrl: str,
    createdAt: z.union([z.number(), z.string()]).nullish(),
    workplaceType: str,
    descriptionPlain: str,
    description: str,
    additionalPlain: str,
    lists: z.array(z.object({ text: str, content: str })).nullish(),
    salaryRange: z.object({ min: number, max: number, currency: str, interval: str }).nullish(),
    skills: tags,
  }),
);
export class LeverConnector extends Connector {
  url(board: string) {
    return 'https://api.lever.co/v0/postings/' + board + '?mode=json';
  }
  normalize(input: unknown, s: Source) {
    return lever.parse(input).map((j) => {
      const lists = j.lists ?? [];
      const salary = j.salaryRange;
      const description = [
        j.descriptionPlain || plain(j.description),
        ...lists.map((l) => [plain(l.text), plain(l.content)].join('\n')),
        j.additionalPlain,
        salary?.interval ? 'Pay interval: ' + salary.interval : null,
      ]
        .filter(Boolean)
        .join('\n\n');
      const req = lists
        .filter((l) => /require|qualif|skills|what you.ll need/i.test(l.text ?? ''))
        .flatMap((l) => lines(plain(l.content)));
      return normalize(s, {
        externalId: j.id,
        title: j.text,
        location: j.categories?.location,
        employmentType: work(j.categories?.commitment),
        workplace: j.workplaceType,
        salaryMin: salary?.min,
        salaryMax: salary?.max,
        salaryCurrency: salary?.currency,
        description,
        requirements: req.length ? req : undefined,
        skills: j.skills ?? undefined,
        jobUrl: j.hostedUrl,
        applyUrl: j.applyUrl ?? j.hostedUrl,
        postedAt: date(j.createdAt),
      });
    });
  }
  override async fetch(s: Source) {
    const signal = AbortSignal.timeout(15000),
      budget = { remaining: 12 * 1024 * 1024 };
    const jobs: NormalizedJobInput[] = [];
    for (let page = 0; page < 50; page++) {
      if (page) await delay(400, undefined, { signal });
      const batch = this.normalize(
        await readJson(s.baseUrl + '&limit=100&skip=' + page * 100, signal, budget),
        s,
      );
      jobs.push(...batch);
      if (batch.length < 100) return jobs;
    }
    throw new FeedError('Lever pagination limit reached');
  }
}
const component = z.object({
  compensationType: str,
  currencyCode: str,
  minValue: number,
  maxValue: number,
  interval: str,
});
const ashby = z.object({
  jobs: z.array(
    z.object({
      id: identifier,
      title: z.string(),
      location: str,
      isRemote: z.boolean().nullish(),
      isListed: z.boolean().optional(),
      workplaceType: str,
      employmentType: str,
      publishedAt: str,
      descriptionPlain: str,
      descriptionHtml: str,
      jobUrl: z.string(),
      applyUrl: str,
      skills: tags,
      compensation: z
        .object({
          summaryComponents: z.array(component).nullish(),
          compensationTierSummary: str,
          compensationTiers: z
            .array(z.object({ components: z.array(component).nullish() }))
            .nullish(),
        })
        .nullish(),
    }),
  ),
});
export class AshbyConnector extends Connector {
  url(board: string) {
    return 'https://api.ashbyhq.com/posting-api/job-board/' + board + '?includeCompensation=true';
  }
  normalize(input: unknown, s: Source) {
    return ashby
      .parse(input)
      .jobs.filter((j) => j.isListed !== false)
      .map((j) => {
        const pay = j.compensation;
        const salary = (
          pay?.summaryComponents ??
          (pay?.compensationTiers?.length === 1 ? pay.compensationTiers[0]?.components : [])
        )?.find((c) => c.compensationType === 'Salary');
        return normalize(s, {
          externalId: j.id,
          title: j.title,
          location: j.location,
          workplace: j.workplaceType || (j.isRemote ? 'Remote' : null),
          employmentType: work(j.employmentType),
          postedAt: date(j.publishedAt),
          description: [
            j.descriptionPlain || plain(j.descriptionHtml),
            pay?.compensationTierSummary,
            salary?.interval ? 'Pay interval: ' + salary.interval : null,
          ]
            .filter(Boolean)
            .join('\n\n'),
          skills: j.skills ?? undefined,
          salaryMin: salary?.minValue,
          salaryMax: salary?.maxValue,
          salaryCurrency: salary?.currencyCode,
          jobUrl: j.jobUrl,
          applyUrl: j.applyUrl ?? j.jobUrl,
        });
      });
  }
}
const feed = z.union([
  z.array(PublicFeedItemSchema),
  z.object({ jobs: z.array(PublicFeedItemSchema) }).strict(),
]);
export class PublicJsonFeedConnector extends Connector {
  url(value: string) {
    return publicUrl(value).href;
  }
  normalize(input: unknown, s: Source) {
    const data = feed.parse(input);
    return (Array.isArray(data) ? data : data.jobs).map(({ remote, ...j }) =>
      normalize(s, {
        ...j,
        description: plain(j.description),
        workplace: remote ? 'Remote' : null,
      }),
    );
  }
}
import { env } from '../../config/env.js';
const place = z.object({ city: str, region: str, country: str, remote: z.boolean().nullish() });
const address = (v: z.infer<typeof place> | null | undefined) =>
  [v?.city, v?.region, v?.country].filter(Boolean).join(', ');
const smart = z.object({
  totalFound: z.number().int().optional(),
  content: z.array(
    z.object({
      id: identifier,
      name: z.string(),
      releasedDate: str,
      company: z.object({ name: str }).optional(),
      location: place.nullish(),
      typeOfEmployment: z.object({ label: str }).nullish(),
    }),
  ),
});
export class SmartRecruitersConnector extends Connector {
  url(b: string) {
    return 'https://api.smartrecruiters.com/v1/companies/' + b + '/postings';
  }
  normalize(p: unknown, s: Source) {
    return smart.parse(p).content.map((j) =>
      normalize(s, {
        externalId: j.id,
        title: j.name,
        companyName: j.company?.name || s.name,
        description: '',
        location: address(j.location),
        workplace: j.location?.remote ? 'remote' : null,
        employmentType: work(j.typeOfEmployment?.label),
        postedAt: date(j.releasedDate),
        jobUrl: 'https://jobs.smartrecruiters.com/' + boardOf(s) + '/' + encodeURIComponent(j.id),
      }),
    );
  }
  override async fetch(s: Source) {
    const out: NormalizedJobInput[] = [],
      signal = AbortSignal.timeout(20000),
      budget = { remaining: 12 * 1024 * 1024 };
    while (out.length < 5000) {
      const page = smart.parse(
        await readJson(s.baseUrl + '?limit=100&offset=' + out.length, signal, budget),
      );
      out.push(...this.normalize(page, s));
      if (page.totalFound === undefined || out.length >= page.totalFound) return out;
      if (!page.content.length) break;
    }
    throw new FeedError('Incomplete SmartRecruiters feed');
  }
}
export class WorkableConnector extends Connector {
  url(b: string) {
    return 'https://apply.workable.com/api/v1/widget/accounts/' + b;
  }
  normalize(p: unknown, s: Source) {
    return z
      .object({
        jobs: z.array(
          z.object({
            shortcode: identifier,
            title: z.string(),
            url: str,
            shortlink: str,
            application_url: str,
            description: str,
            published_on: str,
            location: z.union([place, z.string()]).nullish(),
            employment_type: str,
          }),
        ),
      })
      .parse(p)
      .jobs.map((j) =>
        normalize(s, {
          externalId: j.shortcode,
          title: j.title,
          jobUrl:
            j.url ||
            j.shortlink ||
            j.application_url ||
            'https://apply.workable.com/' +
              boardOf(s) +
              '/j/' +
              encodeURIComponent(j.shortcode) +
              '/',
          applyUrl: j.application_url || undefined,
          description: plain(j.description),
          postedAt: date(j.published_on),
          location: typeof j.location === 'string' ? j.location : address(j.location),
          employmentType: work(j.employment_type),
        }),
      );
  }
}
const listing = z.object({
  title: z.string(),
  description: z.string(),
  company_name: z.string(),
  url: z.string(),
  tags,
});
export class RemotiveConnector extends Connector {
  url() {
    return 'https://remotive.com/api/remote-jobs?category=software-dev';
  }
  normalize(p: unknown, s: Source) {
    return z
      .object({
        jobs: z.array(
          listing.extend({
            id: identifier,
            publication_date: str,
            candidate_required_location: str,
            job_type: str,
          }),
        ),
      })
      .parse(p)
      .jobs.map((j) =>
        normalize(s, {
          externalId: j.id,
          title: j.title,
          companyName: j.company_name,
          description: plain(j.description),
          jobUrl: j.url,
          location: j.candidate_required_location,
          workplace: 'remote',
          employmentType: work(j.job_type),
          postedAt: date(j.publication_date),
        }),
      );
  }
}
export class ArbeitnowConnector extends Connector {
  url() {
    return 'https://www.arbeitnow.com/api/job-board-api';
  }
  normalize(p: unknown, s: Source) {
    return z
      .object({
        data: z.array(
          listing.extend({
            slug: identifier,
            created_at: number,
            location: str,
            remote: z.boolean(),
          }),
        ),
      })
      .parse(p)
      .data.map((j) =>
        normalize(s, {
          externalId: j.slug,
          title: j.title,
          companyName: j.company_name,
          description: plain(j.description),
          jobUrl: j.url,
          location: j.location,
          workplace: j.remote ? 'remote' : null,
          postedAt: date(j.created_at ? j.created_at * 1000 : null),
        }),
      );
  }
}
export const adzunaMissing = 'Adzuna India needs ADZUNA_APP_ID and ADZUNA_APP_KEY.';
export class AdzunaIndiaConnector extends Connector {
  url() {
    return 'https://api.adzuna.com/v1/api/jobs/in/search/1';
  }
  override async fetch(s: Source) {
    if (!env.ADZUNA_APP_ID || !env.ADZUNA_APP_KEY) throw new FeedError(adzunaMissing);
    const url = new URL(this.url());
    url.search = new URLSearchParams({
      app_id: env.ADZUNA_APP_ID,
      app_key: env.ADZUNA_APP_KEY,
      what: 'software',
      results_per_page: '50',
    }).toString();
    return this.normalize(await readJson(url.href, AbortSignal.timeout(15000)), s);
  }
  normalize(p: unknown, s: Source) {
    const label = z.object({ display_name: z.string() });
    return z
      .object({
        results: z.array(
          z.object({
            id: identifier,
            title: z.string(),
            description: z.string(),
            company: label,
            location: label,
            redirect_url: z.string(),
            created: str,
          }),
        ),
      })
      .parse(p)
      .results.map((j) =>
        normalize(s, {
          externalId: j.id,
          title: plain(j.title),
          companyName: j.company.display_name,
          description: plain(j.description),
          jobUrl: j.redirect_url,
          location: j.location.display_name,
          postedAt: date(j.created),
        }),
      );
  }
}
const decodeXml = (v: string) =>
  v
    .replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/i, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .trim();
const xmlTag = (item: string, tag: string) => {
  const m = item.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i'));
  return m ? decodeXml(m[1]!) : '';
};
export class HimalayasConnector extends Connector {
  url() {
    return 'https://himalayas.app/jobs/api?limit=50';
  }
  normalize(p: unknown, s: Source) {
    return z
      .object({
        jobs: z.array(
          z.object({
            guid: str,
            id: identifier.optional(),
            title: z.string(),
            companyName: str,
            description: str,
            excerpt: str,
            applicationLink: str,
            categories: tags,
            locationRestrictions: z.array(z.string()).nullish(),
            employmentType: str,
            pubDate: z.union([z.number(), z.string()]).nullish(),
            minSalary: number,
            maxSalary: number,
            currency: str,
          }),
        ),
      })
      .parse(p)
      .jobs.map((j) => {
        const jobUrl = j.applicationLink || j.guid || 'https://himalayas.app/jobs';
        return normalize(s, {
          externalId: j.id || j.guid || jobUrl,
          title: plain(j.title),
          companyName: j.companyName || s.name,
          description: plain(j.description || j.excerpt || j.title),
          jobUrl,
          applyUrl: j.applicationLink || jobUrl,
          location: j.locationRestrictions?.length
            ? j.locationRestrictions.join(', ')
            : 'Worldwide',
          workplace: 'remote',
          employmentType: work(j.employmentType),
          skills: j.categories?.slice(0, 12) ?? undefined,
          salaryMin: j.minSalary == null ? null : Math.floor(j.minSalary),
          salaryMax: j.maxSalary == null ? null : Math.ceil(j.maxSalary),
          salaryCurrency: j.currency,
          postedAt: date(
            typeof j.pubDate === 'number' && j.pubDate < 1e12 ? j.pubDate * 1000 : j.pubDate,
          ),
        });
      });
  }
}
export class JobicyConnector extends Connector {
  url() {
    return 'https://jobicy.com/api/v2/remote-jobs?count=50&tag=dev';
  }
  normalize(p: unknown, s: Source) {
    return z
      .object({
        jobs: z.array(
          z.object({
            id: identifier,
            url: z.string(),
            jobTitle: z.string(),
            companyName: str,
            jobIndustry: z.union([z.string(), z.array(z.string())]).nullish(),
            jobType: z.union([z.string(), z.array(z.string())]).nullish(),
            jobGeo: str,
            jobDescription: str,
            jobExcerpt: str,
            pubDate: str,
            annualSalaryMin: z.union([z.number(), z.string()]).nullish(),
            annualSalaryMax: z.union([z.number(), z.string()]).nullish(),
            salaryCurrency: str,
          }),
        ),
      })
      .parse(p)
      .jobs.map((j) => {
        const kind = Array.isArray(j.jobType) ? j.jobType[0] : j.jobType;
        const min =
          j.annualSalaryMin != null && j.annualSalaryMin !== '' ? Number(j.annualSalaryMin) : null;
        const max =
          j.annualSalaryMax != null && j.annualSalaryMax !== '' ? Number(j.annualSalaryMax) : null;
        return normalize(s, {
          externalId: j.id,
          title: plain(j.jobTitle),
          companyName: j.companyName || s.name,
          description: plain(j.jobDescription || j.jobExcerpt || j.jobTitle),
          jobUrl: j.url,
          location: j.jobGeo || 'Anywhere',
          workplace: 'remote',
          employmentType: work(kind),
          postedAt: date(j.pubDate),
          salaryMin: min != null && Number.isFinite(min) ? Math.round(min) : null,
          salaryMax: max != null && Number.isFinite(max) ? Math.round(max) : null,
          salaryCurrency:
            j.salaryCurrency && /^[A-Za-z]{3}$/.test(j.salaryCurrency) ? j.salaryCurrency : null,
        });
      });
  }
}
export class RemoteOkConnector extends Connector {
  url() {
    return 'https://remoteok.com/api';
  }
  normalize(p: unknown, s: Source) {
    const rawItems = z.array(z.record(z.string(), z.unknown())).parse(p);
    const entrySchema = z.object({
      id: identifier,
      slug: str,
      date: str,
      epoch: z.union([z.number(), z.string()]).nullish(),
      company: str,
      position: z.string().min(1),
      tags: tags,
      description: str,
      location: str,
      apply_url: str,
      url: str,
      salary_min: number,
      salary_max: number,
    });
    const out: NormalizedJobInput[] = [];
    for (const raw of rawItems) {
      if (!raw.position || !raw.id) continue;
      const parsed = entrySchema.safeParse(raw);
      if (!parsed.success) continue;
      const j = parsed.data;
      const link = j.url?.startsWith('http')
        ? j.url
        : j.url?.startsWith('/')
          ? 'https://remoteok.com' + j.url
          : 'https://remoteok.com/remote-jobs/' + (j.slug || j.id);
      const min = j.salary_min && j.salary_min > 0 ? Math.round(j.salary_min) : null;
      const max = j.salary_max && j.salary_max >= (min ?? 0) ? Math.round(j.salary_max) : null;
      out.push(
        normalize(s, {
          externalId: j.id,
          title: plain(j.position),
          companyName: j.company || s.name,
          description: plain(j.description || j.position),
          skills: j.tags?.slice(0, 15) ?? undefined,
          location: j.location || 'Worldwide',
          workplace: 'remote',
          jobUrl: link,
          applyUrl: j.apply_url && /^https:\/\//i.test(j.apply_url) ? j.apply_url : link,
          salaryMin: min,
          salaryMax: max,
          salaryCurrency: min != null || max != null ? 'USD' : null,
          postedAt: date(j.date),
        }),
      );
    }
    return out;
  }
}
export class WeWorkRemotelyConnector extends Connector {
  url() {
    return 'https://weworkremotely.com/categories/remote-full-stack-programming-jobs.rss';
  }
  override async fetch(s: Source) {
    return this.normalize(
      await readText(s.baseUrl, AbortSignal.timeout(15000), 12 * 1024 * 1024),
      s,
    );
  }
  normalize(p: unknown, s: Source) {
    const xml = z.string().parse(p);
    const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
    const out: NormalizedJobInput[] = [];
    for (const match of items.slice(0, 100)) {
      const body = match[1]!;
      const rawTitle = plain(xmlTag(body, 'title'));
      const link = xmlTag(body, 'link') || xmlTag(body, 'guid');
      if (!rawTitle || !/^https:\/\//i.test(link)) continue;
      const splitAt = rawTitle.indexOf(': ');
      const companyName = splitAt > 0 ? rawTitle.slice(0, splitAt).trim() : s.name;
      const title = splitAt > 0 ? rawTitle.slice(splitAt + 2).trim() : rawTitle;
      const region = plain(xmlTag(body, 'region')) || 'Anywhere';
      const pub = xmlTag(body, 'pubDate');
      const postedAt = pub && !Number.isNaN(Date.parse(pub)) ? new Date(pub).toISOString() : null;
      out.push(
        normalize(s, {
          externalId: xmlTag(body, 'guid') || link,
          title,
          companyName,
          description: plain(xmlTag(body, 'description')) || title,
          location: region,
          workplace: 'remote',
          jobUrl: link,
          postedAt,
        }),
      );
    }
    return out;
  }
}
export class HackerNewsHiringConnector extends Connector {
  url() {
    return 'https://hacker-news.firebaseio.com/v0/user/whoishiring.json';
  }
  override async fetch(s: Source) {
    const signal = AbortSignal.timeout(20000),
      budget = { remaining: 12 * 1024 * 1024 };
    const user = z
      .object({ submitted: z.array(z.number().int()) })
      .parse(await readJson(s.baseUrl, signal));
    let kids: number[] = [];
    for (const storyId of user.submitted.slice(0, 6)) {
      const story = z
        .object({ title: str, kids: z.array(z.number().int()).optional() })
        .parse(
          await readJson(
            'https://hacker-news.firebaseio.com/v0/item/' + storyId + '.json',
            signal,
            budget,
          ),
        );
      if (/who is hiring/i.test(story.title ?? '') && story.kids?.length) {
        kids = story.kids.slice(0, 40);
        break;
      }
    }
    const settled: PromiseSettledResult<unknown>[] = [];
    for (let start = 0; start < kids.length; start += 6)
      settled.push(
        ...(await Promise.allSettled(
          kids
            .slice(start, start + 6)
            .map((id) =>
              readJson(
                'https://hacker-news.firebaseio.com/v0/item/' + id + '.json',
                signal,
                budget,
              ),
            ),
        )),
      );
    if (!settled.some((r) => r.status === 'fulfilled'))
      throw new FeedError('Hiring thread unavailable');
    const comments = settled
      .filter((r): r is PromiseFulfilledResult<unknown> => r.status === 'fulfilled')
      .map((r) => r.value);
    return this.normalize({ comments }, s);
  }
  normalize(p: unknown, s: Source) {
    const row = z.object({
      id: identifier,
      text: str,
      time: number,
      deleted: z.boolean().optional(),
      dead: z.boolean().optional(),
    });
    const { comments } = z.object({ comments: z.array(z.unknown()) }).parse(p);
    const out: NormalizedJobInput[] = [];
    for (const raw of comments) {
      const parsed = row.safeParse(raw);
      if (!parsed.success || parsed.data.deleted || parsed.data.dead || !parsed.data.text) continue;
      const body = plain(parsed.data.text);
      if (body.length < 25) continue;
      const firstLine = body.split(/\r?\n/)[0]?.trim() ?? '';
      const parts = firstLine.split(/\s*\|\s*/).filter(Boolean);
      const companyName = parts[0]?.slice(0, 120) || 'HN Hiring';
      const title =
        parts.find((part, idx) => idx > 0 && part.length <= 120 && !/^remote$/i.test(part)) ??
        'Software Engineer';
      const location =
        parts
          .slice(1)
          .find((part) =>
            /remote|india|us|eu|uk|london|berlin|san francisco|bengaluru|ny/i.test(part),
          ) ?? (/\bremote\b/i.test(firstLine) ? 'Remote' : null);
      const hnUrl = 'https://news.ycombinator.com/item?id=' + parsed.data.id;
      const urlMatch = parsed.data.text.match(/https:\/\/[^\s"'<>]+/i)?.[0];
      let applyUrl = hnUrl;
      if (urlMatch) {
        try {
          applyUrl = publicUrl(urlMatch).href;
        } catch {
          applyUrl = hnUrl;
        }
      }
      out.push(
        normalize(s, {
          externalId: parsed.data.id,
          title,
          companyName,
          description: body,
          location,
          workplace: /\bremote\b/i.test(firstLine) ? 'remote' : null,
          jobUrl: hnUrl,
          applyUrl,
          postedAt: date(parsed.data.time ? parsed.data.time * 1000 : null),
        }),
      );
    }
    return out;
  }
}
export const registry: Record<DiscoveryPlatform, JobSourceConnector> = {
  SMARTRECRUITERS: new SmartRecruitersConnector(),
  WORKABLE: new WorkableConnector(),
  REMOTIVE: new RemotiveConnector(),
  ARBEITNOW: new ArbeitnowConnector(),
  ADZUNA_IN: new AdzunaIndiaConnector(),
  HIMALAYAS: new HimalayasConnector(),
  JOBICY: new JobicyConnector(),
  REMOTEOK: new RemoteOkConnector(),
  WEWORKREMOTELY: new WeWorkRemotelyConnector(),
  HN_HIRING: new HackerNewsHiringConnector(),
  GREENHOUSE: new GreenhouseConnector(),
  LEVER: new LeverConnector(),
  ASHBY: new AshbyConnector(),
  PUBLIC_FEED: new PublicJsonFeedConnector(),
};
export function boardOf(s: Source) {
  const parts = new URL(s.baseUrl).pathname.split('/').filter(Boolean);
  return parts.at(['GREENHOUSE', 'SMARTRECRUITERS'].includes(s.type) ? -2 : -1) ?? '';
}
