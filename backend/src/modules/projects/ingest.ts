import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { downloadArchive } from './github.js';
import { envNamesOnly, redactSecrets } from './redact.js';
import { readTar, TarError } from './tar.js';

export const MAX_FILES = 1500;
export const MAX_TOTAL_BYTES = 3 * 1024 * 1024;
export const MAX_FILE_BYTES = 200 * 1024;

const EXTENSIONS = new Set(
  (
    '.js .jsx .ts .tsx .mjs .cjs .py .java .go .rb .php .cs .kt .rs .vue .svelte .json .yml .yaml ' +
    '.toml .md .prisma .sql .graphql .gql .sh .html .css .scss'
  ).split(' '),
);
const EXACT_NAMES = new Set(
  (
    'dockerfile docker-compose.yml docker-compose.yaml compose.yml procfile makefile .env.example ' +
    '.env.sample requirements.txt pyproject.toml package.json vercel.json netlify.toml render.yaml'
  ).split(' '),
);
const SKIPPED_DIRS = new Set(
  'node_modules dist build .next out coverage vendor .git __pycache__ venv .venv target bin obj'.split(' '),
);
const LOCKFILES = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'poetry.lock', 'cargo.lock']);
const ENV_EXAMPLES = new Set(['.env.example', '.env.sample']);

/** Files that may hold credentials: never decoded, never stored. */
export function isSensitiveName(base: string): boolean {
  return (
    (/^\.env(\..+)?$/.test(base) && !ENV_EXAMPLES.has(base)) ||
    /\.(pem|key|p12)$/.test(base) ||
    base.startsWith('id_rsa') ||
    /^credentials.*\.json$/.test(base)
  );
}

export type SkipReason =
  | 'sensitive'
  | 'excluded-dir'
  | 'lockfile'
  | 'generated'
  | 'unsupported'
  | 'too-large'
  | 'binary'
  | 'cap';

/** Decides from the path alone whether a file may be read. */
export function classifyPath(path: string): SkipReason | null {
  const parts = path.split('/');
  const base = parts[parts.length - 1]!.toLowerCase();
  if (isSensitiveName(base)) return 'sensitive';
  if (parts.slice(0, -1).some((dir) => SKIPPED_DIRS.has(dir))) return 'excluded-dir';
  if (LOCKFILES.has(base)) return 'lockfile';
  if (/\.min\.[a-z0-9]+$/.test(base) || base.endsWith('.map')) return 'generated';
  const dot = base.lastIndexOf('.');
  if (EXACT_NAMES.has(base) || (dot > 0 && EXTENSIONS.has(base.slice(dot)))) return null;
  return 'unsupported';
}

export interface SourceFile {
  path: string;
  content: string;
}
export interface IngestResult {
  files: SourceFile[];
  skipped: Record<string, number>;
  skippedCount: number;
  bytesStored: number;
}

/** Selects, decodes and redacts text sources from an uncompressed tar. */
export function selectSourceFiles(tar: Buffer): IngestResult {
  const files: SourceFile[] = [];
  const skipped: Record<string, number> = {};
  let bytesStored = 0;
  let skippedCount = 0;
  const skip = (reason: SkipReason) => {
    skipped[reason] = (skipped[reason] ?? 0) + 1;
    skippedCount++;
  };
  const decoder = new TextDecoder('utf-8');
  try {
    for (const entry of readTar(tar)) {
      const reason = classifyPath(entry.path);
      if (reason) skip(reason);
      else if (entry.path.length > 200) skip('unsupported');
      else if (entry.size > MAX_FILE_BYTES) skip('too-large');
      else if (entry.data.subarray(0, 8192).includes(0)) skip('binary');
      else if (files.length >= MAX_FILES || bytesStored + entry.size > MAX_TOTAL_BYTES) skip('cap');
      else {
        let content = decoder.decode(entry.data).replace(/\r\n/g, '\n');
        const base = entry.path.slice(entry.path.lastIndexOf('/') + 1).toLowerCase();
        content = ENV_EXAMPLES.has(base) ? envNamesOnly(content) : redactSecrets(content);
        files.push({ path: entry.path, content });
        bytesStored += entry.size;
      }
    }
  } catch (error) {
    if (error instanceof TarError)
      throw new AppError(422, 'ARCHIVE_INVALID', 'The repository archive could not be read.');
    throw error;
  }
  return { files, skipped, skippedCount, bytesStored };
}

export async function unpack(archive: Buffer): Promise<Buffer> {
  try {
    return await promisify(gunzip)(archive, { maxOutputLength: env.GITHUB_MAX_UNPACKED_MB * 1024 * 1024 });
  } catch (error) {
    if ((error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE')
      throw new AppError(413, 'REPOSITORY_TOO_LARGE', 'Repository is too large to analyse.');
    throw new AppError(422, 'ARCHIVE_INVALID', 'The repository archive could not be read.');
  }
}

export async function fetchSourceFiles(
  owner: string,
  name: string,
  sha: string,
  signal: AbortSignal,
  token?: string,
): Promise<IngestResult> {
  const tar = await unpack(await downloadArchive(owner, name, sha, signal, token));
  signal.throwIfAborted();
  return selectSourceFiles(tar);
}
