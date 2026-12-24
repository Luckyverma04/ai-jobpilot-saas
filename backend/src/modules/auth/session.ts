import { randomUUID, createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { AuthUserSchema, type AuthUserDto } from '@jobpilot/shared';
import type { Prisma, User } from '@prisma/client';
import type { Request, RequestHandler, Response } from 'express';
import { env } from '../../config/env.js';
import { getPrismaClient, getReadPrismaClient } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { asyncHandler } from '../../utils/asyncHandler.js';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUserDto;
      sessionFamily?: string;
    }
  }
}
export function db() {
  const client = getPrismaClient();
  if (!client) throw new AppError(503, 'NO_DB', 'Service unavailable');
  return client;
}
/** Read replica for staleness-tolerant list queries; the primary when DATABASE_READ_URL is unset. */
export function readDb() {
  if (!env.DATABASE_READ_URL) return db();
  const client = getReadPrismaClient();
  if (!client) throw new AppError(503, 'NO_DB', 'Service unavailable');
  return client;
}
const connectionCodes = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024']);
function isConnectionError(error: unknown) {
  const e = error as { name?: string; code?: string; errorCode?: string } | null;
  return (
    e?.name === 'PrismaClientInitializationError' ||
    connectionCodes.has(e?.code ?? '') ||
    connectionCodes.has(e?.errorCode ?? '')
  );
}
let readFallbackWarned = false;
// After the replica fails to connect, skip it for a minute so requests don't each wait for a timeout.
const READ_COOL_OFF_MS = 60_000;
let readDownUntil = 0;
/** For tests: forget a previous replica outage. */
export function resetReadFallback() {
  readFallbackWarned = false;
  readDownUntil = 0;
}
/** Runs a read-only query on the replica and retries it on the primary if the replica is unreachable. */
export async function withReadFallback<T>(fn: (client: ReturnType<typeof db>) => Promise<T>) {
  if (env.DATABASE_READ_URL && Date.now() < readDownUntil) return fn(db());
  const client = readDb();
  try {
    return await fn(client);
  } catch (error) {
    if (!env.DATABASE_READ_URL || !isConnectionError(error)) throw error;
    readDownUntil = Date.now() + READ_COOL_OFF_MS;
    if (!readFallbackWarned) {
      readFallbackWarned = true;
      const e = error as { code?: string; errorCode?: string };
      logger.warn(
        { code: e.code ?? e.errorCode },
        'Read database unreachable; using the primary database',
      );
    }
    return fn(db());
  }
}
export const denied = () =>
  new AppError(401, 'UNAUTHORIZED', 'Invalid credentials or expired session');
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const active = { accountStatus: 'ACTIVE', deletedAt: null } as const;
export const cookie = 'jobpilot_refresh';

type CookieRequest = {
  protocol?: string;
  secure?: boolean;
  get?: (name: string) => string | undefined;
};
/** True when the page that sent the request is served from another host than this API. */
function isCrossOrigin(
  req: CookieRequest,
  { trustProxyHops, isAllowedCorsOrigin }: Pick<typeof env, 'trustProxyHops' | 'isAllowedCorsOrigin'>,
) {
  const origin = req.get?.('origin');
  if (!origin || !isAllowedCorsOrigin(origin)) return false;
  // The forwarded host counts only behind a trusted proxy, as for Express's own req.hostname.
  const host =
    (trustProxyHops ? req.get?.('x-forwarded-host')?.split(',')[0]?.trim() : undefined) ||
    req.get?.('host');
  try {
    const page = new URL(origin);
    return page.host !== new URL(page.protocol + '//' + host).host;
  } catch {
    return false;
  }
}

