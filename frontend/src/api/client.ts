import { AuthSessionSchema, type AuthSessionResponse, type AuthUserDto } from '@jobpilot/shared';
import { useSyncExternalStore } from 'react';
import { QueryClient } from '@tanstack/react-query';
import { closeMfaChallenge, requireMfaSetup, waitForMfaCode } from '@/api/mfaChallenge';
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL?.trim() || '/api/v1';

export class ApiClientError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
  }
}

export async function apiFetch<T>(
  path: string,
  decode: (data: unknown, status: number) => T | undefined,
  init?: RequestInit,
  binary = false,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (init?.signal?.aborted) abort();
  else init?.signal?.addEventListener('abort', abort, { once: true });
  let timedOut = false;
  const timer = setTimeout(
    () => {
      timedOut = true;
      abort();
    },
    ['/auth/logout', '/auth/refresh'].includes(path)
      ? 15000
      : path.startsWith('/auth/')
        ? 60000
        : 120000,
  );
  try {
    const response = await fetch(API_BASE_URL.replace(/\/$/, '') + path, {
      credentials: 'include',
      ...init,
      signal: controller.signal,
    });
    if (binary && response.ok) {
      const blob = decode(await response.blob(), response.status);
      if (blob !== undefined) return blob;
    }
    const payload: unknown = await response.json().catch(() => null);
    if (payload && typeof payload === 'object' && 'success' in payload) {
      if (payload.success === true && 'data' in payload) {
        const result = decode(payload.data, response.status);
        if (result !== undefined) return result;
      }
      if (payload.success === false && 'error' in payload) {
        const error = payload.error;
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          'message' in error &&
          typeof error.code === 'string' &&
          typeof error.message === 'string'
        ) {
          throw new ApiClientError(response.status, error.code, error.message);
        }
      }
    }
    throw new ApiClientError(response.status, 'INVALID_RESPONSE', 'Unexpected API response');
  } catch (error) {
    if (timedOut)
      throw new ApiClientError(
        408,
        'TIMEOUT',
        'Request timed out. Check the current state before trying again.',
      );
    throw error;
  } finally {
    clearTimeout(timer);
    init?.signal?.removeEventListener('abort', abort);
  }
}

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30000, refetchOnWindowFocus: false, retry: false } },
});
let session: AuthSessionResponse | null | undefined;
const listeners = new Set<() => void>();
export function useSession() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    () => session?.user ?? (session === undefined ? undefined : null),
  );
}
const logoutKey = 'jobpilot:logout';
function logoutState() {
  try {
    return localStorage.getItem(logoutKey);
  } catch {
    return null;
  }
}
function rememberLogout(state: string | null) {
  try {
    if (state) localStorage.setItem(logoutKey, state);
    else localStorage.removeItem(logoutKey);
  } catch {
    /* Storage unavailable */
  }
}
export function logoutUnconfirmed() {
  return logoutState() === 'pending';
}
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key === logoutKey && e.newValue) setSession(null);
  });
export function setSession(value: AuthSessionResponse | null) {
  if (session?.user.id !== value?.user.id) {
    queryClient.clear();
    closeMfaChallenge(false);
  }
  if (value && !session) rememberLogout(null);
  session = value;
  listeners.forEach((fn) => fn());
}
export function updateUser(user: Partial<AuthUserDto>) {
  if (session) setSession({ ...session, user: { ...session.user, ...user } });
}
export function publicPost(path: string, body?: unknown) {
  return apiFetch<unknown>(
    '/auth/' + path,
    (data, status) => (status >= 200 && status < 300 ? data : undefined),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    },
  );
}
let pending: Promise<void> | undefined;
function refresh() {
  if (!pending) {
    const before = session;
    const run = async () => {
      if (before !== session) return;
      if (logoutState()) {
        setSession(null);
        return;
      }
      try {
        const next = AuthSessionSchema.parse(await publicPost('refresh'));
        if (before === session && !logoutState())
          setSession(before && before.user.id !== next.user.id ? null : next);
      } catch (error) {
        if (!(error instanceof ApiClientError && error.status === 401)) throw error;
        if (before === session) setSession(null);
      }
    };
    pending = (navigator.locks ? navigator.locks.request('jobpilot-session', run) : run())
      .then(() => undefined)
      .finally(() => {
        pending = undefined;
      });
  }
  return pending;
}
export async function restore() {
  if (session === undefined) await refresh();
}
export async function logout() {
  rememberLogout('pending');
  setSession(null);
  const revoke = async () => {
    if (logoutState() === 'done' || session) return;
    await publicPost('logout');
    if (!session) rememberLogout('done');
  };
  try {
    await (navigator.locks ? navigator.locks.request('jobpilot-session', revoke) : revoke());
  } catch {
    /* Keep local logout even when the server cannot be reached. */
  }
}
export async function authorized(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
  binary = false,
): Promise<unknown> {
  const current = session;
  if (!current) throw new Error('Please sign in');
  const operationId =
    method === 'POST' && (path === '/coach' || path === '/matches/score')
      ? globalThis.crypto?.randomUUID?.()
      : undefined;
  const run = (token: string) =>
    apiFetch<unknown>(
      path,
      (data, status) => (status >= 200 && status < 300 ? data : undefined),
      {
        method,
        signal,
        headers: {
          Authorization: 'Bearer ' + token,
          ...(operationId ? { 'Idempotency-Key': operationId } : {}),
          ...(body !== undefined && !(body instanceof FormData)
            ? { 'Content-Type': 'application/json' }
            : {}),
        },
        body:
          body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
      },
      binary,
    );
  const send = async () => {
    const token = session?.user.id === current.user.id ? session.accessToken : current.accessToken;
    try {
      return await run(token);
    } catch (error) {
      if (
        !(error instanceof ApiClientError) ||
        error.status !== 401 ||
        error.code === 'INVALID_PASSWORD' ||
        // Refreshing cannot satisfy this one: the password has to be typed again.
        error.code === 'REAUTH_REQUIRED'
      ) {
        throw error;
      }
      if (current === session) await refresh();
      if (!session || session.user.id !== current.user.id) throw error;
      return run(session.accessToken);
    }
  };
  try {
    return await send();
  } catch (error) {
    if (!(error instanceof ApiClientError) || error.status !== 403) throw error;
    if (error.code === 'ADMIN_MFA_SETUP_REQUIRED') requireMfaSetup();
    // The refused request did nothing on the server, so sending it again is safe.
    if (error.code !== 'ADMIN_MFA_REQUIRED' || !(await waitForMfaCode(signal))) throw error;
    return send();
  }
}
