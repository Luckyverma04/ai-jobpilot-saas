import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  sign,
  timingSafeEqual,
} from 'node:crypto';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { db, lock } from '../auth/session.js';
import { decryptSecret, encryptSecret, isEncryptionConfigured } from '../ai/crypto.js';
import type { Prisma } from '@prisma/client';

const unavailable = () => new AppError(502, 'GITHUB_UNAVAILABLE', 'GitHub unavailable. Try again.');
const invalid = () =>
  new AppError(400, 'INVALID_GITHUB_STATE', 'Authorization expired or invalid. Start again.');
const reauth = () => new AppError(409, 'GITHUB_REAUTHORIZE', 'Reconnect GitHub to continue.');
export function configured() {
  return !!(
    env.GITHUB_APP_ID &&
    env.GITHUB_APP_CLIENT_ID &&
    env.GITHUB_APP_CLIENT_SECRET &&
    env.GITHUB_APP_PRIVATE_KEY &&
    env.GITHUB_APP_SLUG &&
    isEncryptionConfigured()
  );
}
export async function githubStatus(userId: string) {
  if (!configured()) return undefined;
  const row = await db().gitHubConnection.findUnique({
    where: { userId },
    select: { needsReauth: true },
  });
  return {
    connected: !!row,
    needsReauth: !!row?.needsReauth,
    installUrl:
      'https://github.com/apps/' + encodeURIComponent(env.GITHUB_APP_SLUG!) + '/installations/new',
  };
}
const callback = () => new URL('/interview/projects', env.APP_BASE_URL).href;
const mac = (s: string) =>
  createHmac('sha256', env.GITHUB_APP_CLIENT_SECRET!).update(s).digest('base64url');
