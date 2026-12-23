import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { PRIVACY_FALLBACK_MESSAGE } from '@jobpilot/shared';
import { env } from '../src/config/env.js';
import { assertGeneric } from '../src/modules/ai/privacy.js';
import { clearAiProviderCooldownsForTests } from '../src/modules/ai/provider.js';
import {
  generateQuestionBatch,
  genericQuestionPayload,
  type QuestionGenContext,
} from '../src/modules/interview/question-generator.js';
import { addProvider, makeUser, mockVendors, startDb } from './aiPrivacyHarness.js';

let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
const previousKey = env.GROQ_API_KEY;
const previousFlag = env.ENABLE_INTERVIEW_AI;

beforeAll(async () => {
  ({ db, stop } = await startDb());
}, 60000);
afterAll(async () => {
  env.GROQ_API_KEY = previousKey;
  env.ENABLE_INTERVIEW_AI = previousFlag;
  vi.unstubAllGlobals();
  await stop?.();
});
beforeEach(async () => {
  clearAiProviderCooldownsForTests();
  env.ENABLE_INTERVIEW_AI = true;
  env.GROQ_API_KEY = '';
  await db.aiProviderConfig.deleteMany();
  await db.aiPersonalDataApproval.deleteMany();
});

describe('assertGeneric', () => {
  const keys = ['role', 'skills', 'name', 'count'];
  const ok = { role: 'Backend Engineer', count: 3, skills: [{ name: 'SQL' }] };

  it('accepts short structural values with listed keys', () => {
    expect(assertGeneric(ok, keys)).toBe(true);
    expect(assertGeneric({ skills: Array(60).fill('SQL') }, keys)).toBe(true);
  });

  it.each([
    ['an unlisted key', { ...ok, projects: [] }],
    ['an unlisted nested key', { skills: [{ name: 'SQL', evidence: 'built' }] }],
    ['a long string', { role: 'x'.repeat(81) }],
    ['an email address', { role: 'a@b.co' }],
    ['a URL', { role: 'see http://x' }],
    ['a web address', { role: 'www.example' }],
    ['a long digit run', { role: 'ref 12345' }],
    ['too many strings', { skills: Array(61).fill('SQL') }],
    ['an unexpected object type', { role: new Date() }],
  ])('rejects %s', (_label, payload) => {
    expect(assertGeneric(payload, keys)).toBe(false);
  });
});

const project = {
  id: 'proj-1',
  title: 'Kestrel Billing Migration',
  purpose: 'Moved invoicing for a named client',
  technicalStack: ['Node.js', 'Redis'],
  contribution: 'Implemented the confidential Lua limiter',
  architectureEvidence: [],
  challenges: [],
  outcomes: [],
  interviewTopics: [],
  missingDetails: [],
};
const context: QuestionGenContext = {
  targetRole: 'Backend Engineer',
  experienceLevel: 'MID',
  difficulty: 'INTERMEDIATE',
  category: 'TECHNICAL',
  questionGroups: [],
  count: 2,
  intelligence: {
    analysisVersion: 1,
    targetRoles: ['Backend Engineer'],
    professionalSummary: 'Private summary of the candidate.',
    relevantExperienceMonths: 24,
    skills: [],
    technologyEvidence: [
      {
        name: 'Redis',
        canonicalKey: 'redis',
        category: 'DATABASE',
        evidenceType: 'PROJECT',
        proficiency: 'INTERMEDIATE',
        isLearningOnly: false,
        evidence: 'Implemented the confidential Lua limiter',
      },
    ],
    education: [],
    certifications: [],
    projects: [project],
    internships: [],
    employmentHistory: [],
    achievements: [],
  } as unknown as QuestionGenContext['intelligence'],
  userCorrections: null,
  selectedProject: null,
  jobTitle: 'Platform Engineer',
  matchedSkills: ['Redis'],
  missingSkills: ['Kafka'],
  priorTopics: [],
  existingQuestions: [],
};
const run = async (userId: string) => {
  const vendors = mockVendors({ content: () => '{"questions":[]}' });
  const result = await generateQuestionBatch({ context, allowAi: true, userId, pool: 'FREE' });
  return { result, sent: vendors.calls.map((c) => c.body).join('') };
};

describe('interview questions: full or structural payload', () => {
  it('sends the structural payload, without projects, when personal data is not allowed', async () => {
    env.GROQ_API_KEY = 'groq-env';
    const user = await makeUser(db, false);
    const { sent } = await run(user.id);
    expect(sent).toContain('Redis');
    expect(sent).toContain('Platform Engineer');
    expect(sent).not.toMatch(/Kestrel|confidential|Private summary|\\"projects\\"/);
  });

  it('includes projects when an approved provider and consent are in place', async () => {
    await addProvider(db, 'groq', { key: 'groq-db', approved: true });
    const user = await makeUser(db, true);
    const { sent } = await run(user.id);
    expect(sent).toContain('Kestrel Billing Migration');
  });

  it('sends nothing when the structural payload does not qualify', async () => {
    env.GROQ_API_KEY = 'groq-env';
    const user = await makeUser(db, false);
    const vendors = mockVendors();
    const unsafe = { ...context, targetRole: 'Engineer, contact priya@example.org' };
    expect(genericQuestionPayload(unsafe)).toBeNull();
    const result = await generateQuestionBatch({
      context: unsafe,
      allowAi: true,
      userId: user.id,
      pool: 'FREE',
    });
    expect(vendors.fetchMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      aiPersonalized: false,
      privacyReason: 'CONSENT_REQUIRED',
      fallbackReason: PRIVACY_FALLBACK_MESSAGE,
    });
    expect(result.questions.length).toBeGreaterThan(0);
  });
});
