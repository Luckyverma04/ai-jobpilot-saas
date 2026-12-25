import { describe, expect, it } from 'vitest';
import {
  chooseCanonicals,
  dedupeKey,
  eligibilityTags,
  freshness,
  lpaLabel,
  riskFacts,
  salaryFacts,
  type DedupeMember,
} from '../src/modules/jobs/quality.js';
import { indexedFields } from '../src/modules/jobs/priority.js';
import { BONUS_CAP, bonusFor, whyRecommended } from '../src/modules/jobs/discoveryProfile.js';

const DAY = 86_400_000;
describe('dedupe key and canonical choice', () => {
  it('ignores URLs, casing and punctuation but separates cities', () => {
    const a = dedupeKey({ companyName: 'Acme Corp', title: 'Backend Engineer', location: 'Bengaluru, India' });
    expect(dedupeKey({ companyName: ' ACME  corp', title: 'Backend  Engineer (m/f/d)', location: 'Bangalore' })).toBe(a);
    expect(dedupeKey({ companyName: 'Acme Corp', title: 'Backend Engineer', location: 'Pune' })).not.toBe(a);
    expect(dedupeKey({ companyName: 'Acme Corp', title: 'Backend Engineer', location: 'Remote - India' })).toBe(
      dedupeKey({ companyName: 'Acme Corp', title: 'Backend Engineer', location: 'Remote' }),
    );
    expect(dedupeKey({ companyName: null, title: 'Backend Engineer' })).toBeNull();
  });
  const member = (id: string, sourcePlatform: string, days: number, extra: Partial<DedupeMember> = {}): DedupeMember => ({
    id,
    sourcePlatform,
    postedAt: new Date(Date.UTC(2026, 0, 1) + days * DAY),
    createdAt: new Date(Date.UTC(2026, 0, 1) + days * DAY),
    isExpired: false,
    ...extra,
  });
  it('prefers a company ATS over aggregators, then the oldest posting', () => {
    const picked = chooseCanonicals([member('a', 'ADZUNA_IN', 0), member('b', 'LEVER', 5), member('c', 'GREENHOUSE', 2)]);
    expect(picked.get('c')).toBeNull();
    expect(picked.get('a')).toBe('c');
    expect(picked.get('b')).toBe('c');
    const agg = chooseCanonicals([member('x', 'JOOBLE', 3), member('y', 'ADZUNA_IN', 1)]);
    expect(agg.get('y')).toBeNull();
    expect(agg.get('x')).toBe('y');
  });
  it('merges only postings within 45 days of each other and promotes live ones', () => {
    const far = chooseCanonicals([member('a', 'GREENHOUSE', 0), member('b', 'GREENHOUSE', 60)]);
    expect([...far.values()]).toEqual([null, null]);
    const near = chooseCanonicals([member('a', 'GREENHOUSE', 0), member('b', 'ADZUNA_IN', 44)]);
    expect(near.get('b')).toBe('a');
    const promoted = chooseCanonicals([member('a', 'GREENHOUSE', 0, { isExpired: true }), member('b', 'ADZUNA_IN', 10)]);
    expect(promoted.get('b')).toBeNull();
    expect(promoted.get('a')).toBe('b');
  });
});

describe('risk signals', () => {
  const base = { title: 'Backend Engineer', companyName: 'Acme', applyUrl: 'https://acme.example/jobs/1' };
  const risk = (o: Record<string, unknown>) => riskFacts({ ...base, ...o });
  it('is LOW for an ordinary posting', () => {
    expect(risk({ description: 'Build APIs with Node.' })).toEqual({ riskLevel: 'LOW', riskReasons: [] });
  });
  it('flags every strong signal but a single one is only MEDIUM', () => {
    const strong: Record<string, Record<string, unknown>> = {
      fee: { description: 'Selected candidates must pay a registration fee of Rs 2000.' },
      deposit: { description: 'A refundable security deposit is required before joining.' },
      training: { description: 'Paid training fee applies.' },
      whatsapp: { description: 'Send your CV on WhatsApp 9876543210 only.' },
      telegram: { description: 'Contact us on Telegram to apply.' },
      spam: { description: 'Earn daily from home, no investment needed.' },
      pay: {
        description: 'Fresher role',
        fresherOrIntern: true,
        indiaOrInr: true,
        maxInrYearly: 6_000_000,
      },
      waLink: { applyUrl: 'https://wa.me/919876543210' },
    };
    for (const [name, o] of Object.entries(strong)) {
      const r = risk(o);
      expect(r.riskLevel, name).toBe('MEDIUM');
      expect(r.riskReasons, name).toHaveLength(1);
    }
  });
  it('never reaches HIGH from weak signals alone', () => {
    expect(risk({ description: 'Mail your CV to hr.jobs@gmail.com' })).toMatchObject({ riskLevel: 'LOW' });
    expect(risk({ applyUrl: 'https://bit.ly/abc' })).toMatchObject({ riskLevel: 'LOW' });
    expect(risk({ companyName: null })).toMatchObject({ riskLevel: 'LOW' });
    expect(risk({ companyName: 'Confidential' }).riskReasons).toHaveLength(1);
    const all = risk({ companyName: '', applyUrl: 'https://tinyurl.com/x', description: 'cv to a@yahoo.com' });
    expect(all.riskLevel).toBe('MEDIUM');
    expect(all.riskReasons).toHaveLength(3);
  });
  it('is HIGH only with at least two strong signals', () => {
    const r = risk({ description: 'Pay a registration fee. Then WhatsApp 9876543210 to confirm.' });
    expect(r.riskLevel).toBe('HIGH');
    expect(r.riskReasons.length).toBeGreaterThanOrEqual(2);
    expect(risk({ description: 'Earn money daily. Training fee payable.' }).riskLevel).toBe('HIGH');
  });
  it('is part of the indexed fields', () => {
    const f = indexedFields({
      title: 'Data Entry Intern',
      description: 'Registration fee Rs 500. Contact on WhatsApp 9876543210 only.',
      companyName: 'Quick Jobs',
      applyUrl: 'https://example.org/apply',
    });
    expect(f.riskLevel).toBe('HIGH');
    expect(f.searchTags).toContain('internship');
  });
});

