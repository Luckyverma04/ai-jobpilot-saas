import type { ProjectEvidenceDto, ProjectFactDto } from '@jobpilot/shared';
import { redactSecrets } from './redact.js';

/**
 * Deterministic, pure repository analysis. The input is redacted source text; nothing here
 * executes or imports repository code. Every IMPLEMENTED fact carries line-accurate evidence.
 */
export interface AnalysisInput {
  path: string;
  content: string;
}
export interface DataModelInfo {
  models: Array<{ name: string; fields: string[]; factId: string }>;
  relations: Array<{ from: string; to: string; via: string; factId: string }>;
}
export interface AnalysisResult {
  facts: ProjectFactDto[];
  dataModel: DataModelInfo;
  /** Fact ids of declared web frameworks, and of declared ORMs / database drivers. */
  frameworkIds: string[];
  dataLibraryIds: string[];
}

type Category = ProjectFactDto['category'];
const CATEGORY_ORDER: Category[] = [
  'stack', 'route', 'middleware', 'model', 'relation', 'auth', 'cache', 'queue',
  'docker', 'ci', 'deploy', 'config', 'testing',
];
const MAX_ROUTES = 200;
const MAX_EVIDENCE = 5;
const SNIPPET_LINES = 4;

class Src {
  readonly lines: string[];
  private readonly starts: number[] = [0];
  constructor(
    readonly path: string,
    readonly content: string,
  ) {
    this.lines = content.split('\n');
    for (let i = 0; i < content.length; i++) if (content[i] === '\n') this.starts.push(i + 1);
  }
  get base() {
    return this.path.slice(this.path.lastIndexOf('/') + 1);
  }
  get ext() {
    const dot = this.base.lastIndexOf('.');
    return dot > 0 ? this.base.slice(dot).toLowerCase() : '';
  }
  lineOf(offset: number): number {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }
  evidence(startLine: number, endLine = startLine): ProjectEvidenceDto {
    const end = Math.max(startLine, Math.min(endLine, this.lines.length));
    const last = Math.min(end, startLine + SNIPPET_LINES - 1);
    const snippet = redactSecrets(this.lines.slice(startLine - 1, last).join('\n')).slice(0, 300);
    return { path: this.path, startLine, endLine: end, snippet };
  }
  at(offset: number, length = 0): ProjectEvidenceDto {
    return this.evidence(this.lineOf(offset), this.lineOf(offset + Math.max(0, length - 1)));
  }
  *matches(pattern: RegExp): Generator<RegExpExecArray> {
    const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g');
    for (let m = re.exec(this.content); m; m = re.exec(this.content)) {
      yield m;
      if (m[0] === '') re.lastIndex++;
    }
  }
}

const JS_EXT = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs']);
const isTestPath = (path: string) =>
  /(^|\/)(__tests__|tests?|specs?|e2e|cypress)\//i.test(path) ||
  /\.(test|spec)\.[a-z]+$/i.test(path) ||
  /(^|\/)test_[^/]+\.py$|_test\.py$/.test(path);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type Kind = 'framework' | 'orm' | 'lib';
