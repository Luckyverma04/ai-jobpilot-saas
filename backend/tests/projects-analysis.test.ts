import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { env } from '../src/config/env.js';
import { analyzeRepository } from '../src/modules/projects/analyze.js';
import { answerQuestion, NOT_FOUND_ANSWER } from '../src/modules/projects/ask.js';
import { parseRepositoryUrl } from '../src/modules/projects/github.js';
import { classifyPath, selectSourceFiles, unpack, MAX_FILES } from '../src/modules/projects/ingest.js';
import { envNamesOnly, redactSecrets } from '../src/modules/projects/redact.js';
import { chunkSourceFiles } from '../src/modules/projects/projects.service.js';
import { deterministicSections, validateSummary } from '../src/modules/projects/summary.js';
import { readTar, TarError } from '../src/modules/projects/tar.js';
import { buildQuestions, buildViews } from '../src/modules/projects/views.js';
import { expressRepo, nextRepo, repoTar, tarOf } from './projectFixtures.js';
import type { SearchableChunkRow } from '../src/modules/interview/retrieval.js';

const filesOf = (repo: Record<string, string>) => Object.entries(repo).map(([path, content]) => ({ path, content }));

describe('repository URL validation', () => {
  it('accepts plain, .git and trailing-slash URLs and normalises case', () => {
    expect(parseRepositoryUrl('https://github.com/Octo-Cat/Hello.World')).toMatchObject({
      owner: 'Octo-Cat', name: 'Hello.World', ownerKey: 'octo-cat', nameKey: 'hello.world',
    });
    expect(parseRepositoryUrl('https://github.com/a/b.git').name).toBe('b');
    expect(parseRepositoryUrl('https://github.com/a/b/').name).toBe('b');
  });
  it.each([
    'http://github.com/a/b',
    'https://gitlab.com/a/b',
    'https://github.com.evil.io/a/b',
    'https://github.com/a/b/tree/main',
    'https://github.com/a/b?tab=readme',
    'https://github.com/a/b#readme',
    'https://user:pw@github.com/a/b',
    'https://github.com:8443/a/b',
    'https://github.com/a',
    'https://github.com/-bad_owner!/b',
    'https://github.com/a/..',
    'https://github.com/a/.git',
    'git@github.com:a/b.git',
    '',
  ])('rejects %s', (url) => {
    expect(() => parseRepositoryUrl(url)).toThrowError(expect.objectContaining({ code: 'INVALID_REPOSITORY_URL' }));
  });
});

describe('tar reader', () => {
  it('reads regular files, strips the top folder, handles long names and skips links and directories', () => {
    const longName = 'src/' + 'deep/'.repeat(30) + 'file.ts';
    const tar = tarOf([
      { name: 'demo-abc/', type: '5' },
      { name: 'demo-abc/a.txt', content: 'hello' },
      { name: 'demo-abc/link', type: '2', linkname: '/etc/passwd' },
      { name: 'demo-abc/hard', type: '1', linkname: 'a.txt' },
      { name: 'demo-abc/dev', type: '3' },
      { name: 'demo-abc/' + longName, content: 'long' },
      { name: 'top-level-file', content: 'ignored' },
    ]);
    const files = [...readTar(tar)];
    expect(files.map((f) => f.path)).toEqual(['a.txt', longName]);
    expect(files[0]!.data.toString()).toBe('hello');
  });
  it('rejects parent traversal, absolute paths and NUL bytes', () => {
    for (const name of ['demo/../../etc/passwd', '/etc/passwd', 'demo/a/../../b', 'demo\\evil'])
      expect(() => [...readTar(tarOf([{ name, content: 'x' }]))]).toThrow(TarError);
  });
  it('rejects corrupt and truncated archives', () => {
    const tar = tarOf([{ name: 'demo/a.txt', content: 'hello' }]);
    tar[10] = tar[10]! ^ 0xff;
    expect(() => [...readTar(tar)]).toThrow(TarError);
    expect(() => [...readTar(tarOf([{ name: 'demo/a.txt', content: 'x'.repeat(2000) }]).subarray(0, 700))]).toThrow(TarError);
  });
});

