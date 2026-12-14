import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { isIP } from 'node:net';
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
  const answers = await Promise.race([
    lookup(host, { all: true }),
    new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new FeedError('Source timed out')), {
        once: true,
      });
    }),
  ]).catch(() => {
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
const max = 12 * 1024 * 1024;
export async function readJson(
  raw: string,
  signal: AbortSignal,
  budget: { remaining: number } = { remaining: max },
): Promise<unknown> {
  const { url, pinned } = await destination(raw, signal);
  // Pin the checked address while retaining the original TLS hostname. No redirect or proxy agent.
  return new Promise((resolve, reject) => {
    const request = get(
      url,
      {
        agent: false,
        family: pinned.family,
        lookup: (_host, _opts, callback) => callback(null, pinned.address, pinned.family),
        signal,
        headers: {
          Accept: 'application/json',
          'Accept-Encoding': 'identity',
          'User-Agent': 'AI-JobPilot/1.0 public job catalog',
        },
      },
      (response) => {
        const fail = (message: string) => {
          reject(new FeedError(message));
          response.destroy();
        };
        if (response.statusCode !== 200) return fail('Source returned HTTP ' + response.statusCode);
        if (
          !/^application\/(?:[\w.-]+\+)?json\b/i.test(response.headers['content-type'] ?? '') ||
          response.headers['content-range'] ||
          /rel\s*=\s*"?next\b/i.test(String(response.headers.link ?? ''))
        )
          return fail('Expected a complete JSON response');
        if (Number(response.headers['content-length']) > budget.remaining)
          return fail('Source exceeds response limit');
        const chunks: Buffer[] = [];
        response.on('error', () => reject(new FeedError('Interrupted response')));
        response.on('data', (chunk: Buffer) => {
          budget.remaining -= chunk.length;
          if (budget.remaining < 0) return fail('Source exceeds response limit');
          chunks.push(chunk);
        });
        response.on('end', () => {
          if (!response.complete) return fail('Interrupted response');
          try {
            resolve(
              JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))),
            );
          } catch {
            reject(new FeedError('Invalid JSON response'));
          }
        });
      },
    );
    request.on('error', () =>
      reject(new FeedError(signal.aborted ? 'Source timed out' : 'Could not fetch source')),
    );
  });
}
