import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { randomInt } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const db = await PGlite.create({ extensions: { pg_trgm } });
const port = randomInt(30000, 49000);
const server = new PGLiteSocketServer({ db, host: '127.0.0.1', port });
try {
  for (const name of readdirSync('prisma/migrations')
    .filter((n) => /^\d/.test(n))
    .sort()) {
    await db.exec(readFileSync('prisma/migrations/' + name + '/migration.sql', 'utf8'));
  }
  await server.start();
  const url = 'postgresql://postgres@127.0.0.1:' + port + '/postgres?sslmode=disable';
  const child = spawn(
    process.execPath,
    [
      createRequire(import.meta.url)
        .resolve('prisma/package.json')
        .replace(/package\.json$/, 'build/index.js'),
      'migrate',
      'diff',
      '--from-url',
      url,
      '--to-schema-datamodel',
      'prisma/schema.prisma',
      '--exit-code',
    ],
    { stdio: 'inherit', env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url } },
  );
  process.exitCode = await new Promise((resolve, reject) =>
    child.once('error', reject).once('exit', (code) => resolve(code ?? 1)),
  );
} finally {
  await server.stop();
  await db.close();
}