describe('source selection and caps', () => {
  const select = (files: Record<string, string | Buffer>, top = 'demo') =>
    selectSourceFiles(tarOf(Object.entries(files).map(([path, content]) => ({ name: `${top}/${path}`, content }))));

  it('keeps allowlisted text sources and records why others were skipped', () => {
    const big = 'x'.repeat(200 * 1024 + 1);
    const result = select({
      'src/index.ts': 'export const a = 1;\n',
      'Dockerfile': 'FROM node\n',
      'package-lock.json': '{}',
      'node_modules/lib/index.js': 'x',
      'dist/out.js': 'x',
      'src/app.min.js': 'x',
      'logo.png': 'x',
      'src/big.ts': big,
      'src/blob.ts': Buffer.from([65, 0, 66]),
      '.env': 'SECRET=hunter2hunter2',
      'keys/server.pem': 'x',
      'id_rsa': 'x',
      'config/credentials.json': '{}',
    });
    expect(result.files.map((f) => f.path).sort()).toEqual(['Dockerfile', 'src/index.ts']);
    expect(result.skipped).toMatchObject({
      lockfile: 1, 'excluded-dir': 2, generated: 1, unsupported: 1, 'too-large': 1, binary: 1, sensitive: 4,
    });
    expect(result.skippedCount).toBe(11);
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });
  it('never decodes sensitive files', () => {
    for (const path of ['.env', '.env.local', '.env.production', 'a/b.pem', 'a/b.key', 'id_rsa.pub', 'x.p12', 'credentials-prod.json'])
      expect(classifyPath(path)).toBe('sensitive');
    expect(classifyPath('.env.example')).toBeNull();
  });
  it('caps file count and total bytes', () => {
    const many: Record<string, string> = {};
    for (let i = 0; i < MAX_FILES + 5; i++) many[`f${i}.ts`] = 'a';
    const byCount = select(many);
    expect(byCount.files).toHaveLength(MAX_FILES);
    expect(byCount.skipped.cap).toBe(5);
    const chunk = 'a'.repeat(190 * 1024);
    const bySize = select(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`s${i}.ts`, chunk])));
    expect(bySize.bytesStored).toBeLessThanOrEqual(3 * 1024 * 1024);
    expect(bySize.skipped.cap).toBeGreaterThan(0);
  });
  it('redacts secrets and keeps only names from env templates', () => {
    const result = select({ '.env.example': 'API_KEY=abc123\nexport DB_URL=postgres://u:p@h/db\n# note\n', 'a.ts': 'const token = "abcdefghijk";' });
    expect(result.files.find((f) => f.path === '.env.example')!.content).toBe('API_KEY=\nDB_URL=\n\n');
    expect(result.files.find((f) => f.path === 'a.ts')!.content).toBe('const token = "[REDACTED]";');
    expect(envNamesOnly('A=1\nnot a var')).toBe('A=\n');
  });
  it('rejects decompression bombs and invalid gzip', async () => {
    const previous = env.GITHUB_MAX_UNPACKED_MB;
    env.GITHUB_MAX_UNPACKED_MB = 1;
    try {
      await expect(unpack(gzipSync(Buffer.alloc(3 * 1024 * 1024)))).rejects.toMatchObject({ statusCode: 413, code: 'REPOSITORY_TOO_LARGE' });
      await expect(unpack(Buffer.from('not gzip'))).rejects.toMatchObject({ code: 'ARCHIVE_INVALID' });
      expect((await unpack(gzipSync(Buffer.from('ok')))).toString()).toBe('ok');
    } finally {
      env.GITHUB_MAX_UNPACKED_MB = previous;
    }
  });
});