export function getCookieOptions(
  req?: CookieRequest,
  runtimeEnv: Pick<
    typeof env,
    | 'SESSION_COOKIE_SECURE'
    | 'SESSION_COOKIE_SAME_SITE'
    | 'SESSION_COOKIE_DOMAIN'
    | 'NODE_ENV'
    | 'APP_BASE_URL'
  > &
    Partial<Pick<typeof env, 'trustProxyHops' | 'isAllowedCorsOrigin'>> = env,
) {
  const forwardedProto = req?.get?.('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const hasRequestTransport = req?.secure !== undefined || req?.protocol !== undefined;
  const requestIsHttps = req?.secure === true || forwardedProto === 'https';
  const secure =
    runtimeEnv.SESSION_COOKIE_SECURE === 'true'
      ? true
      : runtimeEnv.SESSION_COOKIE_SECURE === 'false'
        ? false
        : runtimeEnv.NODE_ENV === 'production'
          ? true
          : hasRequestTransport
            ? requestIsHttps
            : runtimeEnv.APP_BASE_URL.startsWith('https:');

  const configured = runtimeEnv.SESSION_COOKIE_SAME_SITE;
  const sameSite: 'strict' | 'lax' | 'none' =
    configured === 'auto'
      ? // Lax for the app's own pages; None only where another allowed origin needs the cookie.
        // Without a request there is nothing to compare, so the secure default stays None.
        secure && (!req || isCrossOrigin(req, { ...env, ...runtimeEnv }))
        ? 'none'
        : 'lax'
      : configured === 'none' && !secure
        ? 'lax'
        : configured;

  return {
    path: '/api/v1/auth',
    httpOnly: true,
    sameSite,
    secure,
    ...(runtimeEnv.SESSION_COOKIE_DOMAIN ? { domain: runtimeEnv.SESSION_COOKIE_DOMAIN } : {}),
  } as const;
}

const seconds = (s: string) =>
  Number(s.slice(0, -1)) * ({ s: 1, m: 60, h: 3600, d: 86400 }[s.slice(-1)] ?? 1);
const keys = { access: env.JWT_ACCESS_SECRET, refresh: env.JWT_REFRESH_SECRET };
const claims = z.object({
  sub: z.string().uuid(),
  family: z.string().uuid(),
  jti: z.string().uuid(),
  iat: z.number().optional(),
  exp: z.number(),
});
function verify(raw: unknown, kind: keyof typeof keys) {
  if (typeof raw !== 'string') throw denied();
  try {
    return claims.parse(
      jwt.verify(raw, keys[kind], { algorithms: ['HS256'], audience: kind, issuer: 'jobpilot' }),
    );
  } catch {
    throw denied();
  }
}
export function actor(req: Request) {
  if (!req.user) throw denied();
  return req.user;
}
export const requireVerified: RequestHandler = (req, _res, next) =>
  actor(req).emailVerified
    ? next()
    : next(new AppError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email address first'));
/** On the ADMIN_EMAILS list, with no second factor asked. Only the two-factor routes use this. */
export const requireAdminIdentity: RequestHandler = (req, _res, next) =>
  actor(req).isAdmin === true
    ? next()
    : next(new AppError(403, 'ADMIN_ONLY', 'Administrator access required'));
const LAST_SEEN_THROTTLE_MS = 15 * 60 * 1000;
const lastSeenWriteAt = new Map<string, number>();

/** How long an entered code counts, for the session it was entered in. */
export const MFA_PROOF_MS = 12 * 60 * 60 * 1000;
export async function mfaState(userId: string, family: string | undefined) {
  const user = await db().user.findUnique({
    where: { id: userId },
    select: { totpEnabledAt: true },
  });
  const enrolled = !!user?.totpEnabledAt;
  // Without a family the query would match a proof given in any session of the user.
  const proof =
    enrolled && family
      ? await db().refreshToken.findFirst({
          where: {
            userId,
            familyId: family,
            revokedAt: null,
            mfaVerifiedAt: { gt: new Date(Date.now() - MFA_PROOF_MS) },
          },
          select: { id: true },
        })
      : null;
  return { enrolled, required: env.ADMIN_TOTP_REQUIRED, verifiedForSession: !!proof };
}
/**
 * Admin rights for actions outside the admin routes (such as sharing interview knowledge with
 * everyone): the same second-factor rules as requireAdmin, but a refusal means "not admin".
 */
export async function hasAdminAccess(req: Request) {
  const { id, isAdmin: admin } = actor(req);
  if (admin !== true) return false;
  const mfa = await mfaState(id, req.sessionFamily);
  if (mfa.enrolled) return mfa.verifiedForSession;
  return !mfa.required;
}
export const requireAdmin = asyncHandler(async (req, _res, next) => {
  const { id, isAdmin: admin } = actor(req);
  if (admin !== true) throw new AppError(403, 'ADMIN_ONLY', 'Administrator access required');
  const mfa = await mfaState(id, req.sessionFamily);
  if (mfa.enrolled && !mfa.verifiedForSession)
    throw new AppError(403, 'ADMIN_MFA_REQUIRED', 'Enter your authenticator code to continue.');
  if (!mfa.enrolled && mfa.required)
    throw new AppError(
      403,
      'ADMIN_MFA_SETUP_REQUIRED',
      'Set up two-factor login in Settings to use admin pages.',
    );
  next();
});
export const requireSession = asyncHandler(async (req, _res, next) => {
  const header = req.get('authorization');
  const { sub, family } = verify(
    header?.startsWith('Bearer ') ? header.slice(7) : null,
    'access',
  );
  const user = await db().user.findFirst({
    where: {
      id: sub,
      ...active,
      sessions: {
        some: { userId: sub, familyId: family, revokedAt: null, expiresAt: { gt: new Date() } },
      },
    },
  });
  if (!user) throw denied();
  const nowMs = Date.now();
  const lastWritten = lastSeenWriteAt.get(user.id) ?? 0;
  if (nowMs - lastWritten > LAST_SEEN_THROTTLE_MS) {
    if (lastSeenWriteAt.size > 5000) lastSeenWriteAt.clear();
    lastSeenWriteAt.set(user.id, nowMs);
    const cutoff = new Date(nowMs - LAST_SEEN_THROTTLE_MS);
    const nowDate = new Date(nowMs);
    void db()
      .$executeRaw`UPDATE "User" SET "lastSeenAt" = ${nowDate} WHERE "id" = ${user.id}::uuid AND ("lastSeenAt" IS NULL OR "lastSeenAt" < ${cutoff})`
      .catch(() => {});
  }
  req.user = sessionUser(user);
  req.sessionFamily = family;
  next();
});
const FRESH_LOGIN_MS = 10 * 60 * 1000;
/**
 * Whether the password was entered in the last ten minutes. The age of the access token is not
 * enough, because a refresh mints a new one: what counts is when this session family was created.
 */
export async function hasFreshLogin(userId: string, family: string | undefined) {
  // Without a family the query below would match any session of the user.
  if (!family) return false;
  const first = await db().refreshToken.findFirst({
    where: { userId, familyId: family },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true },
  });
  return !!first && Date.now() - first.createdAt.getTime() < FRESH_LOGIN_MS;
}
export const requireFreshLogin = asyncHandler(async (req, _res, next) => {
  if (!(await hasFreshLogin(actor(req).id, req.sessionFamily)))
    throw new AppError(401, 'REAUTH_REQUIRED', 'Enter your password again to continue.');
  next();
});
// Pending sessions can only access explicitly selected auth endpoints.
export const requireAuth: RequestHandler = (req, res, next) =>
  requireSession(req, res, (error) => (error ? next(error) : requireVerified(req, res, next)));
export const isAdmin = (user: User) =>
  user.emailVerified && env.ADMIN_EMAILS.includes(user.email.toLowerCase());
function sessionUser(user: User) {
  return AuthUserSchema.parse({ ...user, isAdmin: isAdmin(user) });
}
export async function lock(tx: Prisma.TransactionClient, id: string, allowSuspended = false) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id}::uuid FOR UPDATE`;
  const user = await tx.user.findFirst({
    where: allowSuspended ? { id, deletedAt: null } : { id, ...active },
  });
  if (!user) throw denied();
  return user;
}
export async function issue(
  tx: Prisma.TransactionClient,
  user: User,
  req: Request,
  family: string = randomUUID(),
  mfaVerifiedAt: Date | null = null,
) {
  const sign = (kind: keyof typeof keys, expiresIn: number) =>
    jwt.sign({ family }, keys[kind], {
      subject: user.id,
      issuer: 'jobpilot',
      audience: kind,
      jwtid: randomUUID(),
      expiresIn,
    });
  const ttl = seconds(env.JWT_REFRESH_EXPIRES_IN);
  const refresh = sign('refresh', ttl);
  const expiresAt = new Date(Date.now() + ttl * 1000);
  await tx.refreshToken.create({
    data: {
      userId: user.id,
      familyId: family,
      tokenHash: hash(refresh),
      expiresAt,
      mfaVerifiedAt,
      ipAddress: req.ip,
      userAgent: req.get('user-agent')?.slice(0, 256),
    },
  });
  return {
    refresh,
    expiresAt,
    session: {
      user: sessionUser(user),
      accessToken: sign('access', seconds(env.JWT_ACCESS_EXPIRES_IN)),
    },
  };
}
export function sendSession(res: Response, result: Awaited<ReturnType<typeof issue>>) {
  res.cookie(cookie, result.refresh, { ...getCookieOptions(res.req), expires: result.expiresAt });
  return result.session;
}
export async function rotate(req: Request, logout = false) {
  const raw: unknown = req.cookies?.[cookie];
  const { sub, family } = verify(raw, 'refresh');
  const result = await db().$transaction(
    async (tx) => {
      const user = await lock(tx, sub);
      const where = { userId: sub, familyId: family };
      const row = await tx.refreshToken.findFirst({
        where: { ...where, tokenHash: hash(String(raw)) },
      });
      if (!row) throw denied();
      assertOwnership(sub, row);
      if (logout || row.revokedAt || row.expiresAt <= new Date()) {
        await tx.refreshToken.updateMany({
          where: { ...where, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        return null;
      }
      await tx.refreshToken.update({
        where: { id: row.id, userId: sub },
        data: { revokedAt: new Date() },
      });
      return issue(tx, user, req, family, row.mfaVerifiedAt);
    },
    { timeout: 15000 },
  );
  if (!result && !logout) throw denied();
  return result;
}
