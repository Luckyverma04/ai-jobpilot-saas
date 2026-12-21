import { randomInt, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { PrismaClient } from '@prisma/client';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { expressRepo, nextRepo, repoTar } from './projectFixtures.js';
import { gzipSync } from 'node:zlib';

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
const base = '/api/v1/projects/repositories';
const saved = {
  prep: env.ENABLE_INTERVIEW_PREP,
  ai: env.ENABLE_INTERVIEW_AI,
  free: env.PROJECT_REPOS_FREE,
  runs: env.PROJECT_ANALYSES_PER_DAY,
  archive: env.GITHUB_MAX_ARCHIVE_MB,
  token: env.GITHUB_TOKEN,
};
beforeEach(() => {
  env.ENABLE_INTERVIEW_PREP = true;
  env.ENABLE_INTERVIEW_AI = true;
  provider.selected.mockReset().mockResolvedValue({ vendor: 'gemini', key: 'k', model: 'm' });
  provider.structured.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  env.ENABLE_INTERVIEW_PREP = saved.prep;
  env.ENABLE_INTERVIEW_AI = saved.ai;
  env.PROJECT_REPOS_FREE = saved.free;
  env.PROJECT_ANALYSES_PER_DAY = saved.runs;
  env.GITHUB_MAX_ARCHIVE_MB = saved.archive;
  env.GITHUB_TOKEN = saved.token;
});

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

interface FakeRepo {
  sha: string;
  files: Record<string, string>;
  sizeKb?: number;
  apiStatus?: number;
  priv?: boolean;
  archive?: () => Response;
}
const SHA1 = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);
const repos = new Map<string, FakeRepo>();
const requests: Array<{ url: string; headers: Record<string, string> }> = [];
function installGithub() {
  requests.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, headers: { ...(init?.headers as Record<string, string>) } });
      const api = /^https:\/\/api\.github\.com\/repos\/([^/]+)\/([^/]+)(?:\/commits\/(.+))?$/.exec(
        url,
      );
      if (api) {
        const repo = repos.get(`${api[1]}/${api[2]}`.toLowerCase());
        if (!repo) return new Response('{}', { status: 404 });
        if (repo.apiStatus) return new Response('{}', { status: repo.apiStatus });
        return api[3]
          ? Response.json({ sha: repo.sha })
          : Response.json({
              full_name: `${api[1]}/${api[2]}`,
              default_branch: 'main',
              size: repo.sizeKb ?? 100,
              private: repo.priv ?? false,
            });
      }
      const code =
        /^https:\/\/codeload\.github\.com\/([^/]+)\/([^/]+)\/tar\.gz\/([0-9a-f]{40})$/.exec(url);
      if (code) {
        const repo = repos.get(`${code[1]}/${code[2]}`.toLowerCase());
        if (!repo || repo.sha !== code[3]) return new Response('', { status: 404 });
        return (
          repo.archive?.() ?? new Response(gzipSync(repoTar(repo.files, `${code[2]}-${code[3]}`)))
        );
      }
      throw new Error('unexpected fetch ' + url);
    }),
  );
}
const downloads = () => requests.filter((r) => r.url.startsWith('https://codeload.')).length;
const connect = (token: string, url: string) =>
  api.post(base).set('Authorization', token).send({ url });
const auth = (token: string) => ({ Authorization: token });
const secretFile = 'const key = "' + 'AKIA' + 'IOSFODNN7EXAMPLE";\n';