describe('secret redaction', () => {
  const aws = 'AKIA' + 'IOSFODNN7EXAMPLE';
  const cases: Array<[string, string]> = [
    ['aws', `key = "${aws}"`],
    ['github', 'x = ghp_' + 'a'.repeat(36)],
    ['github fine-grained', 'x = github_pat_' + 'A1b2'.repeat(10)],
    ['stripe live', 'k = sk_live_' + '4eC39HqLyjWDarjtT1zdp7dc'],
    ['stripe test', 'k = sk_test_' + '4eC39HqLyjWDarjtT1zdp7dc'],
    ['stripe restricted', 'k = rk_live_' + '4eC39HqLyjWDarjtT1zdp7dc'],
    ['slack', 'k = xoxb-' + '1234567890-abcdefghij'],
    ['google', 'k = AIza' + 'SyA-abcdefghijklmnopqrstuvwxyz012345'],
    ['jwt', 'k = eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123_-xyz'],
    ['generic password', 'const password = "hunter2hunter2";'],
    ['generic json', '"apiKey": "abcdefgh12345678"'],
  ];
  it.each(cases)('redacts %s', (_name, text) => {
    const out = redactSecrets(text);
    expect(out).toContain('[REDACTED]');
    expect(out).not.toMatch(/AKIAIOSFODNN7EXAMPLE|ghp_a{36}|sk_live_4eC|sk_test_4eC|rk_live_4eC|xoxb-1234|AIzaSyA|hunter2hunter2|abcdefgh12345678|abcDEF123/);
  });
  it('redacts private key blocks without changing the line count', () => {
    const text = 'a\n-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\nxyz\n-----END RSA PRIVATE KEY-----\nb';
    const out = redactSecrets(text);
    expect(out).not.toContain('MIIEabc');
    expect(out.split('\n')).toHaveLength(text.split('\n').length);
    expect(out.startsWith('a\n[REDACTED]')).toBe(true);
    expect(out.endsWith('\nb')).toBe(true);
  });
  it('leaves ordinary code alone', () => {
    const code = 'const token = getToken();\nconst password = req.body.password;';
    expect(redactSecrets(code)).toBe(code);
  });
});

function assertEvidence(repo: Record<string, string>, facts: ReturnType<typeof analyzeRepository>['facts']) {
  for (const fact of facts) {
    if (fact.status === 'IMPLEMENTED') expect(fact.evidence.length, fact.id).toBeGreaterThan(0);
    else expect(fact.reason, fact.id).toBeTruthy();
    for (const e of fact.evidence) {
      expect(repo[e.path], `${fact.id} -> ${e.path}`).toBeDefined();
      const lines = repo[e.path]!.split('\n');
      expect(e.startLine).toBeGreaterThanOrEqual(1);
      expect(e.endLine).toBeLessThanOrEqual(lines.length);
      expect(lines.slice(e.startLine - 1, e.endLine).join('\n')).toContain(e.snippet);
      expect(e.snippet.length).toBeLessThanOrEqual(300);
    }
  }
}