describe('salary normalization', () => {
  const sal = (o: Record<string, unknown>) => salaryFacts({ title: 'Engineer', ...o });
  it('reads LPA ranges', () => {
    const f = sal({ description: 'CTC: 12-18 LPA based on experience' });
    expect(f).toEqual({ salaryPeriod: 'YEAR', salaryMinInrYearly: 1_200_000, salaryMaxInrYearly: 1_800_000 });
    expect(lpaLabel(1_200_000, 1_800_000)).toBe('₹12–18 LPA');
  });
  it('reads lakh values and monthly stipends', () => {
    expect(sal({ description: 'Salary up to ₹8 lakh per annum' })).toMatchObject({
      salaryPeriod: 'YEAR',
      salaryMaxInrYearly: 800_000,
    });
    expect(sal({ description: 'Stipend ₹25,000 per month for 6 months' })).toEqual({
      salaryPeriod: 'MONTH',
      salaryMinInrYearly: 300_000,
      salaryMaxInrYearly: 300_000,
    });
  });
  it('reads hourly and USD/EUR amounts with the fixed conversion table', () => {
    const hourly = sal({ description: 'Pay: $40 per hour, contract' });
    expect(hourly.salaryPeriod).toBe('HOUR');
    expect(hourly.salaryMaxInrYearly).toBe(40 * 2080 * 84);
    const usd = sal({ description: 'Salary $120k - $150k' });
    expect(usd).toMatchObject({ salaryPeriod: 'YEAR', salaryMinInrYearly: 120_000 * 84, salaryMaxInrYearly: 150_000 * 84 });
    const eur = sal({ description: 'Compensation: €50,000 - €70,000 per year' });
    expect(eur).toMatchObject({ salaryPeriod: 'YEAR', salaryMinInrYearly: 50_000 * 91, salaryMaxInrYearly: 70_000 * 91 });
  });
  it('uses structured fields first and records unknown currencies', () => {
    expect(sal({ salaryMin: 1_000_000, salaryMax: 1_500_000, salaryCurrency: 'INR' })).toMatchObject({
      salaryPeriod: 'YEAR',
      salaryMinInrYearly: 1_000_000,
    });
    expect(sal({ salaryMin: 60_000, salaryMax: 80_000, salaryCurrency: 'USD' })).toMatchObject({
      salaryPeriod: 'YEAR',
      salaryMaxInrYearly: 80_000 * 84,
    });
    expect(sal({ salaryMin: 50, salaryMax: 60, salaryCurrency: 'USD', description: 'Pay interval: hour' })).toMatchObject({
      salaryPeriod: 'HOUR',
      salaryMinInrYearly: 50 * 2080 * 84,
    });
    expect(sal({ salaryMin: 5000, salaryMax: 6000, salaryCurrency: 'XYZ' })).toEqual({
      salaryPeriod: 'UNKNOWN',
      salaryMinInrYearly: null,
      salaryMaxInrYearly: null,
    });
  });
  it('returns nothing when no pay is stated and ignores unrelated numbers', () => {
    expect(sal({ description: 'We have 5 years of history, 200 employees and raised $5 million.' })).toEqual({
      salaryPeriod: null,
      salaryMinInrYearly: null,
      salaryMaxInrYearly: null,
    });
    expect(sal({})).toMatchObject({ salaryPeriod: null });
  });
});