it('connects a repository: stores analysis, knowledge document and chunks, never secrets', async () => {
  repos.set('acme/shop', {
    sha: SHA1,
    files: { ...expressRepo, '.env': 'DB_PASSWORD=hunter2hunter2\n', 'src/conf.js': secretFile },
  });
  installGithub();
  env.GITHUB_TOKEN = 'ghtoken';
  const { userId, token } = await account();
  const res = await connect(token, 'https://github.com/Acme/Shop.git').expect(201);
  const repo = res.body.data;
  expect(repo).toMatchObject({
    owner: 'acme',
    name: 'shop',
    displayName: 'Acme/Shop',
    commitSha: SHA1,
    defaultBranch: 'main',
    status: 'READY',
  });
  expect(repo.analysis.facts.map((f: { id: string }) => f.id)).toEqual(
    expect.arrayContaining(['stack:express', 'queue:bullmq:email']),
  );
  expect(repo.analysis.stats.skipped.sensitive).toBe(1);
  expect(requests[0]!.headers.Authorization).toBe('Bearer ghtoken');
  expect(requests.find((r) => r.url.includes('codeload'))!.headers.Authorization).toBeUndefined();

  const row = await db.projectRepository.findFirstOrThrow({ where: { userId } });
  const doc = await db.knowledgeDocument.findFirstOrThrow({
    where: { userId, sourceType: 'CODE' },
  });
  expect(row.knowledgeDocumentId).toBe(doc.id);
  expect(doc).toMatchObject({
    visibility: 'PRIVATE',
    topic: 'project',
    title: 'Acme/Shop@aaaaaaa',
  });
  const chunks = await db.knowledgeChunk.findMany({ where: { documentId: doc.id } });
  expect(chunks.length).toBe(doc.chunkCount);
  expect(chunks.length).toBeGreaterThan(5);
  const stored = JSON.stringify(chunks.map((c) => c.content)) + JSON.stringify(row.analysis);
  expect(stored).not.toMatch(/hunter2|AKIAIOSFODNN7EXAMPLE|JWT_SECRET=[A-Za-z0-9]/);
  expect(
    chunks.some((c) => c.sectionTitle === 'src/conf.js' && c.content.includes('[REDACTED]')),
  ).toBe(true);
  expect(chunks.some((c) => c.sectionTitle === '.env')).toBe(false);
  expect(await db.projectAnalysisRun.count({ where: { userId } })).toBe(1);

  const list = await api.get(base).set(auth(token)).expect(200);
  expect(list.body.data.repositories).toHaveLength(1);
  expect(list.body.data.repositories[0]).not.toHaveProperty('analysis');
  expect(list.body.data.limit).toBe(env.PROJECT_REPOS_FREE);
  const one = await api.get(`${base}/${repo.id}`).set(auth(token)).expect(200);
  expect(one.body.data.analysis.questions.length).toBeGreaterThan(0);
});

it('requires a session and rejects malformed or foreign URLs without calling GitHub', async () => {
  installGithub();
  await api.get(base).expect(401);
  const { token } = await account();
  for (const url of ['https://example.com/a/b'])
    expect((await connect(token, url).expect(400)).body.error.code).toBe('INVALID_REPOSITORY_URL');
  await api.post(base).set(auth(token)).send({}).expect(400);
  expect(requests).toHaveLength(0);
});

it('maps GitHub failures to stable errors and saves nothing', async () => {
  repos.set('acme/limited', { sha: SHA1, files: expressRepo, apiStatus: 403 });
  repos.set('acme/secret', { sha: SHA1, files: expressRepo, priv: true });
  repos.set('acme/huge', { sha: SHA1, files: expressRepo, sizeKb: env.GITHUB_MAX_REPO_KB + 1 });
  repos.set('acme/bigarchive', {
    sha: SHA1,
    files: expressRepo,
    archive: () => new Response(Buffer.alloc(1.2 * 1024 * 1024, 7)),
  });
  repos.set('acme/bomb', {
    sha: SHA1,
    files: expressRepo,
    archive: () =>
      new Response(gzipSync(Buffer.alloc(env.GITHUB_MAX_UNPACKED_MB * 1024 * 1024 + 1))),
  });
  repos.set('acme/empty', { sha: SHA1, files: { 'logo.png': 'x' } });
  installGithub();
  env.GITHUB_MAX_ARCHIVE_MB = 1;
  const { userId, token } = await account();
  const code = async (name: string, status: number) => {
    const res = await connect(token, `https://github.com/acme/${name}`).expect(status);
    return res.body.error.code as string;
  };
  expect(await code('missing', 404)).toBe('REPOSITORY_NOT_FOUND');
  expect(await code('secret', 404)).toBe('REPOSITORY_NOT_FOUND');
  expect(await code('limited', 503)).toBe('GITHUB_RATE_LIMITED');
  expect(await code('huge', 413)).toBe('REPOSITORY_TOO_LARGE');
  expect(await code('bigarchive', 413)).toBe('REPOSITORY_TOO_LARGE');
  expect(await code('bomb', 413)).toBe('REPOSITORY_TOO_LARGE');
  expect(await code('empty', 422)).toBe('NO_SOURCE_FILES');
  expect(await db.projectRepository.count({ where: { userId } })).toBe(0);
  expect(await db.knowledgeDocument.count({ where: { userId } })).toBe(0);
});

