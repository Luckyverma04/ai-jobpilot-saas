import { gzipSync } from 'node:zlib';

export interface TarEntry {
  name: string;
  content?: string | Buffer;
  /** tar typeflag: '0' file (default), '2' symlink, '5' directory, 'L' GNU long name, 'x' pax. */
  type?: string;
  linkname?: string;
}

function header(name: string, size: number, type: string, linkname = ''): Buffer {
  const block = Buffer.alloc(512);
  block.write(name.slice(0, 100), 0, 'utf8');
  block.write('0000644\0', 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(size.toString(8).padStart(11, '0') + '\0', 124);
  block.write('00000000000\0', 136);
  block.write('        ', 148);
  block.write(type, 156);
  block.write(linkname, 157);
  block.write('ustar\0' + '00', 257);
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return block;
}

const padded = (data: Buffer) => Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512)]);

/** Builds an uncompressed tar archive in memory. Names longer than 100 bytes use a GNU long-name entry. */
export function tarOf(entries: TarEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.content ?? '');
    const type = entry.type ?? '0';
    if (Buffer.byteLength(entry.name) > 100) {
      const long = Buffer.from(entry.name + '\0');
      parts.push(header('././@LongLink', long.length, 'L'), padded(long));
    }
    parts.push(header(entry.name, type === '0' ? data.length : 0, type, entry.linkname), type === '0' ? padded(data) : Buffer.alloc(0));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

export const tgz = (entries: TarEntry[]) => gzipSync(tarOf(entries));

/** Files placed under the "<repo>-<sha>/" folder that GitHub archives use. */
export const repoTar = (files: Record<string, string>, top = 'demo-abc123') =>
  tarOf([{ name: top + '/', type: '5' }, ...Object.entries(files).map(([path, content]) => ({ name: `${top}/${path}`, content }))]);

export const expressRepo: Record<string, string> = {
  'package.json': JSON.stringify(
    {
      name: 'shop-api',
      scripts: { start: 'node src/app.js', test: 'jest' },
      dependencies: { express: '^4.19.0', mongoose: '^8.0.0', ioredis: '^5.3.0', bullmq: '^5.0.0', jsonwebtoken: '^9.0.0', bcrypt: '^5.1.0' },
      devDependencies: { jest: '^29.0.0' },
    },
    null,
    2,
  ),
  'src/app.js': `const express = require('express');
const usersRouter = require('./routes/users');
const authMiddleware = require('./middleware/auth');
const app = express();
app.use(express.json());
app.use('/api/users', usersRouter);
app.use(authMiddleware);
app.get('/health', (req, res) => res.json({ ok: true }));
module.exports = app;
`,
  'src/routes/users.js': `const router = require('express').Router();
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const User = require('../models/User');
router.get('/', async (req, res) => res.json(await User.find()));
router.post('/login', async (req, res) => {
  const user = await User.findOne({ email: req.body.email });
  if (!user || !(await bcrypt.compare(req.body.password, user.password))) return res.sendStatus(401);
  res.json({ token: jwt.sign({ sub: user.id }, process.env.JWT_SECRET) });
});
module.exports = router;
`,
  'src/middleware/auth.js': `const jwt = require('jsonwebtoken');
module.exports = (req, res, next) => {
  req.user = jwt.verify(req.headers.authorization, process.env.JWT_SECRET);
  next();
};
`,
  'src/models/User.js': `const mongoose = require('mongoose');
const { Schema } = mongoose;
const userSchema = new Schema({
  name: String,
  email: { type: String, unique: true },
  password: String,
});
module.exports = mongoose.model('User', userSchema);
`,
  'src/models/Post.js': `const mongoose = require('mongoose');
const { Schema } = mongoose;
const postSchema = new Schema({
  title: String,
  author: { type: Schema.Types.ObjectId, ref: 'User' },
});
module.exports = mongoose.model('Post', postSchema);
`,
  'src/cache.js': `const Redis = require('ioredis');
const redis = new Redis(process.env.REDIS_URL);
module.exports = { get: (key) => redis.get(key), set: (key, value) => redis.set(key, value) };
`,
  'src/queues/email.js': `const { Queue, Worker } = require('bullmq');
const connection = { url: process.env.REDIS_URL };
const emailQueue = new Queue('email', { connection });
new Worker('email', async (job) => job.data, { connection });
module.exports = emailQueue;
`,
  Dockerfile: `FROM node:20-alpine
WORKDIR /app
COPY . .
EXPOSE 3000
CMD ["node", "src/app.js"]
`,
  'docker-compose.yml': `services:
  api:
    build: .
    ports:
      - "3000:3000"
  redis:
    image: redis:7
  mongo:
    image: mongo:7
`,
  '.github/workflows/ci.yml': `name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npm ci
      - run: npm test
`,
  '.env.example': 'PORT=\nREDIS_URL=\nJWT_SECRET=\nMONGO_URL=\n',
  'tests/users.test.js': `const app = require('../src/app');\ntest('health', () => expect(app).toBeDefined());\n`,
};

export const nextRepo: Record<string, string> = {
  'package.json': JSON.stringify(
    {
      name: 'blog',
      scripts: { dev: 'next dev', test: 'vitest' },
      dependencies: { next: '14.0.0', react: '18.0.0', '@prisma/client': '5.0.0', zod: '3.0.0' },
      devDependencies: { prisma: '5.0.0', vitest: '1.0.0' },
    },
    null,
    2,
  ),
  'prisma/schema.prisma': `generator client {
  provider = "prisma-client-js"
}

model User {
  id    String @id
  email String @unique
  posts Post[]
}

model Post {
  id       String    @id
  title    String
  authorId String
  author   User      @relation(fields: [authorId], references: [id])
  comments Comment[]
}

model Comment {
  id     String @id
  body   String
  postId String
  post   Post   @relation(fields: [postId], references: [id])
}
`,
  'app/api/posts/route.ts': `export async function GET() {
  return Response.json([]);
}
export async function POST(req: Request) {
  return Response.json(await req.json());
}
`,
  'pages/api/health.ts': `export default function handler(req, res) {\n  res.json({ ok: true });\n}\n`,
  'vercel.json': '{\n  "framework": "nextjs"\n}\n',
  'src/lib.test.ts': `import { it, expect } from 'vitest';\nit('works', () => expect(1).toBe(1));\n`,
};
