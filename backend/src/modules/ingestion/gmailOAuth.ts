import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { decryptSecret, encryptSecret, isEncryptionConfigured } from '../ai/crypto.js';
import { db, lock } from '../auth/session.js';
import { notify } from '../notifications/notifications.service.js';

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const REFRESH_LEASE_MS = 20000;

const unavailable = () =>
  new AppError(502, 'GMAIL_UNAVAILABLE', 'Google is unavailable. Try again.');
const invalid = () =>
  new AppError(400, 'INVALID_GMAIL_STATE', 'Authorization expired or invalid. Connect again.');
export const reauth = () =>
  new AppError(409, 'GMAIL_REAUTHORIZE', 'Reconnect Gmail to continue synchronizing.');

export const oauthConfigured = () =>
  !!(env.GMAIL_OAUTH_CLIENT_ID && env.GMAIL_OAUTH_CLIENT_SECRET && isEncryptionConfigured());
function requireConfigured() {
  if (!oauthConfigured())
    throw new AppError(
      503,
      'GMAIL_NOT_CONFIGURED',
      'Google sign-in is not configured on the server.',
    );
}
const callback = () => new URL('/admin/ingestion', env.APP_BASE_URL).href;
const mac = (value: string) =>
  createHmac('sha256', env.GMAIL_OAUTH_CLIENT_SECRET!)
    .update('gmail:' + value)
    .digest('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');

const TokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z
    .number()
    .int()
    .positive()
    .max(86400 * 7),
  scope: z.string().optional(),
});
/** Returns null only when Google says the grant itself is no longer valid. */
async function token(form: Record<string, string>) {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json' },
      body: new URLSearchParams({
        ...form,
        client_id: env.GMAIL_OAUTH_CLIENT_ID!,
        client_secret: env.GMAIL_OAUTH_CLIENT_SECRET!,
      }),
    });
    body = await response.json();
  } catch {
    throw unavailable();
  }
  if (response.status === 400 && (body as { error?: unknown } | null)?.error === 'invalid_grant')
    return null;
  const parsed = TokenSchema.safeParse(body);
  if (!response.ok || !parsed.success) throw unavailable();
  return parsed.data;
}
const expiry = (seconds: number) => new Date(Date.now() + seconds * 1000);

/** Best effort: the local copy is deleted whether or not Google answers. */
async function revoke(value: string) {
  try {
    await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      body: new URLSearchParams({ token: value }),
    });
  } catch {
    logger.warn('Google token revocation failed');
  }
}

export async function startConnection(userId: string) {
  requireConfigured();
  const nonce = randomBytes(32).toString('base64url');
  const state = nonce + '.' + mac(userId + ':' + nonce);
  const data = {
    digest: digest(state),
    expiresAt: new Date(Date.now() + 600000),
  };
  await db().$transaction(async (tx) => {
    await lock(tx, userId);
    await tx.gmailAuthState.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
  });
  return {
    url:
      'https://accounts.google.com/o/oauth2/v2/auth?' +
      new URLSearchParams({
        client_id: env.GMAIL_OAUTH_CLIENT_ID!,
        redirect_uri: callback(),
        response_type: 'code',
        scope: GMAIL_SCOPE,
        // Both are needed for Google to return a refresh token on every connection.
        access_type: 'offline',
        prompt: 'consent',
        state,
        code_challenge_method: 'S256',
        code_challenge: digest(mac('pkce:' + state)),
      }),
  };
}

export async function finishConnection(userId: string, state: string, code: string) {
  requireConfigured();
  const [nonce, signature] = state.split('.');
  if (
    !/^[-_a-zA-Z0-9]{43}\.[-_a-zA-Z0-9]{43}$/.test(state) ||
    !timingSafeEqual(Buffer.from(signature!), Buffer.from(mac(userId + ':' + nonce)))
  )
    throw invalid();
  // Claim before contacting Google. Disconnecting or starting again invalidates the claim.
  const claim = randomUUID();
  const won = await db().gmailAuthState.updateMany({
    where: { userId, digest: digest(state), expiresAt: { gt: new Date() } },
    data: { digest: claim },
  });
  if (!won.count) throw invalid();
  const grant = await token({
    grant_type: 'authorization_code',
    code,
    redirect_uri: callback(),
    code_verifier: mac('pkce:' + state),
  });
  if (!grant) throw invalid();
  // Google lets people untick a permission on the consent screen.
  if (!grant.scope?.split(' ').includes(GMAIL_SCOPE) || !grant.refresh_token) {
    await revoke(grant.access_token);
    throw new AppError(
      400,
      'GMAIL_PERMISSION_MISSING',
      'Google did not grant read-only Gmail access. Connect again and allow it.',
    );
  }
  const emailAddress = await mailbox(grant.access_token);
  const data = {
    emailAddress,
    access: encryptSecret(grant.access_token),
    refresh: encryptSecret(grant.refresh_token),
    expiresAt: expiry(grant.expires_in),
    needsReauth: false,
    refreshingUntil: null,
    generation: randomUUID(),
    connectedAt: new Date(),
  };
  await db().$transaction(async (tx) => {
    await lock(tx, userId);
    const claimed = await tx.gmailAuthState.deleteMany({
      where: { userId, digest: claim, expiresAt: { gt: new Date() } },
    });
    if (!claimed.count) throw invalid();
    const previous = await tx.gmailConnection.findUnique({
      where: { userId },
      select: { emailAddress: true },
    });
    await tx.gmailConnection.upsert({
      where: { userId },
      create: { userId, ...data },
      // A different mailbox has to be scanned from the start.
      update: {
        ...data,
        ...(previous?.emailAddress === emailAddress ? {} : { syncedThrough: null }),
      },
    });
  });
  return { connected: true };
}

