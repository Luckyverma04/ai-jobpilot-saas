import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { expressRepo } from './projectFixtures.js';

let db: PrismaClient;
let pg: PGlite;
let server: PGLiteSocketServer;
const provider = vi.hoisted(() => ({ selected: vi.fn(), structured: vi.fn() }));

vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => db }));
vi.mock('../src/modules/auth/mail.js', () => ({ deliver: vi.fn(async () => {}) }));
vi.mock('../src/modules/ai/provider.js', async (original) => ({
  ...(await original<typeof import('../src/modules/ai/provider.js')>()),
  selectedAsync: provider.selected,
  structuredWithMeta: provider.structured,
}));

beforeAll(async () => {
  pg = await PGlite.create();
  for (const name of readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n))
    .sort())
    await pg.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
  const port = randomInt(30000, 49000);
  server = new PGLiteSocketServer({ db: pg, host: '127.0.0.1', port });
  await server.start();
  db = new PrismaClient({
    datasourceUrl:
      'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable&connection_limit=1',
  });
}, 60000);
afterAll(async () => {
  await db?.$disconnect();
  await server?.stop();
  await pg?.close();
}, 20000);

const api = request(createApp());
let counter = 0;
async function account() {
  const user = await db.user.create({
    data: {
      email: `projects-${++counter}@example.org`,
      passwordHash: '!',
      fullName: 'Project User',
      emailVerified: true,
    },
  });
  const family = randomUUID();
  await db.refreshToken.create({
    data: {
      userId: user.id,
      familyId: family,
      tokenHash: randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000),
    },
  });
  const token =
    'Bearer ' +
    jwt.sign({ family }, env.JWT_ACCESS_SECRET, {
      subject: user.id,
      issuer: 'jobpilot',
      audience: 'access',
      jwtid: randomUUID(),
      expiresIn: 3600,
    });
  await api.get('/api/v1/billing/overview').set('Authorization', token).expect(200); // initialises plan and credits
  return { userId: user.id, token };
}

import { score, improve } from '../src/modules/resumes/ats.js';
import { validRewrite } from '../src/modules/resumes/tailoring.js';
import { analyzeRepository } from '../src/modules/projects/analyze.js';
import { buildViews } from '../src/modules/projects/views.js';
import type { StudioLine } from '@jobpilot/shared';
const good =
  'Test User\na@example.org\nSkills\nPython\nExperience\nDeveloper 2023\n- Built APIs for 200 users\n- Utilized React\nEducation\n' +
  Array.from({ length: 70 }, (_, i) => 'term' + i).join(' ');
