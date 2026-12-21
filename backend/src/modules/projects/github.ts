import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';

const URL_PATTERN =
  /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})(?:\.git)?\/?$/;

export interface RepoRef {
  owner: string;
  name: string;
  /** Lowercase pair used for uniqueness. */
  ownerKey: string;
  nameKey: string;
}

export function parseRepositoryUrl(raw: string): RepoRef {
  const match = URL_PATTERN.exec(raw.trim());
  // The greedy name group swallows a ".git" suffix, so it is removed here.
  const owner = match?.[1];
  const name = match?.[2]?.replace(/\.git$/i, '');
  if (!owner || !name || /^\.+$/.test(name)) {
    throw new AppError(
      400,
      'INVALID_REPOSITORY_URL',
      'Enter a public repository URL like https://github.com/owner/name.',
    );
  }
  return { owner, name, ownerKey: owner.toLowerCase(), nameKey: name.toLowerCase() };
}

export interface ResolvedRepo {
  owner: string;
  name: string;
  defaultBranch: string;
  sha: string;
  sizeKb: number;
}

const repoResponse = z.object({
  full_name: z.string().regex(/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/),
  default_branch: z.string().min(1).max(255),
  size: z.number().int().min(0),
  private: z.boolean().optional(),
});
const commitResponse = z.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) });

const notFound = () =>
  new AppError(404, 'REPOSITORY_NOT_FOUND', 'Repository not found or not public');

/** Maps transport failures and deadline aborts to stable API errors. */
export function mapFetchError(error: unknown): never {
  if (error instanceof AppError) throw error;
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    throw new AppError(
      504,
      'ANALYSIS_TIMEOUT',
      'Analysis took too long. Try a smaller repository.',
    );
  throw new AppError(502, 'GITHUB_UNAVAILABLE', 'GitHub could not be reached. Try again shortly.');
}

async function getJson(url: string, signal: AbortSignal, token?: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      signal,
      redirect: 'error',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'ai-jobpilot',
        ...(token || env.GITHUB_TOKEN
          ? { Authorization: 'Bearer ' + (token ?? env.GITHUB_TOKEN) }
          : {}),
      },
    });
  } catch (error) {
    return mapFetchError(error);
  }
  if (res.status === 404 || res.status === 409 || res.status === 451) throw notFound();
  if (res.status === 403 || res.status === 429)
    throw new AppError(
      503,
      'GITHUB_RATE_LIMITED',
      'GitHub is rate limiting requests. Try again later.',
    );
  if (!res.ok)
    throw new AppError(
      502,
      'GITHUB_UNAVAILABLE',
      'GitHub could not be reached. Try again shortly.',
    );
  try {
    return await res.json();
  } catch (error) {
    return mapFetchError(error);
  }
}

export async function resolveRepository(
  ref: RepoRef,
  signal: AbortSignal,
  token?: string,
): Promise<ResolvedRepo> {
  const base = `https://api.github.com/repos/${ref.owner}/${ref.name}`;
  const repo = repoResponse.safeParse(await getJson(base, signal, token));
  if (!repo.success)
    throw new AppError(502, 'GITHUB_UNAVAILABLE', 'Unexpected response from GitHub.');
  // The public server credential must never authorize a private snapshot.
  if (
    (token && repo.data.private !== true) ||
    (!token && repo.data.private === true) ||
    (token && repo.data.full_name.toLowerCase() !== ref.ownerKey + '/' + ref.nameKey)
  )
    throw notFound();
  if (repo.data.size > env.GITHUB_MAX_REPO_KB)
    throw new AppError(413, 'REPOSITORY_TOO_LARGE', 'Repository is too large to analyse.');
  const commit = commitResponse.safeParse(
    await getJson(`${base}/commits/${encodeURIComponent(repo.data.default_branch)}`, signal, token),
  );
  if (!commit.success)
    throw new AppError(502, 'GITHUB_UNAVAILABLE', 'Unexpected response from GitHub.');
  const [owner, name] = repo.data.full_name.split('/') as [string, string];
  return {
    owner,
    name,
    defaultBranch: repo.data.default_branch,
    sha: commit.data.sha,
    sizeKb: repo.data.size,
  };
}

const tooLarge = () =>
  new AppError(413, 'REPOSITORY_TOO_LARGE', 'Repository archive is too large to analyse.');

/** Downloads the archive with a hard byte cap. No credentials are sent to codeload. */
export async function downloadArchive(
  owner: string,
  name: string,
  sha: string,
  signal: AbortSignal,
  token?: string,
): Promise<Buffer> {
  const cap = env.GITHUB_MAX_ARCHIVE_MB * 1024 * 1024;
  try {
    let url = new URL(`https://codeload.github.com/${owner}/${name}/tar.gz/${sha}`);
    if (token) {
      const redirect = await fetch(`https://api.github.com/repos/${owner}/${name}/tarball/${sha}`, {
        signal,
        redirect: 'manual',
        headers: { Authorization: 'Bearer ' + token, 'User-Agent': 'ai-jobpilot' },
      });
      if (redirect.status !== 302) throw notFound();
      url = new URL(redirect.headers.get('location') ?? '');
      if (
        url.origin !== 'https://codeload.github.com' ||
        url.username ||
        url.password ||
        !url.pathname
          .toLowerCase()
          .startsWith('/' + owner.toLowerCase() + '/' + name.toLowerCase() + '/')
      )
        throw notFound();
    }
    const res = await fetch(url.href, {
      redirect: 'error',
      signal,
      headers: { 'User-Agent': 'ai-jobpilot' },
    });
    if (res.status === 404) throw notFound();
    if (res.status === 403 || res.status === 429)
      throw new AppError(
        503,
        'GITHUB_RATE_LIMITED',
        'GitHub is rate limiting requests. Try again later.',
      );
    if (!res.ok || !res.body)
      throw new AppError(
        502,
        'GITHUB_UNAVAILABLE',
        'GitHub could not be reached. Try again shortly.',
      );
    if (Number(res.headers.get('content-length') ?? 0) > cap) {
      await res.body.cancel();
      throw tooLarge();
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } catch (error) {
    return mapFetchError(error);
  }
}
