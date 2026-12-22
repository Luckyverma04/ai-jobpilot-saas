import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Transform } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import ipaddr from 'ipaddr.js';
import { AppError } from '../../utils/AppError.js';

export class FeedError extends Error {}
const unsafe = () =>
  new AppError(
    400,
    'INVALID_SOURCE_URL',
    'Use a public HTTPS endpoint on port 443 without credentials or fragments',
  );
function publicIP(value: string) {
  if (value === '168.63.129.16') return false;
  const addr = ipaddr.parse(value);
  if (addr.range() !== 'unicast') return false;
  if (addr.kind() === 'ipv6') return (addr.toByteArray()[0]! & 224) === 32;
  return true;
}
export function publicUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw unsafe();
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (
    url.protocol !== 'https:' ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !host ||
    host.includes('%') ||
    /(^|\.)(localhost|local|internal|home|lan|onion|arpa)$/i.test(host) ||
    (isIP(host) ? !publicIP(host) : !host.includes('.'))
  )
    throw unsafe();
  return url;
}
export async function destination(raw: string, signal = AbortSignal.timeout(15000)) {
  signal.throwIfAborted();
  const url = publicUrl(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let onAbort: () => void = () => {};
  const answers = await Promise.race([
    lookup(host, { all: true }),
    new Promise<never>((_, reject) => {
      onAbort = () => reject(new FeedError('Source timed out'));
      signal.addEventListener('abort', onAbort, {
        once: true,
      });
    }),
  ])
    .finally(() => signal.removeEventListener('abort', onAbort))
    .catch(() => {
      throw new AppError(400, 'DNS_ERROR', 'Cannot resolve public source host');
    });
  // DNS64 can synthesize an IPv6 alias alongside a public A record. Only
  // discard exact aliases of already-checked public IPv4 answers. Never dial them.
  const direct = answers.filter((a) => publicIP(a.address));
  const ipv4 = direct.filter((a) => a.family === 4);
  for (const answer of answers) {
    if (publicIP(answer.address)) continue;
    const address = ipaddr.parse(answer.address);
    const bytes = address.toByteArray();
    const alias =
      address.kind() === 'ipv6' &&
      address.range() === 'rfc6052' &&
      bytes.slice(0, 12).join('.') === '0.100.255.155.0.0.0.0.0.0.0.0' &&
      ipv4.some((v) => v.address === bytes.slice(12).join('.'));
    if (!alias) throw unsafe();
  }
  const pinned = ipv4[0] ?? direct[0];
  if (!pinned) throw unsafe();
  return { url, pinned };
}

export const DEFAULT_MAX_JSON_BYTES = 24 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const RETRYABLE_CODES = new Set(['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'EPIPE']);

type ReadOptions = {
  accept: string;
  contentType: RegExp;
  label: string;
  rejectPaginated?: boolean;
  followRedirects?: boolean;
  /** Allows redirects to other public hosts. Runs before each hop is requested; throw to stop there. */
  onRedirect?: (target: URL) => void;
  budget?: { remaining: number };
  method?: 'GET' | 'POST';
  body?: string;
  headers?: Record<string, string>;
  retries?: number;
};

class RetryableHttpError extends FeedError {
  retryAfterMs?: number;
  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}

function parseRetryAfter(header: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(4000, Math.round(seconds * 1000));
  const ts = Date.parse(raw);
  if (!Number.isNaN(ts)) return Math.min(4000, Math.max(0, ts - Date.now()));
  return undefined;
}

async function readOnce(
  raw: string,
  signal: AbortSignal,
  opts: ReadOptions,
  redirectCount = 0,
): Promise<string> {
  const { url, pinned } = await destination(raw, signal);
  const budget = opts.budget ?? { remaining: DEFAULT_MAX_JSON_BYTES };
  const method = opts.method ?? 'GET';
  const reqHeaders: Record<string, string> = {
    Accept: opts.accept,
    'Accept-Encoding': 'gzip, deflate, br',
    'User-Agent': 'AI-JobPilot/1.0 public job catalog',
    ...(opts.headers ?? {}),
  };
  if (opts.body !== undefined) {
    reqHeaders['Content-Type'] ??= 'application/json';
    reqHeaders['Content-Length'] = String(Buffer.byteLength(opts.body, 'utf8'));
  }

  return new Promise((resolve, reject) => {
    const request = httpsRequest(
      url,
      {
        method,
        agent: false,
        family: pinned.family,
        lookup: (_host, _opts, callback) => callback(null, pinned.address, pinned.family),
        signal,
        headers: reqHeaders,
      },
      (response) => {
        const fail = (message: string, err?: Error) => {
          reject(err ?? new FeedError(message));
          response.destroy();
        };
        const status = response.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          if (
            opts.followRedirects === false ||
            method !== 'GET' ||
            opts.headers ||
            url.searchParams.has('app_key')
          )
            return fail('Redirect not allowed for this request');
          response.destroy();
          if (redirectCount >= MAX_REDIRECTS) return fail('Too many redirects from source');
          let nextUrl: string;
          try {
            const next = new URL(response.headers.location, url);
            if (opts.onRedirect) next.hash = '';
            const target = publicUrl(next.href);
            if (opts.onRedirect) opts.onRedirect(target);
            else if (target.origin !== url.origin) return fail('Source redirected to another host');
            nextUrl = target.href;
          } catch {
            return fail('Invalid redirect location');
          }
          void readOnce(nextUrl, signal, opts, redirectCount + 1).then(resolve, reject);
          return;
        }
        if (RETRYABLE_STATUS.has(status)) {
          return fail(
            'Source returned HTTP ' + status,
            new RetryableHttpError(
              'Source returned HTTP ' + status,
              parseRetryAfter(response.headers['retry-after']),
            ),
          );
        }
        if (status !== 200) return fail('Source returned HTTP ' + status);
        if (
          !opts.contentType.test(response.headers['content-type'] ?? '') ||
          response.headers['content-range'] ||
          (opts.rejectPaginated && /rel\s*=\s*"?next\b/i.test(String(response.headers.link ?? '')))
        )
          return fail('Expected a complete ' + opts.label + ' response');
        if (Number(response.headers['content-length']) > budget.remaining)
          return fail('Source exceeds response limit');

        const encoding = String(response.headers['content-encoding'] ?? '')
          .trim()
          .toLowerCase();
        let stream: NodeJS.ReadableStream = response;
        if (encoding === 'gzip') {
          const gunzip = createGunzip();
          response.on('error', () => gunzip.destroy(new FeedError('Interrupted response')));
          stream = response.pipe(gunzip);
        } else if (encoding === 'deflate') {
          const inflate = createInflate();
          response.on('error', () => inflate.destroy(new FeedError('Interrupted response')));
          stream = response.pipe(inflate);
        } else if (encoding === 'br') {
          const brotli = createBrotliDecompress();
          response.on('error', () => brotli.destroy(new FeedError('Interrupted response')));
          stream = response.pipe(brotli);
        } else if (encoding && encoding !== 'identity') {
          return fail('Unsupported content encoding');
        }

        const chunks: Buffer[] = [];
        let settled = false;
        const rejectOnce = (err: Error) => {
          if (settled) return;
          settled = true;
          reject(err);
          if (stream !== response && 'destroy' in stream && typeof stream.destroy === 'function')
            (stream as Transform).destroy();
          response.destroy();
        };

        stream.on('error', () => rejectOnce(new RetryableHttpError('Interrupted response')));
        stream.on('data', (chunk: Buffer) => {
          if (settled) return;
          budget.remaining -= chunk.length;
          if (budget.remaining < 0)
            return rejectOnce(new FeedError('Source exceeds response limit'));
          chunks.push(chunk);
        });
        stream.on('end', () => {
          if (settled) return;
          if (!response.complete) return rejectOnce(new RetryableHttpError('Interrupted response'));
          settled = true;
          try {
            resolve(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
          } catch {
            reject(new FeedError('Invalid UTF-8 response'));
          }
        });
      },
    );
    request.on('error', (err: NodeJS.ErrnoException) => {
      if (signal.aborted) {
        reject(new FeedError('Source timed out'));
        return;
      }
      if (err?.code && RETRYABLE_CODES.has(err.code)) {
        reject(new RetryableHttpError('Temporary network error fetching source'));
        return;
      }
      reject(new FeedError('Could not fetch source'));
    });
    if (opts.body !== undefined) request.write(opts.body);
    request.end();
  });
}

async function readRaw(raw: string, signal: AbortSignal, opts: ReadOptions): Promise<string> {
  const maxRetries = opts.retries ?? 2;
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const startBudget = opts.budget?.remaining;
    try {
      return await readOnce(raw, signal, opts);
    } catch (error) {
      lastError = error;
      if (opts.budget && startBudget !== undefined) opts.budget.remaining = startBudget;
      if (!(error instanceof RetryableHttpError) || attempt >= maxRetries || signal.aborted) {
        throw error instanceof RetryableHttpError ? new FeedError(error.message) : error;
      }
      const backoff = error.retryAfterMs ?? 500 * 2 ** attempt + Math.floor(Math.random() * 250);
      await delay(backoff, undefined, { signal }).catch(() => {
        throw new FeedError('Source timed out');
      });
    }
  }
  throw lastError;
}

export async function readJson(
  raw: string,
  signal: AbortSignal,
  budget: { remaining: number } = { remaining: DEFAULT_MAX_JSON_BYTES },
  extra?: {
    method?: 'GET' | 'POST';
    body?: string;
    headers?: Record<string, string>;
    rejectPaginated?: boolean;
    followRedirects?: boolean;
    beforeRequest?: () => Promise<void>;
    retries?: number;
  },
): Promise<unknown> {
  await extra?.beforeRequest?.();
  const body = await readRaw(raw, signal, {
    accept: 'application/json',
    contentType: /^application\/(?:[\w.-]+\+)?json\b/i,
    label: 'JSON',
    rejectPaginated: extra?.rejectPaginated ?? false,
    budget,
    method: extra?.method,
    body: extra?.body,
    headers: extra?.headers,
    retries: extra?.retries,
  });
  try {
    return JSON.parse(body);
  } catch {
    throw new FeedError('Invalid JSON response');
  }
}
export function readText(
  raw: string,
  signal: AbortSignal,
  maxBytes = 4 * 1024 * 1024,
  followRedirects = true,
  onRedirect?: (target: URL) => void,
): Promise<string> {
  return readRaw(raw, signal, {
    accept: 'application/rss+xml, application/xml, text/xml, text/html, text/plain',
    contentType:
      /^(?:text\/(?:plain|html|xml)|application\/(?:rss\+xml|atom\+xml|xml|xhtml\+xml))\b/i,
    label: 'RSS or HTML',
    followRedirects,
    onRedirect,
    budget: { remaining: maxBytes },
  });
}