const DEPENDENCIES: Array<[string, string, Category, Kind]> = [
  ['express', 'Express', 'stack', 'framework'],
  ['fastify', 'Fastify', 'stack', 'framework'],
  ['koa', 'Koa', 'stack', 'framework'],
  ['@nestjs/core', 'NestJS', 'stack', 'framework'],
  ['next', 'Next.js', 'stack', 'framework'],
  ['react', 'React', 'stack', 'framework'],
  ['vue', 'Vue', 'stack', 'framework'],
  ['@angular/core', 'Angular', 'stack', 'framework'],
  ['mongoose', 'Mongoose', 'stack', 'orm'],
  ['mongodb', 'MongoDB driver', 'stack', 'orm'],
  ['prisma', 'Prisma', 'stack', 'orm'],
  ['@prisma/client', 'Prisma', 'stack', 'orm'],
  ['sequelize', 'Sequelize', 'stack', 'orm'],
  ['typeorm', 'TypeORM', 'stack', 'orm'],
  ['pg', 'PostgreSQL driver (pg)', 'stack', 'orm'],
  ['mysql2', 'MySQL driver (mysql2)', 'stack', 'orm'],
  ['redis', 'Redis', 'cache', 'lib'],
  ['ioredis', 'Redis', 'cache', 'lib'],
  ['bullmq', 'BullMQ', 'queue', 'lib'],
  ['bull', 'Bull', 'queue', 'lib'],
  ['kafkajs', 'Kafka (kafkajs)', 'queue', 'lib'],
  ['amqplib', 'RabbitMQ (amqplib)', 'queue', 'lib'],
  ['socket.io', 'Socket.IO', 'stack', 'lib'],
  ['jsonwebtoken', 'JWT authentication', 'auth', 'lib'],
  ['passport', 'Passport', 'auth', 'lib'],
  ['bcrypt', 'Password hashing (bcrypt)', 'auth', 'lib'],
  ['bcryptjs', 'Password hashing (bcrypt)', 'auth', 'lib'],
  ['next-auth', 'NextAuth', 'auth', 'lib'],
  ['zod', 'Zod validation', 'stack', 'lib'],
  ['joi', 'Joi validation', 'stack', 'lib'],
  ['express-validator', 'express-validator', 'stack', 'lib'],
  ['express-rate-limit', 'Rate limiting', 'middleware', 'lib'],
  ['rate-limiter-flexible', 'Rate limiting', 'middleware', 'lib'],
  ['@fastify/rate-limit', 'Rate limiting', 'middleware', 'lib'],
  ['helmet', 'Helmet security headers', 'middleware', 'lib'],
  ['jest', 'Jest', 'testing', 'lib'],
  ['vitest', 'Vitest', 'testing', 'lib'],
  ['mocha', 'Mocha', 'testing', 'lib'],
  ['cypress', 'Cypress', 'testing', 'lib'],
  ['playwright', 'Playwright', 'testing', 'lib'],
  ['@playwright/test', 'Playwright', 'testing', 'lib'],
  ['stripe', 'Stripe', 'stack', 'lib'],
  ['razorpay', 'Razorpay', 'stack', 'lib'],
  ['nodemailer', 'Nodemailer', 'stack', 'lib'],
  ['multer', 'Multer uploads', 'stack', 'lib'],
  ['aws-sdk', 'AWS SDK', 'stack', 'lib'],
  ['@aws-sdk/', 'AWS SDK', 'stack', 'lib'],
  ['cloudinary', 'Cloudinary', 'stack', 'lib'],
  ['openai', 'OpenAI SDK', 'stack', 'lib'],
  ['@google/generative-ai', 'Google Generative AI SDK', 'stack', 'lib'],
];
const PYTHON_DEPENDENCIES: Array<[string, string, Category, Kind]> = [
  ['django', 'Django', 'stack', 'framework'],
  ['flask', 'Flask', 'stack', 'framework'],
  ['fastapi', 'FastAPI', 'stack', 'framework'],
  ['sqlalchemy', 'SQLAlchemy', 'stack', 'orm'],
  ['celery', 'Celery', 'queue', 'lib'],
  ['redis', 'Redis', 'cache', 'lib'],
  ['pytest', 'pytest', 'testing', 'lib'],
];
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function analyzeRepository(input: AnalysisInput[]): AnalysisResult {
  const sources = [...input]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => new Src(f.path, f.content));
  const facts = new Map<string, ProjectFactDto>();
  const kinds = new Map<string, Kind>();
  const models: DataModelInfo['models'] = [];
  const relations: DataModelInfo['relations'] = [];
  let routeCount = 0;

  function add(
    id: string,
    category: Category,
    label: string,
    detail: string,
    evidence: ProjectEvidenceDto,
  ) {
    const existing = facts.get(id);
    if (existing) {
      const dup = existing.evidence.some(
        (e) => e.path === evidence.path && e.startLine === evidence.startLine,
      );
      if (!dup && existing.evidence.length < MAX_EVIDENCE) existing.evidence.push(evidence);
      return existing;
    }
    const fact: ProjectFactDto = {
      id, category, label, detail: detail.slice(0, 400), status: 'IMPLEMENTED', evidence: [evidence], reason: null,
    };
    facts.set(id, fact);
    return fact;
  }

  const code = sources.filter((s) => JS_EXT.has(s.ext) && !isTestPath(s.path));

  // ---- package.json / python dependency manifests
  for (const src of sources) {
    if (src.base === 'package.json') {
      let pkg: Record<string, unknown>;
      try {
        pkg = JSON.parse(src.content) as Record<string, unknown>;
      } catch {
        continue;
      }
      const deps = {
        ...((pkg.dependencies as object) ?? {}),
        ...((pkg.devDependencies as object) ?? {}),
      } as Record<string, string>;
      for (const name of Object.keys(deps)) {
        const entry = DEPENDENCIES.find(([p]) => (p.endsWith('/') ? name.startsWith(p) : p === name));
        const m = new RegExp('"' + escapeRe(name) + '"\\s*:').exec(src.content);
        if (!entry || !m) continue;
        const [, label, category, kind] = entry;
        const id = category + ':' + slug(label);
        add(id, category, label, `${label} is a declared dependency (${name}).`, src.at(m.index, m[0].length));
        kinds.set(id, kind);
      }
      const scripts = Object.keys((pkg.scripts as object) ?? {});
      const sm = /"scripts"\s*:/.exec(src.content);
      if (scripts.length && sm)
        add('config:npm-scripts', 'config', 'npm scripts', 'Scripts: ' + scripts.slice(0, 15).join(', '), src.at(sm.index, sm[0].length));
    }
    if (src.base === 'requirements.txt' || src.base === 'pyproject.toml') {
      src.lines.forEach((line, i) => {
        if (line.trim().startsWith('#')) return;
        for (const [pkg, label, category, kind] of PYTHON_DEPENDENCIES) {
          if (new RegExp('(^|["\'\\s])' + pkg + '(?=[\\s=<>~!\\[\\]"\',;]|$)', 'i').test(line)) {
            const id = category + ':' + slug(label);
            add(id, category, label, `${label} is a declared Python dependency.`, src.evidence(i + 1));
            kinds.set(id, kind);
          }
        }
      });
    }
  }

  // ---- routes
  const addRoute = (method: string, path: string, ev: ProjectEvidenceDto) => {
    const id = `route:${method} ${path}`;
    if (!facts.has(id) && routeCount >= MAX_ROUTES) return;
    if (!facts.has(id)) routeCount++;
    add(id, 'route', `${method} ${path}`, `HTTP route ${method} ${path} is defined in ${ev.path}.`, ev);
  };
  for (const src of code) {
    for (const m of src.matches(
      /\b(?:app|router|routes|[A-Za-z]*Router|fastify)\.(get|post|put|patch|delete)\s*\(\s*(['"`])([^'"`\n]*)\2/g,
    )) {
      if (/^[/*]/.test(m[3]!)) addRoute(m[1]!.toUpperCase(), m[3]!, src.at(m.index, m[0].length));
    }
    const nextPages = /(?:^|\/)pages\/api\/(.+)\.[jt]sx?$/.exec(src.path);
    if (nextPages) addRoute('ANY', '/api/' + nextPages[1]!.replace(/\/index$/, ''), src.evidence(1));
    const nextApp = /(?:^|\/)app\/(.*)\/?route\.[jt]s$/.exec(src.path);
    if (nextApp)
      for (const m of src.matches(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g))
        addRoute(m[1]!, '/' + nextApp[1]!.replace(/\/$/, ''), src.at(m.index, m[0].length));
  }
  for (const src of sources.filter((s) => s.ext === '.py' && !isTestPath(s.path))) {
    for (const m of src.matches(/@\w+\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g))
      addRoute(m[1]!.toUpperCase(), m[2]!, src.at(m.index, m[0].length));
    for (const m of src.matches(/@\w+\.route\(\s*['"]([^'"]+)['"]/g))
      addRoute('ANY', m[1]!, src.at(m.index, m[0].length));
  }

  // ---- middleware
  let middlewareCount = 0;
  for (const src of code) {
    for (const m of src.matches(/\b(?:app|router|[A-Za-z]*Router)\.use\s*\(([^\n]*)/g)) {
      const args = m[1]!.split(',').map((a) => a.trim());
      const target = /^['"`]/.test(args[0] ?? '') ? args[1] : args[0];
      const name = /^([A-Za-z_$][\w$.]*)/.exec(target ?? '')?.[1];
      if (!name || middlewareCount >= 40) continue;
      if (!facts.has('middleware:' + name)) middlewareCount++;
      add('middleware:' + name, 'middleware', name, `${name} is registered with .use() in ${src.path}.`, src.at(m.index, m[0].length));
    }
  }

  // ---- Mongoose
  for (const src of code) {
    const schemas = new Map<string, { fields: string[]; refs: Array<{ to: string; via: string; line: number }> }>();
    for (const m of src.matches(/(?:const|let|var)\s+(\w+)\s*=\s*new\s+(?:mongoose\.)?Schema\s*\(\s*\{/g)) {
      const open = m.index + m[0].length - 1;
      const close = matchBrace(src.content, open);
      const bodyStartLine = src.lineOf(open);
      const body = src.content.slice(open, close + 1);
      const fields: string[] = [];
      const keyAtLine = new Map<number, string>();
      let depth = 0;
      body.split('\n').forEach((line, i) => {
        if (depth === 1) {
          const key = /^\s*['"]?([A-Za-z_$][\w$]*)['"]?\s*:/.exec(line)?.[1];
          if (key) {
            fields.push(key);
            keyAtLine.set(i, key);
          }
        }
        for (const ch of line) depth += '{[('.includes(ch) ? 1 : '}])'.includes(ch) ? -1 : 0;
      });
      const refs: Array<{ to: string; via: string; line: number }> = [];
      for (const r of body.matchAll(/\bref\s*:\s*['"](\w+)['"]/g)) {
        const rel = body.slice(0, r.index).split('\n').length - 1;
        let via = '';
        for (let i = rel; i >= 0; i--) if (keyAtLine.has(i)) { via = keyAtLine.get(i)!; break; }
        refs.push({ to: r[1]!, via, line: bodyStartLine + rel });
      }
      schemas.set(m[1]!, { fields: fields.slice(0, 40), refs });
    }
    for (const m of src.matches(/\b(?:mongoose\.)?model\s*(?:<[^>]*>)?\(\s*['"](\w+)['"]\s*(?:,\s*(\w+))?/g)) {
      if (!/mongoose/.test(src.content)) continue;
      const name = m[1]!;
      const schema = m[2] ? schemas.get(m[2]) : undefined;
      const id = 'model:mongoose:' + name;
      add(id, 'model', `Mongoose model ${name}`, `Mongoose model "${name}"${schema?.fields.length ? ' with fields: ' + schema.fields.join(', ') : ''}.`, src.at(m.index, m[0].length));
      models.push({ name, fields: schema?.fields ?? [], factId: id });
      for (const ref of schema?.refs ?? []) {
        const rid = `relation:mongoose:${name}->${ref.to}:${ref.via}`;
        add(rid, 'relation', `${name} → ${ref.to}`, `${name}.${ref.via} references ${ref.to} (Mongoose ref).`, src.evidence(ref.line));
        relations.push({ from: name, to: ref.to, via: ref.via, factId: rid });
      }
    }
  }

  // ---- Prisma
  for (const src of sources.filter((s) => s.ext === '.prisma')) {
    const blocks: Array<{ name: string; start: number; end: number }> = [];
    src.lines.forEach((line, i) => {
      const open = /^\s*model\s+(\w+)\s*\{/.exec(line);
      if (open) blocks.push({ name: open[1]!, start: i + 1, end: i + 1 });
      else if (blocks.length && /^\s*\}/.test(line) && blocks[blocks.length - 1]!.end === blocks[blocks.length - 1]!.start)
        blocks[blocks.length - 1]!.end = i + 1;
    });
    const names = new Set(blocks.map((b) => b.name));
    const fieldsOf = (b: { start: number; end: number }) =>
      src.lines.slice(b.start, b.end - 1).flatMap((line, i) => {
        const m = /^\s*(\w+)\s+(\w+)(\[\])?(\?)?(.*)$/.exec(line);
        return m && !line.trim().startsWith('//') && !line.trim().startsWith('@@')
          ? [{ name: m[1]!, type: m[2]!, list: !!m[3], rest: m[5] ?? '', line: b.start + 1 + i }]
          : [];
      });
    const parsed = blocks.map((b) => ({ b, fields: fieldsOf(b) }));
    for (const { b, fields } of parsed) {
      const id = 'model:prisma:' + b.name;
      add(id, 'model', `Prisma model ${b.name}`, `Prisma model "${b.name}" with fields: ${fields.map((f) => f.name).slice(0, 40).join(', ')}.`, src.evidence(b.start, b.end));
      models.push({ name: b.name, fields: fields.map((f) => f.name).slice(0, 40), factId: id });
    }
    for (const { b, fields } of parsed) {
      for (const f of fields) {
        if (!names.has(f.type)) continue;
        const owning = f.rest.includes('@relation');
        const reverseOwns = parsed.some(
          (p) => p.b.name === f.type && p.fields.some((g) => g.type === b.name && g.rest.includes('@relation')),
        );
        if (!owning && reverseOwns) continue;
        const rid = `relation:prisma:${b.name}->${f.type}:${f.name}`;
        add(rid, 'relation', `${b.name} → ${f.type}`, `${b.name}.${f.name} is ${f.list ? 'a list of' : 'a'} ${f.type}${owning ? ' (@relation)' : ' (implicit relation)'}.`, src.evidence(f.line));
        relations.push({ from: b.name, to: f.type, via: f.name, factId: rid });
      }
    }
  }

  // ---- auth
  for (const src of code) {
    const jwt = [...src.matches(/\b(?:jwt|jsonwebtoken)\.(sign|verify)\s*\(/g)];
    for (const m of jwt.slice(0, 3))
      add('auth:jwt-authentication', 'auth', 'JWT authentication', `Tokens are ${m[1] === 'sign' ? 'issued' : 'verified'} with jsonwebtoken.`, src.at(m.index, m[0].length));
    for (const m of src.matches(/\bpassport\.use\s*\(\s*new\s+(\w+)/g))
      add('auth:passport:' + slug(m[1]!), 'auth', `Passport strategy ${m[1]}`, `Passport registers the ${m[1]} strategy.`, src.at(m.index, m[0].length));
    for (const m of [...src.matches(/\bbcrypt(?:js)?\.(hash|compare|hashSync|compareSync)\s*\(/g)].slice(0, 3))
      add('auth:password-hashing-bcrypt', 'auth', 'Password hashing (bcrypt)', 'Passwords are hashed or compared with bcrypt.', src.at(m.index, m[0].length));
    for (const m of [...src.matches(/\b(?:express-session|cookie-session|res\.cookie\s*\(|req\.session\b)/g)].slice(0, 3))
      add('auth:session-cookie', 'auth', 'Cookie / session handling', 'Cookies or server sessions are used.', src.at(m.index, m[0].length));
  }

  // ---- Redis and queues
  const importsRedis = (s: Src) => /from\s+['"](?:redis|ioredis)['"]|require\(\s*['"](?:redis|ioredis)['"]\s*\)/.test(s.content);
  for (const src of code) {
    if (importsRedis(src))
      for (const m of [...src.matches(/\bnew\s+(?:Redis|IORedis)\s*\(|\bcreateClient\s*\(/g)].slice(0, 2))
        add('cache:redis', 'cache', 'Redis', 'A Redis client is created.', src.at(m.index, m[0].length));
    for (const m of [...src.matches(/\.(?:setex|setEx|expire|pexpire)\s*\(|['"]EX['"]|\bEX\s*:/g)].slice(0, 2))
      add('cache:ttl', 'cache', 'Redis key expiry (TTL)', 'Keys are written with an expiry.', src.at(m.index, m[0].length));
    const lib = /from\s+['"]bullmq['"]|require\(\s*['"]bullmq['"]\s*\)/.test(src.content)
      ? 'BullMQ'
      : /from\s+['"]bull['"]|require\(\s*['"]bull['"]\s*\)/.test(src.content)
        ? 'Bull'
        : null;
    if (lib) {
      for (const m of src.matches(/\bnew\s+(Queue|Worker)\s*(?:<[^>]*>)?\(\s*['"]([^'"]+)['"]/g))
        add(`queue:${lib.toLowerCase()}:${slug(m[2]!)}`, 'queue', `${lib} queue "${m[2]}"`, `${lib} ${m[1]!.toLowerCase()} for the "${m[2]}" queue.`, src.at(m.index, m[0].length));
      for (const m of [...src.matches(/\battempts\s*:|\bbackoff\s*:/g)].slice(0, 2))
        add('queue:retries', 'queue', 'Queue retry options', 'Job retry/backoff options are configured.', src.at(m.index, m[0].length));
    }
  }
  for (const src of sources.filter((s) => s.ext === '.py' && !isTestPath(s.path))) {
    for (const m of [...src.matches(/\bCelery\s*\(|@shared_task|@\w+\.task\b/g)].slice(0, 2))
      add('queue:celery', 'queue', 'Celery tasks', 'Celery is used for background tasks.', src.at(m.index, m[0].length));
    for (const m of [...src.matches(/\bredis\.(?:Redis|from_url)\s*\(/g)].slice(0, 2))
      add('cache:redis', 'cache', 'Redis', 'A Redis client is created.', src.at(m.index, m[0].length));
    for (const m of [...src.matches(/\.(?:setex|expire)\s*\(/g)].slice(0, 2))
      add('cache:ttl', 'cache', 'Redis key expiry (TTL)', 'Keys are written with an expiry.', src.at(m.index, m[0].length));
  }

  // ---- Docker, compose
  for (const src of sources) {
    const lower = src.base.toLowerCase();
    if (lower === 'dockerfile') {
      const parts: string[] = [];
      const ev: ProjectEvidenceDto[] = [];
      src.lines.forEach((line, i) => {
        const m = /^\s*(FROM|EXPOSE|CMD|ENTRYPOINT)\s+(.+)$/i.exec(line);
        if (!m) return;
        if (
          /^FROM$/i.test(m[1]!) &&
          /^(?:docker\.io\/library\/)?node(?:[:@\s]|$)/i.test(m[2]!.trim())
        )
          add(
            'stack:node-runtime',
            'stack',
            'Node.js',
            'Node.js is a Docker build stage base image.',
            src.evidence(i + 1),
          );
        parts.push(`${m[1]!.toUpperCase()} ${m[2]!.trim()}`);
        if (ev.length < MAX_EVIDENCE) ev.push(src.evidence(i + 1));
      });
      if (ev.length) {
        const fact = add('docker:dockerfile:' + src.path, 'docker', `Dockerfile (${src.path})`, parts.join('; '), ev[0]!);
        for (const e of ev.slice(1)) if (fact.evidence.length < MAX_EVIDENCE) fact.evidence.push(e);
      }
    }
    if (/^(docker-compose|compose)\.ya?ml$/.test(lower)) {
      const start = src.lines.findIndex((l) => /^services:\s*$/.test(l));
      if (start === -1) continue;
      let indent = -1;
      let current: { name: string; line: number; image?: string; build: boolean } | null = null;
      const flush = (end: number) => {
        if (!current) return;
        const what = current.image ?? (current.build ? 'built from source' : 'service');
        const runs = current.image ? `runs the ${current.image} image` : current.build ? 'is built from the repository' : 'is defined';
        add(`docker:service:${src.path}:${current.name}`, 'docker', `Compose service ${current.name} (${what})`, `Compose service "${current.name}" ${runs}.`, src.evidence(current.line, end));
        current = null;
      };
      let lastBody = start + 1;
      for (let i = start + 1; i < src.lines.length; i++) {
        const line = src.lines[i]!;
        if (!line.trim() || line.trim().startsWith('#')) continue;
        const lead = line.length - line.trimStart().length;
        if (lead === 0) { flush(lastBody); break; }
        if (indent === -1) indent = lead;
        const svc = lead === indent ? /^\s*([\w.-]+):\s*$/.exec(line) : null;
        if (svc) {
          flush(lastBody);
          current = { name: svc[1]!, line: i + 1, build: false };
        } else if (current && lead > indent) {
          const image = /^\s*image:\s*['"]?([^\s'"]+)/.exec(line)?.[1];
          if (image) current.image = image;
          if (/^\s*build:/.test(line)) current.build = true;
        }
        lastBody = i + 1;
      }
      flush(lastBody);
    }
  }

  // ---- CI
  for (const src of sources) {
    if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(src.path)) continue;
    const jobsAt = src.lines.findIndex((l) => /^jobs:\s*$/.test(l));
    const jobs = jobsAt === -1 ? [] : src.lines.slice(jobsAt + 1).flatMap((l) => /^ {2}([\w-]+):\s*$/.exec(l)?.[1] ?? []);
    const steps: string[] = [];
    const stepLines: number[] = [];
    src.lines.forEach((line, i) => {
      const run = /^\s*-?\s*run:\s*(.+)$/.exec(line)?.[1];
      const kind = run && /\b(test|vitest|jest|pytest)\b/.test(run) ? 'test' : run && /\bbuild\b/.test(run) ? 'build' : run && /deploy/.test(run) ? 'deploy' : null;
      if (kind) { steps.push(kind); stepLines.push(i + 1); }
    });
    const name = /^name:\s*(.+)$/m.exec(src.content)?.[1]?.trim() ?? src.base;
    const first = jobsAt === -1 ? 1 : jobsAt + 1;
    const fact = add('ci:' + src.path, 'ci', `GitHub Actions workflow ${name}`, `Jobs: ${jobs.join(', ') || 'none found'}; steps: ${[...new Set(steps)].join(', ') || 'none detected'}.`, src.evidence(first));
    for (const line of stepLines.slice(0, MAX_EVIDENCE - 1)) fact.evidence.push(src.evidence(line));
    if (steps.includes('test')) fact.label += ' (runs tests)';
  }

  // ---- deployment configuration
  const DEPLOY: Record<string, [string, string]> = {
    'vercel.json': ['vercel', 'Vercel'],
    'netlify.toml': ['netlify', 'Netlify'],
    'render.yaml': ['render', 'Render'],
    procfile: ['procfile', 'Procfile (Heroku-style process types)'],
  };
  for (const src of sources) {
    const entry = DEPLOY[src.base.toLowerCase()];
    if (entry) add('deploy:' + entry[0] + ':' + src.path, 'deploy', `${entry[1]} deployment config`, `${src.path} configures deployment for ${entry[1]}.`, src.evidence(1, src.lines.length));
  }

  // ---- configuration names
  const names = new Map<string, ProjectEvidenceDto>();
  for (const src of sources) {
    if (src.base === '.env.example' || src.base === '.env.sample') {
      const listed: string[] = [];
      src.lines.forEach((l, i) => {
        const n = /^([A-Za-z_]\w*)=/.exec(l)?.[1];
        if (n) { listed.push(n); if (!names.has(n)) names.set(n, src.evidence(i + 1)); }
      });
      if (listed.length) add('config:env-example', 'config', 'Environment template', 'Variables: ' + listed.slice(0, 40).join(', '), src.evidence(1, src.lines.length));
    }
  }
  const used = new Map<string, ProjectEvidenceDto>();
  for (const src of [...code, ...sources.filter((s) => s.ext === '.py' && !isTestPath(s.path))]) {
    for (const m of src.matches(/process\.env\.([A-Z][A-Z0-9_]*)|os\.environ\[['"]([A-Z][A-Z0-9_]*)['"]\]|os\.getenv\(\s*['"]([A-Z][A-Z0-9_]*)['"]/g)) {
      const n = m[1] ?? m[2] ?? m[3]!;
      if (!used.has(n)) used.set(n, src.at(m.index, m[0].length));
    }
  }
  if (used.size) {
    const list = [...used.keys()].sort();
    const fact = add('config:env-usage', 'config', 'Environment variables read by code', 'Variables: ' + list.slice(0, 40).join(', '), used.get(list[0]!)!);
    for (const n of list.slice(1, MAX_EVIDENCE)) fact.evidence.push(used.get(n)!);
  }

  // ---- tests
  const testFiles = sources.filter((s) => isTestPath(s.path) && (JS_EXT.has(s.ext) || s.ext === '.py'));
  if (testFiles.length) {
    const fact = add('testing:files', 'testing', `${testFiles.length} test file${testFiles.length === 1 ? '' : 's'}`, 'Test files found: ' + testFiles.slice(0, 5).map((t) => t.path).join(', '), testFiles[0]!.evidence(1));
    for (const t of testFiles.slice(1, MAX_EVIDENCE)) fact.evidence.push(t.evidence(1));
  }

  // ---- derived facts: ASSUMED and SUGGESTED, built only from the facts above
  const has = (prefix: string) => [...facts.keys()].some((id) => id.startsWith(prefix));
  const routeFacts = [...facts.values()].filter((f) => f.category === 'route');
  const suggest = (id: string, category: Category, label: string, detail: string, reason: string) =>
    facts.set(id, { id, category, label, detail, status: 'SUGGESTED', evidence: [], reason });
  if (routeFacts.length && !has('stack:graphql') && !sources.some((s) => /\.(graphql|gql)$/.test(s.path)))
    facts.set('assumed:rest-api', {
      id: 'assumed:rest-api', category: 'route', label: 'REST-style API', detail: 'The HTTP handlers suggest a REST-style API.', status: 'ASSUMED', evidence: [],
      reason: `${routeFacts.length} HTTP route handler(s) were found, but resource conventions were not verified.`,
    });
  const cache = facts.get('cache:redis');
  if (cache && !facts.has('cache:ttl'))
    suggest('suggest:redis-ttl', 'cache', 'Redis key expiry (TTL)', 'Set expiries on cached keys so stale data and memory growth are bounded.', `Redis is used (${cache.evidence[0]!.path}) but no setex/expire/EX usage was found.`);
  if (routeFacts.length && !has('middleware:rate-limiting') && !/rate-?limit/i.test(sources.filter((s) => JS_EXT.has(s.ext)).map((s) => s.content).join('\n')))
    suggest('suggest:rate-limiting', 'middleware', 'Rate limiting', 'Limit requests per client to protect the API from abuse.', `${routeFacts.length} route(s) were found but no rate limiting package or middleware.`);
  if (routeFacts.length && !has('stack:zod-validation') && !has('stack:joi-validation') && !has('stack:express-validator'))
    suggest('suggest:input-validation', 'middleware', 'Request input validation', 'Validate request bodies against a schema (for example zod).', 'Routes were found but no validation library is declared.');
  const queue = [...facts.values()].find((f) => f.category === 'queue' && f.id.startsWith('queue:') && f.id !== 'queue:retries' && f.id !== 'queue:celery');
  if (queue && !facts.has('queue:retries'))
    suggest('suggest:queue-retries', 'queue', 'Queue retries and backoff', 'Configure attempts and exponential backoff for background jobs.', `${queue.label} is used but no attempts/backoff options were found.`);
  if (!testFiles.length && !has('testing:'))
    suggest('suggest:tests', 'testing', 'Automated tests', 'Add unit and API tests for critical paths.', 'No test files or test framework were found.');
  if (!has('ci:'))
    suggest('suggest:ci', 'ci', 'Continuous integration', 'Run lint, tests and build on every push.', 'No GitHub Actions workflow was found.');

  const ordered = [...facts.values()].sort(
    (a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const idsOf = (kind: Kind) => [...kinds].filter(([id, k]) => k === kind && facts.has(id)).map(([id]) => id);
  return { facts: ordered, dataModel: { models, relations }, frameworkIds: idsOf('framework'), dataLibraryIds: idsOf('orm') };
}

function matchBrace(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return i;
  }
  return text.length - 1;
}