describe('analyzer: Express + Mongoose + Redis + BullMQ repository', () => {
  const result = analyzeRepository(filesOf(expressRepo));
  const byId = new Map(result.facts.map((f) => [f.id, f]));
  const ids = [...byId.keys()];

  it('detects the stack, routes, middleware, models and relations with evidence', () => {
    for (const id of ['stack:express', 'stack:mongoose', 'cache:redis', 'queue:bullmq', 'auth:jwt-authentication', 'auth:password-hashing-bcrypt', 'testing:jest'])
      expect(byId.get(id)?.status, id).toBe('IMPLEMENTED');
    expect(ids).toEqual(expect.arrayContaining(['route:GET /health', 'route:GET /', 'route:POST /login']));
    expect(ids).toEqual(expect.arrayContaining(['middleware:express.json', 'middleware:authMiddleware', 'middleware:usersRouter']));
    expect(byId.get('model:mongoose:User')!.detail).toContain('name, email, password');
    expect(result.dataModel.relations).toEqual([{ from: 'Post', to: 'User', via: 'author', factId: 'relation:mongoose:Post->User:author' }]);
    expect(byId.get('relation:mongoose:Post->User:author')!.evidence[0]).toMatchObject({ path: 'src/models/Post.js', startLine: 5 });
  });
  it('detects auth, queues, docker, compose, CI, env and tests', () => {
    expect(byId.get('queue:bullmq:email')!.evidence.map((e) => e.startLine)).toEqual([3, 4]);
    expect(byId.get('docker:dockerfile:Dockerfile')!.detail).toContain('FROM node:20-alpine');
    expect(byId.get('docker:dockerfile:Dockerfile')!.detail).toContain('EXPOSE 3000');
    expect(byId.get('docker:service:docker-compose.yml:redis')!.label).toContain('redis:7');
    expect(byId.get('docker:service:docker-compose.yml:mongo')!.label).toContain('mongo:7');
    expect(byId.get('docker:service:docker-compose.yml:api')!.label).toContain('built from source');
    expect(byId.get('ci:.github/workflows/ci.yml')!.detail).toContain('Jobs: test');
    expect(byId.get('config:env-example')!.detail).toContain('JWT_SECRET');
    expect(byId.get('config:env-usage')!.detail).toContain('REDIS_URL');
    expect(byId.get('testing:files')!.evidence[0]!.path).toBe('tests/users.test.js');
  });
  it('only evidences paths and lines that exist', () => assertEvidence(expressRepo, result.facts));
  it('derives suggestions from missing evidence only', () => {
    expect(byId.get('suggest:redis-ttl')).toMatchObject({ status: 'SUGGESTED', evidence: [] });
    expect(ids).toEqual(expect.arrayContaining(['suggest:rate-limiting', 'suggest:input-validation', 'suggest:queue-retries']));
    expect(ids).not.toContain('suggest:tests');
    expect(ids).not.toContain('suggest:ci');
    expect(byId.get('assumed:rest-api')!.status).toBe('ASSUMED');
  });
  it('is deterministic regardless of input order', () => {
    expect(analyzeRepository(filesOf(expressRepo).reverse())).toEqual(result);
  });
  it('builds views and questions that reference only existing facts', () => {
    const views = buildViews(result);
    const questions = buildQuestions(result);
    expect(views.overview.summary).toContain('Express');
    expect(views.requestLifecycle.map((s) => s.title)).toEqual(['Entry point', 'Middleware', 'Authentication', 'Routes', 'Data layer', 'Caching and queues']);
    expect(views.risks.map((r) => r.factId)).toContain('suggest:redis-ttl');
    const known = new Set(result.facts.map((f) => f.id));
    const referenced = [
      ...views.overview.factIds, ...views.auth.factIds, ...views.cachingAndQueues.factIds,
      ...views.requestLifecycle.flatMap((s) => s.factIds), ...views.dataModel.models.map((m) => m.factId),
    ];
    for (const id of referenced) expect(known.has(id), id).toBe(true);
    expect(questions.length).toBeGreaterThan(5);
    expect(questions.length).toBeLessThanOrEqual(25);
    expect(new Set(questions.map((q) => q.question)).size).toBe(questions.length);
    for (const q of questions) {
      expect(q.evidenceRefs.length).toBeGreaterThan(0);
      for (const ref of q.evidenceRefs) expect(known.has(ref), ref).toBe(true);
      expect(q.answerOutline.length).toBeGreaterThan(0);
    }
    expect(questions.find((q) => q.id === 'q:queue:bullmq:email')!.question).toBe('Why did you use BullMQ for the "email" queue, and how do you handle retries and failures?');
    const suggestion = questions.find((q) => q.kind === 'SUGGESTION')!;
    expect(suggestion.question).toMatch(/^How would you add .*\(Suggestion: not implemented in this repository\)$/);
    expect(questions.filter((q) => q.kind === 'IMPLEMENTED').every((q) => !q.question.startsWith('How would you add'))).toBe(true);
    expect(deterministicSections(views).length).toBeGreaterThan(0);
  });
});

describe('analyzer: Next.js + Prisma repository', () => {
  const result = analyzeRepository(filesOf(nextRepo));
  const byId = new Map(result.facts.map((f) => [f.id, f]));
  it('detects Prisma models and relations once each', () => {
    expect([...byId.keys()].filter((id) => id.startsWith('model:prisma:'))).toEqual(['model:prisma:Comment', 'model:prisma:Post', 'model:prisma:User']);
    expect(result.dataModel.relations.map((r) => `${r.from}->${r.to}:${r.via}`).sort()).toEqual(['Comment->Post:post', 'Post->User:author']);
    expect(byId.get('model:prisma:Post')!.evidence[0]).toMatchObject({ path: 'prisma/schema.prisma', startLine: 11, endLine: 17 });
  });
  it('detects file-based routes, deployment config, tests and stack', () => {
    expect(byId.get('route:GET /api/posts')).toBeDefined();
    expect(byId.get('route:POST /api/posts')).toBeDefined();
    expect(byId.get('route:ANY /api/health')).toBeDefined();
    expect([...byId.keys()].some((id) => id.startsWith('deploy:vercel'))).toBe(true);
    for (const id of ['stack:next-js', 'stack:prisma', 'stack:react', 'testing:vitest', 'testing:files']) expect(byId.has(id), id).toBe(true);
  });
  it('evidences existing paths and lines', () => assertEvidence(nextRepo, result.facts));
  it('suggests CI and rate limiting but not tests or validation', () => {
    const suggested = result.facts.filter((f) => f.status === 'SUGGESTED').map((f) => f.id);
    expect(suggested).toEqual(expect.arrayContaining(['suggest:ci', 'suggest:rate-limiting']));
    expect(suggested).not.toContain('suggest:tests');
    expect(suggested).not.toContain('suggest:input-validation');
  });
  it('suggests tests when none exist', () => {
    const bare = analyzeRepository([{ path: 'a.js', content: 'const express = require("express");\nconst app = express();\napp.get("/x", () => {});\n' }]);
    expect(bare.facts.map((f) => f.id)).toEqual(expect.arrayContaining(['suggest:tests', 'suggest:ci', 'route:GET /x']));
  });
});