it('times out slow analyses with ANALYSIS_TIMEOUT and saves nothing', async () => {
  repos.set('acme/slow', { sha: SHA1, files: expressRepo });
  installGithub();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    ),
  );
  const budget = env.GITHUB_ANALYSIS_BUDGET_MS;
  env.GITHUB_ANALYSIS_BUDGET_MS = 50;
  try {
    const { userId, token } = await account();
    expect((await connect(token, 'https://github.com/acme/slow').expect(504)).body.error.code).toBe(
      'ANALYSIS_TIMEOUT',
    );
    expect(await db.projectRepository.count({ where: { userId } })).toBe(0);
  } finally {
    env.GITHUB_ANALYSIS_BUDGET_MS = budget;
  }
});

it('rejects duplicates and enforces the plan limit, including under concurrency', async () => {
  repos.set('acme/one', { sha: SHA1, files: expressRepo });
  repos.set('acme/two', { sha: SHA1, files: nextRepo });
  repos.set('acme/three', { sha: SHA1, files: nextRepo });
  installGithub();
  const { userId, token } = await account();
  await connect(token, 'https://github.com/acme/one').expect(201);
  expect((await connect(token, 'https://github.com/ACME/One').expect(409)).body.error.code).toBe(
    'REPOSITORY_EXISTS',
  );

  env.PROJECT_REPOS_FREE = 2;
  const fresh = await account();
  const results = await Promise.all([
    connect(fresh.token, 'https://github.com/acme/one'),
    connect(fresh.token, 'https://github.com/acme/two'),
    connect(fresh.token, 'https://github.com/acme/three'),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([201, 201, 409]);
  expect(results.find((r) => r.status === 409)!.body.error.code).toBe('REPOSITORY_LIMIT');
  expect(await db.projectRepository.count({ where: { userId: fresh.userId } })).toBe(2);
  expect(await db.knowledgeDocument.count({ where: { userId: fresh.userId } })).toBe(2);
  expect(await db.projectRepository.count({ where: { userId } })).toBe(1);
});

it('limits analyses per rolling day, even when repositories are deleted and reconnected', async () => {
  for (const name of ['r1', 'r2', 'r3']) repos.set('acme/' + name, { sha: SHA1, files: nextRepo });
  installGithub();
  env.PROJECT_ANALYSES_PER_DAY = 2;
  const { userId, token } = await account();
  const first = await connect(token, 'https://github.com/acme/r1').expect(201);
  await connect(token, 'https://github.com/acme/r2').expect(201);
  const before = downloads();
  expect((await connect(token, 'https://github.com/acme/r3').expect(429)).body.error.code).toBe(
    'ANALYSIS_RATE_LIMITED',
  );
  await api.delete(`${base}/${first.body.data.id}`).set(auth(token)).expect(200);
  await connect(token, 'https://github.com/acme/r1').expect(429);
  expect(downloads()).toBe(before);
  // Runs older than 24 hours stop counting.
  await db.projectAnalysisRun.updateMany({
    where: { userId },
    data: { createdAt: new Date(Date.now() - 25 * 3600_000) },
  });
  await connect(token, 'https://github.com/acme/r3').expect(201);
});

it('refresh skips the download when the commit is unchanged and replaces chunks when it changed', async () => {
  repos.set('acme/live', { sha: SHA1, files: expressRepo });
  installGithub();
  const { userId, token } = await account();
  const { body } = await connect(token, 'https://github.com/acme/live').expect(201);
  const id = body.data.id as string;
  const oldDoc = (await db.projectRepository.findFirstOrThrow({ where: { id } }))
    .knowledgeDocumentId!;
  env.PROJECT_ANALYSES_PER_DAY = 1; // an unchanged refresh must not need an analysis slot

  downloads();
  const before = downloads();
  const same = await api.post(`${base}/${id}/refresh`).set(auth(token)).expect(200);
  expect(same.body.data.unchanged).toBe(true);
  expect(downloads()).toBe(before);
  expect(await db.projectAnalysisRun.count({ where: { userId } })).toBe(1);

  repos.set('acme/live', { sha: SHA2, files: { ...nextRepo } });
  env.PROJECT_ANALYSES_PER_DAY = 5;
  const changed = await api.post(`${base}/${id}/refresh`).set(auth(token)).expect(200);
  expect(changed.body.data.unchanged).toBe(false);
  expect(changed.body.data.repository.commitSha).toBe(SHA2);
  expect(
    changed.body.data.repository.analysis.facts.some(
      (f: { id: string }) => f.id === 'model:prisma:Post',
    ),
  ).toBe(true);
  expect(downloads()).toBe(before + 1);
  expect(await db.projectAnalysisRun.count({ where: { userId } })).toBe(2);
  expect(await db.knowledgeDocument.count({ where: { id: oldDoc } })).toBe(0);
  const row = await db.projectRepository.findFirstOrThrow({ where: { id } });
  const chunks = await db.knowledgeChunk.findMany({
    where: { documentId: row.knowledgeDocumentId! },
  });
  expect(chunks.some((c) => c.sectionTitle === 'prisma/schema.prisma')).toBe(true);
  expect(chunks.some((c) => c.sectionTitle === 'src/app.js')).toBe(false);
  expect(await db.knowledgeDocument.count({ where: { userId } })).toBe(1);
});

it('deletes the repository, its knowledge document and chunks', async () => {
  repos.set('acme/gone', { sha: SHA1, files: expressRepo });
  installGithub();
  const { userId, token } = await account();
  const { body } = await connect(token, 'https://github.com/acme/gone').expect(201);
  await api.delete(`${base}/${body.data.id}`).set(auth(token)).expect(200);
  expect(await db.projectRepository.count({ where: { userId } })).toBe(0);
  expect(await db.knowledgeDocument.count({ where: { userId } })).toBe(0);
  expect(await db.knowledgeChunk.count({ where: { ownerId: userId } })).toBe(0);
  await api.delete(`${base}/${body.data.id}`).set(auth(token)).expect(404);
});

it('isolates repositories per user', async () => {
  repos.set('acme/mine', { sha: SHA1, files: expressRepo });
  installGithub();
  const owner = await account();
  const other = await account();
  const { body } = await connect(owner.token, 'https://github.com/acme/mine').expect(201);
  const id = body.data.id as string;
  const before = downloads();
  await api.get(`${base}/${id}`).set(auth(other.token)).expect(404);
  await api
    .post(`${base}/${id}/ask`)
    .set(auth(other.token))
    .send({ question: 'What framework is used?' })
    .expect(404);
  await api.post(`${base}/${id}/refresh`).set(auth(other.token)).expect(404);
  await api.post(`${base}/${id}/ai-summary`).set(auth(other.token)).expect(404);
  await api.delete(`${base}/${id}`).set(auth(other.token)).expect(404);
  await api.get(`${base}/not-a-uuid`).set(auth(other.token)).expect(404);
  expect((await api.get(base).set(auth(other.token)).expect(200)).body.data.repositories).toEqual(
    [],
  );
  expect(downloads()).toBe(before);
  expect(await db.projectRepository.count({ where: { userId: owner.userId } })).toBe(1);
  await api.get(`${base}/${id}`).set(auth(owner.token)).expect(200);
  // The same repository can be connected independently by another user.
  await connect(other.token, 'https://github.com/acme/mine').expect(201);
});

it('answers grounded questions with citations and returns NOT_FOUND otherwise', async () => {
  repos.set('acme/ask', { sha: SHA1, files: expressRepo });
  installGithub();
  const { token } = await account();
  const { body } = await connect(token, 'https://github.com/acme/ask').expect(201);
  const ask = (question: string) =>
    api.post(`${base}/${body.data.id}/ask`).set(auth(token)).send({ question });
  const grounded = (await ask('How is authentication done with JWT?').expect(200)).body.data;
  expect(grounded.status).toBe('GROUNDED');
  expect(grounded.factIds).toContain('auth:jwt-authentication');
  expect(grounded.citations.length).toBeGreaterThan(0);
  for (const c of grounded.citations)
    expect(
      (expressRepo[c.path] as string)
        .split('\n')
        .slice(c.startLine - 1, c.endLine)
        .join('\n'),
    ).toContain(c.snippet);
  const unrelated = (await ask('What is the capital of France?').expect(200)).body.data;
  expect(unrelated).toEqual({
    status: 'NOT_FOUND',
    answer: "I couldn't find this in your repository.",
    citations: [],
    factIds: [],
  });
  await ask('hi').expect(400);
});

const summaryJson = (sections: Array<{ title: string; body: string; factIds: string[] }>) => ({
  content: JSON.stringify({ sections }),
  vendor: 'gemini',
  model: 'm',
  latencyMs: 1,
  fallbackUsed: false,
});
const credits = async (userId: string) =>
  (await db.usageCredit.findUniqueOrThrow({ where: { userId } })).aiCreditsRemaining;

it('AI write-up: settles credits once, caches per commit and drops invented fact ids', async () => {
  repos.set('acme/ai', { sha: SHA1, files: expressRepo });
  installGithub();
  const { userId, token } = await account();
  const { body } = await connect(token, 'https://github.com/acme/ai').expect(201);
  const id = body.data.id as string;
  const start = await credits(userId);
  provider.structured.mockResolvedValueOnce(
    summaryJson([
      { title: 'Stack', body: 'Express API.', factIds: ['stack:express'] },
      { title: 'Invented', body: 'Uses Kafka.', factIds: ['stack:kafka'] },
    ]),
  );
  const first = (await api.post(`${base}/${id}/ai-summary`).set(auth(token)).expect(200)).body.data;
  expect(first).toMatchObject({ mode: 'AI', cached: false, creditsCharged: 1 });
  expect(first.sections.map((s: { title: string }) => s.title)).toEqual(['Stack']);
  expect(await credits(userId)).toBe(start - 1);
  expect(
    (
      await db.aiOperationLedger.findFirstOrThrow({
        where: { userId, operation: 'PROJECT_SUMMARY' },
      })
    ).status,
  ).toBe('CHARGED');
  const prompt = provider.structured.mock.calls[0]![2] as Array<{ content: string }>;
  expect(prompt[1]!.content).toContain('stack:express');
  expect(prompt[1]!.content).not.toContain('server.js');

  const second = (await api.post(`${base}/${id}/ai-summary`).set(auth(token)).expect(200)).body
    .data;
  expect(second).toMatchObject({ mode: 'AI', cached: true, creditsCharged: 0 });
  expect(provider.structured).toHaveBeenCalledTimes(1);
  expect(await credits(userId)).toBe(start - 1);
  const detail = (await api.get(`${base}/${id}`).set(auth(token)).expect(200)).body.data;
  expect(detail.aiSummary.sections).toHaveLength(1);
  expect(detail.hasAiSummary).toBe(true);

  // A new commit invalidates the cached write-up.
  repos.set('acme/ai', { sha: SHA2, files: expressRepo });
  await api.post(`${base}/${id}/refresh`).set(auth(token)).expect(200);
  expect((await api.get(`${base}/${id}`).set(auth(token))).body.data.aiSummary).toBeNull();
});

it('AI write-up: releases credits and falls back when output is invalid, the provider fails or credits are missing', async () => {
  repos.set('acme/fallback', { sha: SHA1, files: expressRepo });
  installGithub();
  const { userId, token } = await account();
  const { body } = await connect(token, 'https://github.com/acme/fallback').expect(201);
  const id = body.data.id as string;
  const start = await credits(userId);
  const call = async () =>
    (await api.post(`${base}/${id}/ai-summary`).set(auth(token)).expect(200)).body.data;

  provider.structured.mockResolvedValueOnce(
    summaryJson([{ title: 'Bad', body: 'x', factIds: ['ghost'] }]),
  );
  const invalid = await call();
  expect(invalid).toMatchObject({ mode: 'DETERMINISTIC', creditsCharged: 0 });
  expect(invalid.sections.length).toBeGreaterThan(0);
  expect(await credits(userId)).toBe(start);
  expect(
    (
      await db.aiOperationLedger.findFirstOrThrow({
        where: { userId, operation: 'PROJECT_SUMMARY' },
      })
    ).status,
  ).toBe('RELEASED');

  provider.structured.mockRejectedValueOnce(new Error('provider down'));
  expect(await call()).toMatchObject({ mode: 'DETERMINISTIC' });
  provider.structured.mockResolvedValueOnce(null);
  expect(await call()).toMatchObject({ mode: 'DETERMINISTIC' });
  expect(await credits(userId)).toBe(start);

  await db.usageCredit.update({
    where: { userId },
    data: { aiCreditsRemaining: 0, bonusRemaining: 0 },
  });
  const calls = provider.structured.mock.calls.length;
  expect(await call()).toMatchObject({ mode: 'DETERMINISTIC', creditsCharged: 0 });
  expect(provider.structured.mock.calls.length).toBe(calls);

  provider.selected.mockResolvedValue(undefined);
  expect(await call()).toMatchObject({ mode: 'DETERMINISTIC' });
  expect(provider.structured.mock.calls.length).toBe(calls);
  expect((await db.projectRepository.findFirstOrThrow({ where: { id } })).aiSummary).toBeNull();
});

import { generateKeyPairSync } from 'node:crypto';
import { answerQuestion } from '../src/modules/projects/ask.js';
import type { SearchableChunkRow } from '../src/modules/interview/retrieval.js';
const depth = '/api/v1/projects';
it('links and unlinks a guide only for the owner of both records', async () => {
  const a = await account(),
    b = await account();
  repos.set('demo/link', { sha: SHA1, files: expressRepo });
  installGithub();
  const repo = (await connect(a.token, 'https://github.com/demo/link').expect(201)).body.data;
  const guide = async (userId: string) =>
    db.interviewProjectGuide.create({
      data: {
        userId,
        projectKey: 'app',
        projectTitle: 'App',
        sourceSnapshot: {},
        deepDivePayload: {},
        inputHash: 'fixture',
      },
    });
  const mine = await guide(a.userId),
    other = await guide(b.userId);
  const patch = (token: string, id: string, projectRepositoryId: string | null) =>
    api
      .patch('/api/v1/interview/projects/' + id + '/repository')
      .set(auth(token))
      .send({ projectRepositoryId });
  await patch(b.token, mine.id, repo.id).expect(404);
  await patch(b.token, other.id, repo.id).expect(404);
  await patch(a.token, mine.id, repo.id).expect(200);
  expect(
    (await db.interviewProjectGuide.findUniqueOrThrow({ where: { id: mine.id } }))
      .projectRepositoryId,
  ).toBe(repo.id);
  await patch(a.token, mine.id, null).expect(200);
  expect(
    (await db.interviewProjectGuide.findUniqueOrThrow({ where: { id: mine.id } }))
      .projectRepositoryId,
  ).toBeNull();
});
it('compares normalized claims with cited evidence and ranks distinct job gaps within bounds', async () => {
  const { userId, token } = await account(),
    other = await account();
  const report = async (path: string, who = token) =>
    (
      await api
        .get(depth + '/' + path)
        .set(auth(who))
        .expect(200)
    ).body.data;
  await db.userSkill.createMany({
    data: ['ioredis', 'postgres', 'node'].map((name) => ({ userId, name })),
  });
  expect(await report('consistency')).toMatchObject({
    repositories: 0,
    items: expect.arrayContaining([
      expect.objectContaining({ skill: 'postgresql', status: 'UNSUPPORTED_CLAIM' }),
    ]),
  });
  repos.set('demo/report', { sha: SHA1, files: expressRepo });
  installGithub();
  await connect(token, 'https://github.com/demo/report').expect(201);
  const resume = await db.resume.create({ data: { userId, title: 'Evidence CV' } });
  const version = await db.resumeVersion.create({
    data: {
      userId,
      resumeId: resume.id,
      versionNumber: 1,
      originalFileName: 'cv.pdf',
      fileType: 'PDF',
      mimeType: 'application/pdf',
      fileSizeBytes: 10,
      storageKey: randomUUID(),
      extractedText: 'Docker',
      parsedData: { create: { structuredData: { skills: [{ name: 'Docker' }] } } },
    },
  });
  await db.resume.update({ where: { id: resume.id }, data: { activeVersionId: version.id } });
  const data = await report('consistency');
  expect(data.items).toContainEqual(
    expect.objectContaining({ skill: 'node.js', status: 'SUPPORTED' }),
  );
  expect(data.items).toContainEqual(
    expect.objectContaining({
      skill: 'docker',
      status: 'SUPPORTED',
      claims: ['Evidence CV / Skills'],
    }),
  );
  expect(data.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        skill: 'redis',
        status: 'SUPPORTED',
        proofs: expect.arrayContaining([
          expect.objectContaining({ repositoryId: expect.any(String) }),
        ]),
      }),
      expect.objectContaining({ skill: 'bullmq', status: 'UNCLAIMED_STRENGTH' }),
    ]),
  );
  expect((await report('consistency', other.token)).items).toEqual([]);
  const source = await db.jobSource.create({
    data: { name: 'skills', type: 'LEVER', baseUrl: 'https://jobs.lever.co/skills' },
  });
  const jobs = Array.from({ length: 51 }, (_, n) => ({
    id: randomUUID(),
    sourceId: source.id,
    externalId: String(n),
    title: 'Developer',
    description: 'Developer',
    jobUrl: 'https://example.org',
    applyUrl: 'https://example.org',
    sourcePlatform: 'LEVER' as const,
    fingerprint: randomUUID(),
    skills:
      n === 0
        ? ['Excluded']
        : ['Kubernetes', 'Kubernetes', 'redis', 'pg', ...(n === 1 ? ['Go'] : [])],
  }));
  await db.job.createMany({ data: jobs });
  await db.savedJob.createMany({
    data: jobs.map(({ id }, n) => ({
      userId,
      jobId: id,
      createdAt: new Date(1700000000000 + n * 1000),
    })),
  });
  await db.application.create({
    data: { userId, jobId: jobs[1]!.id, applyUrl: 'https://example.org' },
  });
  const result = await report('knowledge-gaps');
  expect(result.jobs).toBe(50);
  expect(result.gaps.map((g: { skill: string }) => g.skill)).toEqual(['kubernetes', 'go']);
  expect(result.gaps[0].count).toBe(50);
  expect(result.strengths).toHaveLength(2);
  await db.job.update({
    where: { id: jobs[0]!.id },
    data: { skills: [], requirements: ['Practical experience with Terraform required'] },
  });
  await db.jobMatch.create({
    data: {
      userId,
      jobId: jobs[0]!.id,
      score: 95,
      skillMatchPct: 90,
      experienceMatch: true,
      locationMatch: true,
      salaryMatch: true,
      explanation: 'fixture',
      recommendation: 'STRONG_MATCH',
    },
  });
  const matched = await report('knowledge-gaps');
  expect(matched.jobs).toBe(51);
  expect(matched.gaps).toContainEqual(expect.objectContaining({ skill: 'terraform', count: 1 }));
  expect((await report('knowledge-gaps', other.token)).jobs).toBe(0);
});
it('ranks focused chunks using BM25 and rejects unrelated queries', () => {
  const rows = ['redis ' + 'padding '.repeat(80), 'redis redis'].map((content, index) => ({
    id: String(index),
    content,
    pageNumber: 1,
    sectionTitle: index + '.ts',
  })) as SearchableChunkRow[];
  expect(answerQuestion('redis', [], rows).citations[0]?.path).toBe('1.ts');
  expect(answerQuestion('quantum chemistry', [], rows).status).toBe('NOT_FOUND');
});
it('gates GitHub, binds single-use state, encrypts and rotates tokens and erases private snapshots', async () => {
  const prev = {
    GITHUB_APP_ID: env.GITHUB_APP_ID,
    GITHUB_APP_CLIENT_ID: env.GITHUB_APP_CLIENT_ID,
    GITHUB_APP_CLIENT_SECRET: env.GITHUB_APP_CLIENT_SECRET,
    GITHUB_APP_SLUG: env.GITHUB_APP_SLUG,
    GITHUB_APP_PRIVATE_KEY: env.GITHUB_APP_PRIVATE_KEY,
    AI_CONFIG_ENCRYPTION_KEY: env.AI_CONFIG_ENCRYPTION_KEY,
  };
  try {
    const a = await account(),
      b = await account(),
      path = depth + '/github';
    env.GITHUB_APP_ID = undefined;
    const start = () => api.post(path + '/start').set(auth(a.token));
    await start().expect(404);
    const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ type: 'pkcs8', format: 'pem' })
      .toString();
    Object.assign(env, {
      GITHUB_APP_ID: '123',
      GITHUB_APP_CLIENT_ID: 'client',
      GITHUB_APP_CLIENT_SECRET: 'test-only',
      GITHUB_APP_SLUG: 'demo',
      GITHUB_APP_PRIVATE_KEY: privateKey,
      AI_CONFIG_ENCRYPTION_KEY: 'ad'.repeat(32),
    });
    let exchanges = 0,
      fail = false,
      unsafe = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init: RequestInit) => {
        const url = String(input);
        const header = new Headers(init.headers).get('authorization');
        if (url.endsWith('/app')) {
          expect(header?.split('.')).toHaveLength(3);
          return Response.json({ id: 123, slug: 'demo' });
        }
        if (url.includes('oauth/access_token')) {
          exchanges++;
          return fail
            ? Response.json({ error: 'expired' })
            : Response.json({
                access_token: 'private-token-' + exchanges,
                refresh_token: 'refresh-token',
                expires_in: 3600,
              });
        }
        if (url.startsWith('https://codeload.github.com/')) {
          expect(header).toBeNull();
          return new Response(gzipSync(repoTar(expressRepo, 'secret-' + SHA1)));
        }
        expect(header).toBe('Bearer private-token-2');
        if (url.includes('/user/installations?'))
          return Response.json({ total_count: 1, installations: [{ id: 99, app_id: 123 }] });
        if (url.includes('/99/repositories?'))
          return Response.json({
            total_count: 1,
            repositories: [{ full_name: 'demo/secret', private: true }],
          });
        if (url.includes('/commits/')) return Response.json({ sha: SHA1 });
        if (url.includes('/tarball/'))
          return Response.redirect(
            unsafe
              ? 'https://example.org/bad'
              : 'https://codeload.github.com/demo/secret/legacy.tar.gz/' + SHA1,
            302,
          );
        if (url.endsWith('/demo/secret'))
          return Response.json({
            full_name: 'demo/secret',
            private: true,
            default_branch: 'main',
            size: 10,
          });
        throw Error('Unexpected request');
      }),
    );
    const state = async () =>
      new URL((await start().expect(200)).body.data.url).searchParams.get('state')!;
    const finish = (state: string, token = a.token) =>
      api
        .post(path + '/callback')
        .set(auth(token))
        .send({ code: 'test', state });
    const old = await state();
    await db.gitHubAuthState.update({
      where: { userId: a.userId },
      data: { expiresAt: new Date(0) },
    });
    await finish(old).expect(400);
    const good = await state();
    await finish(good + 'x').expect(400);
    await finish(good, b.token).expect(400);
    const done = await finish(good).expect(200);
    expect(done.text).not.toContain('private-token');
    await finish(good).expect(400);
    expect(exchanges).toBe(1);
    const where = { userId: a.userId };
    const expire = () => db.gitHubConnection.update({ where, data: { expiresAt: new Date(0) } });
    const saved = await expire();
    expect(saved.access).not.toContain('private-token');
    expect(saved.refresh).not.toContain('refresh-token');
    const list = () => api.get(path + '/repositories').set(auth(a.token));
    expect((await list().expect(200)).body.data.repositories).toEqual(['demo/secret']);
    expect(exchanges).toBe(2);
    const ingest = () =>
      api
        .post(path + '/repositories')
        .set(auth(a.token))
        .send({ fullName: 'demo/secret' });
    unsafe = true;
    await ingest().expect(404);
    unsafe = false;
    const repo = (await ingest().expect(201)).body.data;
    expect(repo.visibility).toBe('PRIVATE');
    expect((await api.get(base).set(auth(a.token)).expect(200)).body.data.github.connected).toBe(
      true,
    );
    await api
      .post(base + '/' + repo.id + '/ai-summary')
      .set(auth(a.token))
      .expect(200);
    expect(provider.structured).not.toHaveBeenCalled();
    await api
      .get(base + '/' + repo.id)
      .set(auth(b.token))
      .expect(404);
    expect(await db.knowledgeChunk.count({ where: { ownerId: a.userId } })).toBeGreaterThan(0);
    await expire();
    fail = true;
    await list().expect(409);
    expect((await db.gitHubConnection.findUniqueOrThrow({ where })).needsReauth).toBe(true);
    await api.delete(path).set(auth(a.token)).expect(200);
    expect(await db.gitHubConnection.count({ where })).toBe(0);
    expect(await db.projectRepository.count({ where })).toBe(0);
    expect(await db.knowledgeDocument.count({ where })).toBe(0);
    expect(await db.knowledgeChunk.count({ where: { ownerId: a.userId } })).toBe(0);
  } finally {
    Object.assign(env, prev);
  }
}, 30000);