async function mailbox(accessToken: string) {
  let response: Response;
  try {
    response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + accessToken },
    });
  } catch {
    throw unavailable();
  }
  if (response.status === 403)
    throw new AppError(
      409,
      'GMAIL_API_DISABLED',
      'Google refused access to Gmail. Enable the Gmail API in your Google Cloud project, then connect again.',
    );
  const profile = z
    .object({ emailAddress: z.email().max(320) })
    .safeParse(await response.json().catch(() => null));
  if (!response.ok || !profile.success) throw unavailable();
  return profile.data.emailAddress.toLowerCase();
}

export async function markReauth(userId: string, generation: string) {
  const changed = await db().gmailConnection.updateMany({
    where: { userId, generation, needsReauth: false },
    data: { needsReauth: true, refreshingUntil: null },
  });
  if (changed.count)
    notify(
      userId,
      'Reconnect Gmail',
      'Google no longer accepts the Gmail connection, so job alerts are not being checked. Reconnect it under Admin, Job Ingestion.',
    );
}

/** A usable access token, refreshed when it is about to expire. */
export async function credential(userId: string, force = false) {
  requireConfigured();
  const row = await db().gmailConnection.findUnique({ where: { userId } });
  if (!row || row.needsReauth) throw reauth();
  const { generation } = row;
  if (!force && +row.expiresAt > Date.now() + 120000)
    return { generation, token: decryptSecret(row.access) };
  const now = new Date();
  const where = { userId, generation, access: row.access };
  const refreshingUntil = new Date(+now + REFRESH_LEASE_MS);
  const claimed = await db().gmailConnection.updateMany({
    where: {
      ...where,
      needsReauth: false,
      OR: [{ refreshingUntil: null }, { refreshingUntil: { lt: now } }],
    },
    data: { refreshingUntil },
  });
  if (!claimed.count)
    throw new AppError(409, 'GMAIL_REFRESHING', 'Gmail access is being renewed. Retry shortly.');
  let grant: Awaited<ReturnType<typeof token>>;
  try {
    grant = await token({
      grant_type: 'refresh_token',
      refresh_token: decryptSecret(row.refresh),
    });
  } catch (error) {
    // A network problem must not force the administrator to reconnect.
    await db().gmailConnection.updateMany({
      where: { ...where, refreshingUntil },
      data: { refreshingUntil: null },
    });
    throw error;
  }
  if (!grant) {
    await markReauth(userId, generation);
    throw reauth();
  }
  const saved = await db().gmailConnection.updateMany({
    where: { ...where, refreshingUntil },
    data: {
      access: encryptSecret(grant.access_token),
      ...(grant.refresh_token ? { refresh: encryptSecret(grant.refresh_token) } : {}),
      expiresAt: expiry(grant.expires_in),
      refreshingUntil: null,
    },
  });
  if (!saved.count) throw reauth();
  return { generation, token: grant.access_token };
}

/** Stops a run from saving anything after the mailbox was disconnected or replaced. */
export async function assertConnected(
  tx: Prisma.TransactionClient,
  userId: string,
  generation: string,
) {
  if (
    !(await tx.gmailConnection.count({
      where: { userId, generation, needsReauth: false },
    }))
  )
    throw reauth();
}

export async function disconnect(userId: string, deleteData: boolean) {
  const row = await db().gmailConnection.findUnique({ where: { userId } });
  await db().$transaction(
    async (tx) => {
      await lock(tx, userId);
      await tx.gmailAuthState.deleteMany({ where: { userId } });
      await tx.gmailConnection.deleteMany({ where: { userId } });
      const now = new Date();
      await tx.gmailSyncRun.updateMany({
        where: { userId, status: 'RUNNING' },
        data: {
          status: 'FAILED',
          errorCode: 'DISCONNECTED',
          finishedAt: now,
          leaseUntil: null,
        },
      });
      if (!deleteData) return;
      // Jobs the administrator saved or applied to belong to their history, so they stay.
      await tx.job.deleteMany({
        where: {
          importedById: userId,
          emailReferences: { some: { userId } },
          saves: { none: {} },
          applications: { none: {} },
        },
      });
      await tx.jobEmailReference.deleteMany({ where: { userId } });
      await tx.emailMessage.deleteMany({ where: { userId } });
      await tx.gmailSyncRun.deleteMany({ where: { userId } });
      await tx.recruitmentSource.deleteMany({ where: { userId } });
      await tx.jobAlertDelivery.deleteMany({ where: { userId } });
    },
    { timeout: 30000 },
  );
  if (row) {
    let refresh: string | null = null;
    try {
      refresh = decryptSecret(row.refresh);
    } catch {
      logger.warn('Stored Gmail token could not be decrypted for revocation');
    }
    if (refresh) await revoke(refresh);
  }
  return { disconnected: true };
}
