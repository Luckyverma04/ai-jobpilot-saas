import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { parseResume } from '../src/modules/ai/resumeParser.service.js';
import { addProvider, makeUser, mockVendors, startDb } from './aiPrivacyHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));

beforeAll(async () => {
  ({ db, stop } = await startDb());
}, 60000);
afterAll(async () => {
  vi.unstubAllGlobals();
  await stop?.();
});

const source = [
  'Priya Raman',
  'priya.raman@example.org | +91 98765 43210',
  'https://linkedin.com/in/priyaraman https://github.com/priyaraman',
  'Bengaluru',
  'Skills: TypeScript',
  'Engineer at Kestrel',
  'Published the design at https://kestrel.example/design',
].join('\n');

it('keeps contact details on the server and still returns them from the original text', async () => {
  await addProvider(db, 'groq', { key: 'groq-db', approved: true });
  const user = await makeUser(db, true);
  const vendors = mockVendors({
    content: () =>
      JSON.stringify({
        basics: { fullName: 'the candidate', email: '[email]', phone: '[phone]' },
        skills: [{ name: 'TypeScript' }],
        experience: [
          {
            company: 'Kestrel',
            title: 'Engineer',
            bullets: ['Published the design at [link]'],
          },
        ],
        education: [],
        projects: [],
        certifications: [],
        totalYearsExperience: null,
      }),
  });
  const result = await parseResume(source, true, { userId: user.id });
  expect(vendors.calls).toHaveLength(1);
  expect(vendors.calls[0]!.body).not.toMatch(/priya|98765|linkedin\.com|github\.com|kestrel\.example/i);
  expect(result.model).toMatch(/^groq:/);
  expect(result.data.basics).toMatchObject({
    fullName: 'Priya Raman',
    email: 'priya.raman@example.org',
    phone: '+91 98765 43210',
    linkedinUrl: 'https://linkedin.com/in/priyaraman',
    githubUrl: 'https://github.com/priyaraman',
  });
  expect(result.data.experience[0]?.bullets[0]).toBe(
    'Published the design at https://kestrel.example/design',
  );
  expect(JSON.stringify(result.data)).not.toMatch(/\[(email|phone|link)\]|the candidate/);
});