const digest = (s: string) => createHash('sha256').update(s).digest('base64url');
function appJwt() {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const data =
    encode({ alg: 'RS256', typ: 'JWT' }) +
    '.' +
    encode({ iat: now - 60, exp: now + 480, iss: env.GITHUB_APP_CLIENT_ID });
  try {
    return (
      data +
      '.' +
      sign(
        'RSA-SHA256',
        Buffer.from(data),
        env.GITHUB_APP_PRIVATE_KEY!.replace(/\\n/g, '\n'),
      ).toString('base64url')
    );
  } catch {
    throw unavailable();
  }
}
async function request(path: string, token?: string, form?: Record<string, string>) {
  try {
    const response = await fetch(
      form ? 'https://github.com/login/oauth/access_token' : 'https://api.github.com' + path,
      {
        method: form ? 'POST' : 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
        headers: {
          Accept: 'application/json',
          'User-Agent': 'ai-jobpilot',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: form
          ? new URLSearchParams({
              ...form,
              client_id: env.GITHUB_APP_CLIENT_ID!,
              client_secret: env.GITHUB_APP_CLIENT_SECRET!,
            })
          : undefined,
      },
    );
    if (!response.ok) throw unavailable();
    return (await response.json()) as unknown;
  } catch {
    throw unavailable();
  }
}
export async function start(userId: string) {
  const app = z
    .object({ id: z.number(), slug: z.string() })
    .safeParse(await request('/app', appJwt()));
  if (
    !app.success ||
    String(app.data.id) !== env.GITHUB_APP_ID ||
    app.data.slug !== env.GITHUB_APP_SLUG
  )
    throw unavailable();
  const nonce = randomBytes(32).toString('base64url');
  const state = nonce + '.' + mac(userId + ':' + nonce);
  const data = { digest: digest(state), expiresAt: new Date(Date.now() + 600000) };
  await db().$transaction(async (tx) => {
    await lock(tx, userId);
    await tx.gitHubAuthState.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
  });
  const params = new URLSearchParams({
    client_id: env.GITHUB_APP_CLIENT_ID!,
    redirect_uri: callback(),
    state,
    code_challenge_method: 'S256',
    code_challenge: digest(mac('pkce:' + state)),
  });
  return { url: 'https://github.com/login/oauth/authorize?' + params };
}
const seconds = z.number().int().positive().max(315360000).optional();
async function exchange(form: Record<string, string>) {
  const parsed = z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      expires_in: seconds,
      refresh_token_expires_in: seconds,
    })
    .safeParse(await request('', undefined, form));
  if (!parsed.success) throw unavailable();
  const t = parsed.data;
  return {
    access: encryptSecret(t.access_token),
    refresh: t.refresh_token ? encryptSecret(t.refresh_token) : null,
    expiresAt: t.expires_in ? new Date(Date.now() + 1000 * t.expires_in) : null,
    refreshUntil: t.refresh_token_expires_in
      ? new Date(Date.now() + 1000 * t.refresh_token_expires_in)
      : null,
    needsReauth: false,
    refreshingUntil: null,
  };
}
export async function finish(userId: string, state: string, code: string) {
  const [nonce, sig] = state.split('.');
  if (
    !nonce ||
    !sig ||
    !/^[-_a-zA-Z0-9]{43}\.([-_a-zA-Z0-9]{43})$/.test(state) ||
    !timingSafeEqual(Buffer.from(sig), Buffer.from(mac(userId + ':' + nonce)))
  )
    throw invalid();
  // Claim before contacting GitHub. Disconnect or a newer start invalidates the claim.
  const claim = randomUUID();
  const won = await db().gitHubAuthState.updateMany({
    where: { userId, digest: digest(state), expiresAt: { gt: new Date() } },
    data: { digest: claim },
  });
  if (!won.count) throw invalid();
  const data = {
    ...(await exchange({ code, redirect_uri: callback(), code_verifier: mac('pkce:' + state) })),
    generation: randomUUID(),
  };
  await db().$transaction(async (tx) => {
    await lock(tx, userId);
    if (
      !(
        await tx.gitHubAuthState.deleteMany({
          where: { userId, digest: claim, expiresAt: { gt: new Date() } },
        })
      ).count
    )
      throw invalid();
    await tx.gitHubConnection.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
  });
  return { connected: true };
}
export async function credential(userId: string) {
  if (!configured()) throw new AppError(404, 'NOT_FOUND', 'Not found');
  const row = await db().gitHubConnection.findUnique({ where: { userId } });
  if (!row || row.needsReauth) throw reauth();
  const { generation } = row;
  const now = new Date();
  if (!row.expiresAt || +row.expiresAt > Date.now() + 60000)
    return { generation, token: decryptSecret(row.access) };
  const where = { userId, generation, access: row.access };
  const refreshingUntil = new Date(+now + 20000);
  if (
    !(
      await db().gitHubConnection.updateMany({
        where: {
          ...where,
          needsReauth: false,
          OR: [{ refreshingUntil: null }, { refreshingUntil: { lt: now } }],
        },
        data: { refreshingUntil },
      })
    ).count
  )
    throw new AppError(
      409,
      'GITHUB_REFRESHING',
      'GitHub authorization is updating. Retry shortly.',
    );
  try {
    if (!row.refresh || (row.refreshUntil && row.refreshUntil <= now)) throw reauth();
    const data = await exchange({
      grant_type: 'refresh_token',
      refresh_token: decryptSecret(row.refresh),
    });
    if (
      !(await db().gitHubConnection.updateMany({ where: { ...where, refreshingUntil }, data }))
        .count
    )
      throw reauth();
    return { generation, token: decryptSecret(data.access) };
  } catch {
    await db().gitHubConnection.updateMany({
      where: { ...where, refreshingUntil },
      data: { needsReauth: true, refreshingUntil: null },
    });
    throw reauth();
  }
}
export async function checkConnection(
  tx: Prisma.TransactionClient,
  userId: string,
  generation: string,
) {
  if (!(await tx.gitHubConnection.count({ where: { userId, generation, needsReauth: false } })))
    throw reauth();
}
export async function choices(userId: string, installationPage: number, repoPage: number) {
  const { token } = await credential(userId);
  const result = z
    .object({
      total_count: z.number(),
      installations: z.array(z.object({ id: z.number(), app_id: z.number() })),
    })
    .safeParse(await request('/user/installations?per_page=1&page=' + installationPage, token));
  if (!result.success) throw unavailable();
  const installation = result.data.installations[0];
  const nextInstallation = installationPage < result.data.total_count;
  if (!installation || String(installation.app_id) !== env.GITHUB_APP_ID)
    return { repositories: [], more: nextInstallation, nextInstallation: true };
  const list = z
    .object({
      total_count: z.number(),
      repositories: z.array(z.object({ full_name: z.string(), private: z.boolean() })),
    })
    .safeParse(
      await request(
        '/user/installations/' + installation.id + '/repositories?per_page=100&page=' + repoPage,
        token,
      ),
    );
  if (!list.success) throw unavailable();
  const moreRepos = repoPage * 100 < list.data.total_count;
  return {
    repositories: list.data.repositories.filter((r) => r.private).map((r) => r.full_name),
    more: moreRepos || nextInstallation,
    nextInstallation: !moreRepos,
  };
}
export async function disconnect(userId: string) {
  await db().$transaction(async (tx) => {
    await lock(tx, userId);
    await tx.gitHubAuthState.deleteMany({ where: { userId } });
    await tx.gitHubConnection.deleteMany({ where: { userId } });
    const where = { userId, provider: 'GITHUB_APP' };
    const rows = await tx.projectRepository.findMany({
      where,
      select: { knowledgeDocumentId: true },
    });
    await tx.projectRepository.deleteMany({ where });
    await tx.knowledgeDocument.deleteMany({
      where: {
        userId,
        sourceType: 'CODE',
        id: { in: rows.flatMap((r) => (r.knowledgeDocumentId ? [r.knowledgeDocumentId] : [])) },
      },
    });
  });
  return { disconnected: true };
}
