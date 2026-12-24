import { z } from 'zod';

export type SeoRole = {
  slug: string;
  label: string;
  terms: readonly string[];
  summary: string;
};

export type SeoCity = {
  slug: string;
  label: string;
  terms: readonly string[];
};

export const SEO_ROLES: readonly SeoRole[] = [
  {
    slug: 'software-engineer',
    label: 'Software Engineer',
    terms: ['software engineer', 'sde', 'software developer'],
    summary: 'Full-lifecycle engineering, DSA, APIs, and distributed system roles.',
  },
  {
    slug: 'backend-engineer',
    label: 'Backend Engineer',
    terms: ['backend', 'server-side', 'api engineer'],
    summary: 'High-throughput APIs, databases, caching, queues, and reliability engineering.',
  },
  {
    slug: 'frontend-engineer',
    label: 'Frontend Engineer',
    terms: ['frontend', 'react', 'ui engineer'],
    summary: 'React, TypeScript, web performance, design systems, and accessibility.',
  },
  {
    slug: 'full-stack-developer',
    label: 'Full Stack Developer',
    terms: ['full stack', 'fullstack', 'full-stack'],
    summary: 'End-to-end TypeScript, React, Node.js, and PostgreSQL product engineering.',
  },
  {
    slug: 'devops-engineer',
    label: 'DevOps Engineer',
    terms: ['devops', 'sre', 'site reliability'],
    summary: 'CI/CD pipelines, Kubernetes, Docker, observability, and cloud reliability.',
  },
  {
    slug: 'data-engineer',
    label: 'Data Engineer',
    terms: ['data engineer', 'etl', 'data pipeline'],
    summary: 'Batch and streaming data pipelines, warehouses, SQL, and orchestration.',
  },
  {
    slug: 'data-scientist',
    label: 'Data Scientist',
    terms: ['data scientist', 'analytics', 'statistical modeling'],
    summary: 'Experimentation, forecasting, causal inference, and Python ML workflows.',
  },
  {
    slug: 'ai-ml-engineer',
    label: 'AI / ML Engineer',
    terms: ['machine learning', 'ml engineer', 'ai engineer'],
    summary: 'Applied ML, LLM integration, RAG pipelines, and inference optimization.',
  },
  {
    slug: 'qa-automation-engineer',
    label: 'QA Automation Engineer',
    terms: ['qa', 'sdet', 'automation test'],
    summary: 'Playwright, API contract suites, regression automation, and quality gates.',
  },
  {
    slug: 'cloud-engineer',
    label: 'Cloud Engineer',
    terms: ['cloud engineer', 'aws', 'infrastructure'],
    summary: 'AWS/GCP infrastructure-as-code, networking, IAM security, and scaling.',
  },
  {
    slug: 'product-manager',
    label: 'Product Manager',
    terms: ['product manager', 'technical product'],
    summary: 'Product strategy, PRDs, user discovery, and metrics-driven execution.',
  },
  {
    slug: 'nodejs-developer',
    label: 'Node.js Developer',
    terms: ['node.js', 'nodejs', 'typescript'],
    summary: 'Event-driven TypeScript/Node.js services, Express/Nest, and SQL backends.',
  },
];

export const SEO_CITIES: readonly SeoCity[] = [
  { slug: 'bengaluru', label: 'Bengaluru', terms: ['bengaluru', 'bangalore'] },
  { slug: 'hyderabad', label: 'Hyderabad', terms: ['hyderabad'] },
  { slug: 'pune', label: 'Pune', terms: ['pune'] },
  { slug: 'chennai', label: 'Chennai', terms: ['chennai'] },
  { slug: 'mumbai', label: 'Mumbai', terms: ['mumbai', 'navi mumbai'] },
  { slug: 'gurugram', label: 'Gurugram', terms: ['gurugram', 'gurgaon'] },
  { slug: 'noida', label: 'Noida', terms: ['noida'] },
  { slug: 'delhi-ncr', label: 'Delhi NCR', terms: ['delhi', 'ncr', 'new delhi'] },
  { slug: 'ahmedabad', label: 'Ahmedabad', terms: ['ahmedabad'] },
  { slug: 'remote-india', label: 'Remote India', terms: ['remote', 'india'] },
];

export const SEO_STATIC_PUBLIC_PATHS = [
  '/',
  '/help',
  '/demo',
  '/login',
  '/privacy',
  '/terms',
  '/refunds',
  '/contact',
] as const;

export function seoJobSlug(roleSlug: string, citySlug: string): string {
  return `${roleSlug}-in-${citySlug}`;
}

// Only catalog entries are searchable: free text would bypass the edge cache and run
// ILIKE scans for every distinct value. Accepts a slug or label and yields the slug.
const catalogSlug = (catalog: readonly { slug: string; label: string }[], name: string) =>
  z
    .string()
    .trim()
    .max(80)
    .transform((value, ctx) => {
      if (!value) return undefined;
      const wanted = value.toLowerCase();
      const match = catalog.find((c) => c.slug === wanted || c.label.toLowerCase() === wanted);
      if (match) return match.slug;
      ctx.addIssue({ code: 'custom', message: `Unknown ${name}` });
      return z.NEVER;
    })
    .optional();

export const PublicJobQuerySchema = z.strictObject({
  role: catalogSlug(SEO_ROLES, 'role'),
  city: catalogSlug(SEO_CITIES, 'city'),
  limit: z.coerce.number().int().min(1).max(40).default(20),
});
export type PublicJobQuery = z.infer<typeof PublicJobQuerySchema>;

/** Normalized form of a link that is safe to publish on a public page, otherwise null. */
export function toPublicHttpsUrl(value: string | null | undefined): string | null {
  try {
    const url = new URL(value ?? '');
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.href.length <= 4096 ? url.href : null;
  } catch {
    return null;
  }
}

const publicHttpsUrl = z
  .string()
  .refine(
    (value) => value.startsWith('https://') && toPublicHttpsUrl(value) !== null,
    'Provide a public HTTPS URL',
  );

export const PublicJobItemSchema = z.strictObject({
  id: z.string().uuid(),
  title: z.string(),
  companyName: z.string(),
  location: z.string().nullable(),
  employmentType: z.string().nullable(),
  experienceLevel: z.string().nullable(),
  postedAt: z.string().nullable(),
  skills: z.array(z.string()),
  jobUrl: publicHttpsUrl,
  applyUrl: publicHttpsUrl,
  sourcePlatform: z.string(),
  salaryLabel: z.string().nullable(),
  noticePeriodDays: z.number().int().nullable(),
  fresherFriendly: z.boolean().nullable(),
  campusDrive: z.boolean().nullable(),
});
export type PublicJobItem = z.infer<typeof PublicJobItemSchema>;

export const PublicJobsResponseSchema = z.strictObject({
  role: z.string().nullable(),
  city: z.string().nullable(),
  total: z.number().int().min(0),
  items: z.array(PublicJobItemSchema),
  generatedAt: z.string(),
});
export type PublicJobsResponse = z.infer<typeof PublicJobsResponseSchema>;
