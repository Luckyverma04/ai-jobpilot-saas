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
      const { url, pinned } = await destination(req.url(), AbortSignal.timeout(5000));
      const headers = await req.allHeaders();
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
            res.on('data', (chunk: Buffer) => {
              remaining -= chunk.length;
              if (remaining < 0) res.destroy(new Error('Size limit'));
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
        r.end(req.postDataBuffer() ?? undefined);
      });
      await route.fulfill(result);
    } catch {
      await route.abort().catch(() => {});
    }
  });
}
