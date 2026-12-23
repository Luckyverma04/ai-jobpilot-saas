import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { allowPersonalAi, makeUser, startDb } from './aiPrivacyHarness.js';
let db: PrismaClient;
let stop: () => Promise<void>;
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
beforeAll(async () => {
  ({ db, stop } = await startDb());
}, 60000);
afterAll(async () => {
  await stop?.();
});

import { PDFDocument } from 'pdf-lib';
import { resumeMime } from '@jobpilot/shared';
import { validateFile, extract } from '../src/modules/resumes/upload.js';
import { parseResume, checkEvidence } from '../src/modules/ai/resumeParser.service.js';
import { env } from '../src/config/env.js';
const create = vi.hoisted(() => vi.fn());
vi.mock('openai', () => ({
  default: class {
    chat = { completions: { create } };
  },
}));
import { sample, docx } from './resumeFixtures.js';
it('checks MIME, extension, and magic bytes together', () => {
  for (const type of ['PDF', 'DOCX'] as const) {
    const file = {
      originalname: 'cv.' + type,
      mimetype: resumeMime[type],
      buffer: type === 'PDF' ? Buffer.from('%PDF-') : Buffer.from([80, 75, 3, 4]),
    };
    expect(validateFile(file)).toBe(type);
    expect(() => validateFile({ ...file, buffer: Buffer.from('invalid') })).toThrow();
    expect(() => validateFile({ ...file, mimetype: 'text/plain' })).toThrow();
    expect(() => validateFile({ ...file, originalname: 'file.exe' })).toThrow();
  }
});
it('extracts actual PDF and DOCX text and rejects blank documents', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const read = async () =>
    extract({
      originalname: 'resume.pdf',
      mimetype: resumeMime.PDF,
      buffer: Buffer.from(await pdf.save()),
    } as Express.Multer.File);
  await expect(read()).rejects.toThrow(/OCR/);
  page.drawText('Example Applicant');
  expect((await read()).extractedText).toContain('Example Applicant');
  expect(
    (
      await extract({
        originalname: 'resume.docx',
        mimetype: resumeMime.DOCX,
        buffer: await docx(),
      } as Express.Multer.File)
    ).extractedText,
  ).toContain('London');
});
it('requires a key and checks the model response against the source', async () => {
  const source = 'Example Applicant London TypeScript';
  expect((await parseResume(source)).model).toBe('DETERMINISTIC_FALLBACK');
  env.OPENAI_API_KEY = 'test-only';
  env.ENABLE_PAID_AI_PROVIDERS = true;
  env.OPENAI_DAILY_BUDGET = 20;
  // Personal data: a consented user plus an approved stored credential.
  const userId = (await makeUser(db, true)).id;
  await allowPersonalAi(db, [userId], 'openai', { key: 'test-only' });
  try {
    create.mockResolvedValue({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(sample) } }],
    });
    expect((await parseResume(source, true, { userId })).data).toEqual(sample);
    expect(create.mock.calls[0]?.[0].response_format.json_schema.strict).toBe(true);
    expect(() => checkEvidence(sample, 'London')).toThrow();
    expect(() =>
      checkEvidence({ ...sample, skills: [{ name: 'Java' }] }, source + ' JavaScript'),
    ).toThrow();
    expect(() =>
      checkEvidence({ ...sample, totalYearsExperience: 4 }, source + ' 4 years in school'),
    ).toThrow();
    expect(
      create.mock.calls[0]?.[0].response_format.json_schema.schema.properties.basics.required,
    ).toContain('phone');
    expect(() => checkEvidence({ ...sample, extra: 'bad' }, source)).toThrow();
  } finally {
    env.OPENAI_API_KEY = '';
    env.ENABLE_PAID_AI_PROVIDERS = false;
    env.OPENAI_DAILY_BUDGET = 0;
  }
});
it('matches punctuation in literal skill names', () => {
  const content = { ...sample, skills: [{ name: 'C++' }, { name: 'Node.js' }] };
  expect(checkEvidence(content, 'Example Applicant London C++ Node.js')).toEqual(content);
});
