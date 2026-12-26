/**
 * Generates the Prisma client after `npm install`. An install without the Prisma CLI (production
 * dependencies only) is skipped with a message; a generation that fails fails the install.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(resolve(root, 'backend/package.json'));

let manifest;
try {
  manifest = require.resolve('prisma/package.json');
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('Prisma CLI is not installed; skipping client generation.');
  process.exit(0);
}

// Run the CLI's own script with this Node, so no shell or .cmd shim is involved on Windows.
const { bin } = JSON.parse(readFileSync(manifest, 'utf8'));
const { status, error } = spawnSync(
  process.execPath,
  [resolve(dirname(manifest), bin.prisma), 'generate', '--schema=backend/prisma/schema.prisma'],
  { cwd: root, stdio: 'inherit' },
);
if (error) console.error(error.message);
if (status !== 0) console.error('Prisma client generation failed.');
process.exit(status ?? 1);
