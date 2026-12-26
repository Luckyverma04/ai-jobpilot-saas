/** The root postinstall step: skips only without the Prisma CLI, and never hides a failure. */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A copy of the step in an empty project, optionally with a stand-in Prisma CLI. */
function run(cli?: string) {
  const root = mkdtempSync(join(tmpdir(), 'postinstall-'));
  made.push(root);
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'backend'));
  writeFileSync(join(root, 'backend/package.json'), '{}');
  cpSync('../scripts/prisma-postinstall.mjs', join(root, 'scripts/prisma-postinstall.mjs'));
  if (cli !== undefined) {
    const prisma = join(root, 'node_modules/prisma');
    mkdirSync(prisma, { recursive: true });
    writeFileSync(join(prisma, 'package.json'), '{"name":"prisma","bin":{"prisma":"cli.js"}}');
    writeFileSync(join(prisma, 'cli.js'), cli);
  }
  return spawnSync(process.execPath, [join(root, 'scripts/prisma-postinstall.mjs')], {
    encoding: 'utf8',
  });
}

it('is what npm runs after an install', () => {
  const { scripts } = JSON.parse(readFileSync('../package.json', 'utf8'));
  expect(scripts.postinstall).toBe('node scripts/prisma-postinstall.mjs');
});

it('skips with a message when the Prisma CLI is not installed', () => {
  const result = run();
  expect(result.status).toBe(0);
  expect(result.stdout).toContain('Prisma CLI is not installed');
});

it('generates from the backend schema', () => {
  const result = run('console.log(process.argv.slice(2).join(" "))');
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe('generate --schema=backend/prisma/schema.prisma');
});

it('fails the install when generation fails', () => {
  const result = run('process.exit(3)');
  expect(result.status).toBe(3);
  expect(result.stderr).toContain('Prisma client generation failed');
});
