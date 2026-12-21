import { env } from '../../config/env.js';
import { request } from 'node:https';
import type { BrowserContext } from 'playwright';
import { destination } from '../job-sources/http.js';

const trusted = [
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'boards.eu.greenhouse.io',
  'job-boards.eu.greenhouse.io',
  'jobs.lever.co',
  'jobs.eu.lever.co',
  'jobs.ashbyhq.com',
];
export function allowed(host: string) {
  return (
    trusted.includes(host) ||
    (process.env.ATS_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .includes(host)
  );
}
// Chromium has a closed proxy. Relay each request through a fresh validated DNS pin.
export function greenhouse(host: string) {
  return trusted.includes(host) && host.endsWith('.greenhouse.io');
}
export async function guard(
  context: BrowserContext,
  origin: string,
  submitOrigin: () => string | null,
) {
  let nextDocument: string | undefined;
  let uploaded = 0;
  const uploadLimit = (env.MAX_RESUME_SIZE_MB + 1) * 1024 * 1024;
  let remaining = 40 * 1024 * 1024,
    requests = 0;
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.route('**/*', async (route) => {
    const req = route.request();
    try {
      const target = new URL(req.url());
      const method = req.method();
      const asset = ['stylesheet', 'image', 'font', 'script'].includes(req.resourceType());
      const staticHost = /\.(greenhouse\.io|lever\.co|ashbyhq\.com)$/.test(target.hostname);
      const embedded =
        greenhouse(target.hostname) && ['document', 'xhr', 'fetch'].includes(req.resourceType());
      if (
        ++requests > 180 ||
        remaining <= 0 ||
        (!['GET', 'HEAD'].includes(method) &&
          !(method === 'POST' && target.origin === submitOrigin())) ||
        (target.origin !== origin && !embedded && !(asset && staticHost))
      )
        return await route.abort();
      const body = req.postDataBuffer();
      if (body && method !== 'POST') return await route.abort();
      uploaded += body?.length ?? 0;
      if (uploaded > uploadLimit) return await route.abort();
      const { url, pinned } = await destination(req.url(), AbortSignal.timeout(5000));
      const headers = await req.allHeaders();
      if (
        method === 'POST' &&
        headers['content-length'] !== undefined &&
        Number(headers['content-length']) !== (body?.length ?? 0)
      )
        return await route.abort();
      for (const key of Object.keys(headers))
        if (
          key.startsWith(':') ||
          [
            'host',
            'connection',
            'content-length',
            'transfer-encoding',
            'accept-encoding',
            'proxy-authorization',
          ].includes(key)
        )
          delete headers[key];
      headers['accept-encoding'] = 'identity';
      if (target.origin !== origin) {
        delete headers.cookie;
        delete headers.referer;
        delete headers.authorization;
      }
      const result = await new Promise<{
        status: number;
        body: Buffer;
        headers: Record<string, string>;
      }>((resolve, reject) => {
        const r = request(
          url,
          {
            method,
            headers,
            agent: false,
            family: pinned.family,
            lookup: (_h, _o, cb) => cb(null, pinned.address, pinned.family),
            signal: AbortSignal.timeout(12000),
          },
          (res) => {
            const chunks: Buffer[] = [];
            let size = 0;
            res.once('aborted', () => reject(new Error('Incomplete upstream response')));
            res.on('data', (chunk: Buffer) => {
              remaining -= chunk.length;
              size += chunk.length;
              if (remaining < 0 || size > 12 * 1024 * 1024) res.destroy(new Error('Size limit'));
              else chunks.push(chunk);
            });
            res.on('error', reject);
            res.on('end', () => {
              const out: Record<string, string> = {};
              for (const [key, value] of Object.entries(res.headers))
                if (
                  value &&
                  !['connection', 'transfer-encoding', 'content-length', 'alt-svc'].includes(key)
                )
                  out[key] = Array.isArray(value) ? value.join('\n') : value;
              resolve({ status: res.statusCode ?? 502, headers: out, body: Buffer.concat(chunks) });
            });
          },
        );
        r.on('error', reject);
        r.end(body ?? undefined);
      });
      // Do not hand a redirect chain to Chromium: subsequent hops may bypass routing.
      if ([301, 302, 303, 307, 308].includes(result.status)) {
        const location = result.headers.location;
        if (
          !location ||
          method !== 'GET' ||
          submitOrigin() ||
          !req.isNavigationRequest() ||
          req.frame().parentFrame() ||
          target.origin !== origin
        )
          return await route.abort();
        const next = new URL(location, url);
        if (next.origin !== origin || next.username || next.password) return await route.abort();
        nextDocument = next.href;
        return await route.fulfill({
          status: 200,
          contentType: 'text/html',
          body: '<html></html>',
        });
      }
      await route.fulfill(result);
    } catch {
      await route.abort().catch(() => {});
    }
  });
  return () => {
    const next = nextDocument;
    nextDocument = undefined;
    return next;
  };
}