describe('ask: grounded answers only', () => {
  const analysis = analyzeRepository(filesOf(expressRepo));
  const rows: SearchableChunkRow[] = chunkSourceFiles(filesOf(expressRepo)).map((c, i) => ({
    id: String(i), documentId: 'd', ownerId: 'u', visibility: 'PRIVATE', chunkIndex: c.chunkIndex, content: c.content,
    pageNumber: c.pageNumber, startSeconds: null, endSeconds: null, sectionTitle: c.sectionTitle,
    embeddingModel: null, embeddingDim: null, embeddingJson: null,
    document: { id: 'd', title: 'x', topic: 'project', sourceType: 'CODE', visibility: 'PRIVATE', videoId: null, contentVersion: 1 },
  }));
  it('cites real lines for a supported question', () => {
    const answer = answerQuestion('How does authentication work with JWT tokens?', analysis.facts, rows);
    expect(answer.status).toBe('GROUNDED');
    expect(answer.citations.length).toBeGreaterThan(0);
    for (const c of answer.citations) {
      const lines = expressRepo[c.path]!.split('\n');
      expect(lines.slice(c.startLine - 1, c.endLine).join('\n')).toContain(c.snippet);
    }
    expect(answer.factIds).toContain('auth:jwt-authentication');
  });
  it('answers from stored code even when no fact matches', () => {
    const answer = answerQuestion('Which field is unique?', analysis.facts, rows);
    expect(answer.status).toBe('GROUNDED');
    expect(answer.citations.some((c) => c.path === 'src/models/User.js' && c.snippet.includes('unique'))).toBe(true);
  });
  it.each(['What is the capital of France?', 'Does it use Kubernetes helm charts with blue green rollouts?', 'what is this'])(
    'returns NOT_FOUND for %s',
    (question) => {
      const answer = answerQuestion(question, analysis.facts, rows);
      expect(answer).toEqual({ status: 'NOT_FOUND', answer: NOT_FOUND_ANSWER, citations: [], factIds: [] });
    },
  );
  it('never grounds an answer on suggestions', () => {
    const answer = answerQuestion('Is there rate limiting?', analysis.facts, []);
    expect(answer.status).toBe('NOT_FOUND');
  });
});

describe('AI summary validation', () => {
  const facts = analyzeRepository(filesOf(expressRepo)).facts;
  it('drops sections that cite unknown facts', () => {
    const raw = JSON.stringify({ sections: [
      { title: 'Good', body: 'Uses Express.', factIds: ['stack:express'] },
      { title: 'Invented', body: 'Uses Kafka.', factIds: ['stack:express', 'stack:kafka'] },
    ] });
    expect(validateSummary(raw, facts, 'a'.repeat(40))!.sections.map((s) => s.title)).toEqual(['Good']);
  });
  it('rejects malformed or fully invalid output', () => {
    expect(validateSummary('nope', facts, 'sha')).toBeNull();
    expect(validateSummary(JSON.stringify({ sections: [{ title: 'x', body: 'y', factIds: ['ghost'] }] }), facts, 'sha')).toBeNull();
    expect(validateSummary(JSON.stringify({ sections: [{ title: 'x', body: 'y', factIds: [] }] }), facts, 'sha')).toBeNull();
  });
});

describe('chunking', () => {
  it('keeps start lines so excerpts map back to the file', () => {
    const content = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n');
    const chunks = chunkSourceFiles([{ path: 'a.ts', content }]);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks)
      expect(content.split('\n')[chunk.pageNumber - 1]).toBe(chunk.content.split('\n')[0]);
    expect(chunks.map((c) => c.chunkIndex)).toEqual(chunks.map((_, i) => i));
  });
});