describe('freshness', () => {
  const now = new Date('2026-06-15T12:00:00Z');
  const at = (ms: number) => new Date(now.getTime() + ms);
  it('marks NEW below three days and not at the boundary', () => {
    expect(freshness({ postedAt: at(-3 * DAY + 1000) }, now)).toBe('NEW');
    expect(freshness({ postedAt: at(-3 * DAY) }, now)).toBeNull();
  });
  it('marks STALE after 30 days posted or 7 days unseen', () => {
    expect(freshness({ postedAt: at(-30 * DAY) }, now)).toBeNull();
    expect(freshness({ postedAt: at(-30 * DAY - 1000) }, now)).toBe('STALE');
    expect(freshness({ postedAt: at(-5 * DAY), lastSeenAt: at(-7 * DAY) }, now)).toBeNull();
    expect(freshness({ postedAt: at(-5 * DAY), lastSeenAt: at(-7 * DAY - 1000) }, now)).toBe('STALE');
    // A source that listed it this week outweighs an old posted date.
    expect(freshness({ postedAt: at(-400 * DAY), lastSeenAt: at(-DAY) }, now)).toBeNull();
    expect(freshness({ postedAt: at(-45 * DAY), lastSeenAt: at(-8 * DAY) }, now)).toBe('STALE');
  });
  it('marks CLOSING_SOON within seven days ahead, taking precedence', () => {
    expect(freshness({ applicationDeadline: at(7 * DAY) }, now)).toBe('CLOSING_SOON');
    expect(freshness({ applicationDeadline: at(7 * DAY + 1000) }, now)).toBeNull();
    expect(freshness({ applicationDeadline: at(-1000) }, now)).toBeNull();
    expect(freshness({ postedAt: at(-40 * DAY), applicationDeadline: at(2 * DAY) }, now)).toBe('CLOSING_SOON');
    expect(freshness({ postedAt: at(-1 * DAY), isExpired: true }, now)).toBeNull();
    expect(freshness({}, now)).toBeNull();
  });
});

describe('eligibility tags', () => {
  const tags = (o: Record<string, unknown>) => eligibilityTags({ title: 'Software Engineer', ...o });
  it('detects fresher, internship and batch years', () => {
    expect(tags({ title: 'Software Engineer - Fresher', description: 'Open to the 2025 batch and 2026 batch.' })).toEqual(
      expect.arrayContaining(['fresher', 'batch:2025', 'batch:2026']),
    );
    expect(tags({ title: 'Backend Intern' })).toContain('internship');
    expect(tags({ employmentType: 'INTERNSHIP' })).toContain('internship');
    expect(tags({ description: 'Class of 2027 graduates welcome' })).toContain('batch:2027');
    expect(tags({ description: 'Senior role.' })).not.toContain('fresher');
  });
  it('separates remote regions', () => {
    expect(tags({ location: 'Remote - India', india: true })).toContain('remote-india');
    expect(tags({ location: 'Remote', description: 'Must reside in the United States. US only.' })).toContain('remote-us-only');
    expect(tags({ location: 'Remote (US)', description: 'Join us.' })).toContain('remote-us-only');
    expect(tags({ location: 'Remote', description: 'EU-based candidates only; we hire across Europe.' })).toContain('remote-eu-only');
    expect(tags({ location: 'Remote - Germany' })).toContain('remote-eu-only');
    expect(tags({ location: 'Berlin', description: 'EU only' })).not.toContain('remote-eu-only');
    expect(tags({ location: 'Remote', description: 'Work from anywhere.' })).toEqual([]);
  });
  it('detects visa sponsorship, ignoring negations, and degree requirements', () => {
    expect(tags({ description: 'We offer visa sponsorship and relocation.' })).toContain('visa-sponsorship');
    expect(tags({ description: 'No visa sponsorship is available.' })).not.toContain('visa-sponsorship');
    expect(tags({ requirements: ["Bachelor's degree in Computer Science required"] })).toContain('degree-required');
    expect(tags({ description: "Bachelor's degree required or equivalent experience" })).not.toContain('degree-required');
  });
});

describe('discovery profile weights', () => {
  it('caps the ranking bonus at ±4, below the role-fit weight of 8', () => {
    const liked = { liked: { 'skill:a': 12, 'skill:b': 12, 'family:1': 12 }, disliked: {} };
    expect(bonusFor(liked, ['skill:a', 'skill:b', 'family:1'])).toBe(BONUS_CAP);
    expect(BONUS_CAP).toBeLessThan(8);
    const disliked = { liked: {}, disliked: { 'skill:a': 12, 'skill:b': 12 } };
    expect(bonusFor(disliked, ['skill:a', 'skill:b'])).toBe(-BONUS_CAP);
    expect(bonusFor({ liked: { 'skill:a': 2 }, disliked: { 'skill:a': 2 } }, ['skill:a'])).toBe(0);
  });
  it('explains up to three matched tags in readable form', () => {
    const w = { liked: { 'skill:react': 6, 'city:bengaluru': 4, 'family:2': 3, 'band:FRESHER': 2 }, disliked: {} };
    const why = whyRecommended(w, ['skill:react', 'city:bengaluru', 'family:2', 'band:FRESHER', 'skill:other']);
    expect(why).toEqual(['react', 'Bengaluru', 'Frontend']);
    expect(whyRecommended({ liked: {}, disliked: {} }, ['skill:react'])).toEqual([]);
  });
});