it('explains stable ATS deductions, layout flags and bullet advice', () => {
  expect(score(good).score).toBe(100);
  expect(score('weak').score).toBe(25);
  expect(score(good.replace('2023', '')).score).toBe(93);
  expect(score(good + Array.from({ length: 1200 }, (_, i) => ' more' + i).join('')).score).toBe(94);
  expect(score(good, [], ['tables', 'images', 'columns']).subScores.hygiene).toBe(55);
  expect(improve('- Work was completed ' + 'abc '.repeat(48)).issues).toHaveLength(5);
  for (const s of ['- Built 10 APIs', '- Built APIs at Acme', '- Built APIs using Rust'])
    expect(validRewrite('- Built APIs', s)).toBe(false);
});
const root = '/api/v1/resumes';
it('analyzes evidence, protects ownership and validates reviewed drafts under concurrent limits', async () => {
  const { userId, token } = await account();
  const other = await account();
  const auth = { Authorization: token },
    foreign = { Authorization: other.token };
  const resume = await db.resume.create({ data: { userId, title: 'Test' } });
  const v = await db.resumeVersion.create({
    data: {
      resumeId: resume.id,
      userId,
      versionNumber: 1,
      originalFileName: 'test.pdf',
      fileType: 'PDF',
      storageKey: randomUUID(),
      mimeType: 'application/pdf',
      fileSizeBytes: 1,
      extractedText: good,
    },
  });
  await db.resume.update({ where: { id: resume.id }, data: { activeVersionId: v.id } });
  const source = await db.jobSource.create({
    data: { type: 'OTHER', name: 'studio', baseUrl: 'https://example.org' },
  });
  const job = await db.job.create({
    data: {
      sourceId: source.id,
      importedById: userId,
      externalId: '1',
      title: 'Engineer',
      description: '',
      skills: ['React', 'Python', 'Express', 'Rust'],
      jobUrl: source.baseUrl,
      applyUrl: source.baseUrl,
      sourcePlatform: 'MANUAL_IMPORT',
      fingerprint: randomUUID(),
    },
  });
  const analysis = analyzeRepository(
    Object.entries(expressRepo).map(([path, content]) => ({ path, content })),
  );
  const repo = await db.projectRepository.create({
    data: {
      userId,
      owner: 'user',
      name: 'repo',
      displayName: 'user/repo',
      url: source.baseUrl,
      commitSha: 'a'.repeat(40),
      analysisVersion: 'v1',
      defaultBranch: 'main',
      analysis: JSON.parse(
        JSON.stringify({
          facts: analysis.facts,
          views: buildViews(analysis),
          questions: [],
          stats: { fileCount: 1, skippedCount: 0, bytesStored: 0, skipped: {} },
        }),
      ),
    },
  });
  const path = root + '/' + resume.id,
    base = path + '/versions/' + v.id;
  const jobId = job.id;
  const report = await api
    .post(base + '/analysis')
    .set(auth)
    .send({ jobId })
    .expect(200);
  expect(report.body.data.keywords).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ skill: 'Python', status: 'weak' }),
      expect.objectContaining({ skill: 'React', status: 'present' }),
      expect.objectContaining({ skill: 'Rust', status: 'missing' }),
      expect.objectContaining({
        skill: 'Express',
        evidence: expect.objectContaining({ sourceId: repo.id, factId: 'stack:express' }),
      }),
    ]),
  );
  await api
    .get(base + '/keywords?jobId=' + jobId)
    .set(auth)
    .expect(200);
  expect(await db.resumeAnalysis.count({ where: { userId } })).toBe(1);
  await api
    .get(path + '/improvement-plan')
    .set(auth)
    .expect(200);
  const res = await api
    .post(base + '/tailor')
    .set(auth)
    .send({ jobId, useAi: true })
    .expect(200);
  const acceptedLines: StudioLine[] = res.body.data.lines;
  expect(acceptedLines.every((l) => l.provenance.quote && !l.text.includes('Rust'))).toBe(true);
  expect(provider.structured).not.toHaveBeenCalled();
  const input = {
    baseVersionId: v.id,
    jobId,
    label: 'Backend',
    templateId: 'classic',
    acceptedLines,
  };
  const save = (body: unknown) =>
    api
      .post(path + '/derived')
      .set(auth)
      .send(body);
  await save({ ...input, acceptedLines: [{ text: 'false' }] }).expect(400);
  await save({
    ...input,
    acceptedLines: acceptedLines.map((l, i) => (i ? l : { ...l, text: 'CEO at Example' })),
  }).expect(422);
  const one = (await save(input).expect(201)).body.data;
  await save(input).expect(201);
  const race = await Promise.all([save(input), save(input)]);
  expect(race.map((r) => r.status).sort()).toEqual([201, 403]);
  const item = root + '/derived/' + one.id,
    compare = root + '/compare?a=version:' + v.id + '&b=derived:' + one.id;
  await api.get(item).set(auth).expect(200);
  await api.patch(item).set(auth).send({ label: 'New' }).expect(200);
  expect((await api.get(path + '/derived').set(auth)).body.data.versions).toHaveLength(3);
  const delta = (await api.get(compare).set(auth).expect(200)).body.data;
  expect(delta.delta).toBe(one.atsScore - report.body.data.score);
  expect(delta.sections.some((x: { change: string }) => x.change !== 'same')).toBe(true);
  for (const url of [
    item,
    compare,
    path + '/derived',
    path + '/improvement-plan',
    base + '/keywords?jobId=' + jobId,
  ])
    await api.get(url).set(foreign).expect(404);
  for (const url of [base + '/analysis', base + '/tailor'])
    await api.post(url).set(foreign).send({ jobId }).expect(404);
  await api.patch(item).set(foreign).send({ label: 'bad' }).expect(404);
  await api.delete(item).set(foreign).expect(404);
  await api
    .post(path + '/derived')
    .set(foreign)
    .send(input)
    .expect(404);
  const application = await db.application.create({
    data: { userId, jobId, applyUrl: source.baseUrl },
  });
  await api
    .post(item + '/application')
    .set(auth)
    .send({ applicationId: application.id })
    .expect(200);
  await db.subscription.update({
    where: { userId },
    data: { planCode: 'PRO', status: 'ACTIVE', currentPeriodEnd: new Date(Date.now() + 86400000) },
  });
  await save(input).expect(201);
  provider.structured.mockResolvedValueOnce({
    content: '{"text":"- Used React at Google in 2025"}',
    vendor: 'gemini',
    model: 'test',
  });
  const fallback = await api
    .post(base + '/tailor')
    .set(auth)
    .send({ jobId, useAi: true })
    .expect(200);
  expect(fallback.body.data).toEqual(res.body.data);
  await api.delete(item).set(auth).expect(200);
  expect(
    (await db.application.findUniqueOrThrow({ where: { id: application.id } }))
      .derivedResumeVersionId,
  ).toBeNull();
  const body = { versionId: v.id, text: '- Utilized React', useAi: true };
  const run = () =>
    api
      .post(root + '/bullets/improve')
      .set(auth)
      .send(body)
      .expect(200);
  provider.structured.mockResolvedValueOnce({
    content: '{"text":"- Used React"}',
    vendor: 'gemini',
    model: 'test',
  });
  expect((await run()).body.data.aiUsed).toBe(true);
  expect(provider.structured.mock.calls[0]?.[3]).toMatchObject({ freeOnly: true });
  provider.structured.mockResolvedValueOnce({ content: '{"text":"- Used React at Google"}' });
  expect((await run()).body.data.aiUsed).toBe(false);
  provider.structured.mockRejectedValueOnce(Error('offline'));
  expect((await run()).body.data.aiUsed).toBe(false);
  expect(
    (await db.aiOperationLedger.findMany({ where: { userId } })).map((l) => l.status).sort(),
  ).toEqual(['CHARGED', 'RELEASED', 'RELEASED', 'RELEASED']);
}, 30000);
