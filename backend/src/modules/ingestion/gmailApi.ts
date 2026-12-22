import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
/** Quota units per call, from Google's published Gmail limits. */
const COST = { list: 5, metadata: 20, full: 60 };
/**
 * Google allows 6,000 units a minute for one mailbox. A minute can hold two slices, so two bursts
 * and a minute at the steady rate together stay within it.
 */
const BURST_UNITS = 600;
const UNITS_PER_SECOND = 80;
const MAX_BODY_CHARS = 2_000_000;

export type GmailFailure = 'AUTH' | 'RATE' | 'DENIED' | 'NOT_FOUND' | 'TEMPORARY';
export class GmailError extends Error {
  constructor(readonly kind: GmailFailure) {
    super('Gmail request failed: ' + kind);
  }
}

const ListSchema = z.object({
  messages: z.array(z.object({ id: z.string().min(1).max(64) })).optional(),
  nextPageToken: z.string().optional(),
});
type Part = {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string };
  parts?: Part[];
};
const PartSchema: z.ZodType<Part> = z.lazy(() =>
  z.object({
    mimeType: z.string().optional(),
    filename: z.string().optional(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
    body: z.object({ data: z.string().optional() }).optional(),
    parts: z.array(PartSchema).optional(),
  }),
);
const MessageSchema = z.object({
  id: z.string(),
  internalDate: z.string().regex(/^\d{1,15}$/),
  payload: PartSchema.optional(),
});

/** One paced client per run, so parallel requests share the same quota budget. */
export function gmailClient(token: string, signal: AbortSignal) {
  const unitMs = 1000 / UNITS_PER_SECOND;
  let freeAt = performance.now() - BURST_UNITS * unitMs;
  async function pace(units: number) {
    const now = performance.now();
    freeAt = Math.max(freeAt, now - BURST_UNITS * unitMs) + units * unitMs;
    if (freeAt > now) await delay(freeAt - now, undefined, { signal });
  }
  async function get(path: string, units: number): Promise<unknown> {
    try {
      await pace(units);
    } catch {
      throw new GmailError('TEMPORARY');
    }
    let response: Response;
    try {
      response = await fetch(BASE + path, {
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/json',
        },
      });
      if (response.ok) return await response.json();
    } catch {
      throw new GmailError('TEMPORARY');
    }
    const reason = JSON.stringify(await response.json().catch(() => null));
    if (response.status === 401) throw new GmailError('AUTH');
    if (response.status === 404) throw new GmailError('NOT_FOUND');
    if (response.status === 429 || /rateLimitExceeded|quotaExceeded/i.test(reason))
      throw new GmailError('RATE');
    if (response.status === 403) throw new GmailError('DENIED');
    throw new GmailError('TEMPORARY');
  }
  async function message(id: string, format: 'metadata' | 'full') {
    const parsed = MessageSchema.safeParse(
      await get(
        '/' +
          encodeURIComponent(id) +
          '?format=' +
          format +
          (format === 'metadata' ? '&metadataHeaders=From&metadataHeaders=Subject' : ''),
        COST[format],
      ),
    );
    if (!parsed.success) throw new GmailError('TEMPORARY');
    const { payload, internalDate } = parsed.data;
    const header = (name: string) =>
      payload?.headers?.find((item) => item.name.toLowerCase() === name)?.value ?? '';
    return {
      from: header('from'),
      subject: header('subject'),
      receivedAt: new Date(Number(internalDate)),
      payload,
    };
  }
  return {
    async list(q: string, pageToken?: string) {
      const params = new URLSearchParams({ q, maxResults: '500' });
      if (pageToken) params.set('pageToken', pageToken);
      const parsed = ListSchema.safeParse(await get('?' + params, COST.list));
      if (!parsed.success) throw new GmailError('TEMPORARY');
      return {
        ids: (parsed.data.messages ?? []).map((item) => item.id),
        next: parsed.data.nextPageToken,
      };
    },
    headers: (id: string) => message(id, 'metadata'),
    async body(id: string) {
      return readBody((await message(id, 'full')).payload);
    },
  };
}
export type GmailClient = ReturnType<typeof gmailClient>;

/** The first HTML and plain-text parts. Attachments are never read. */
export function readBody(payload: Part | undefined) {
  const found = { html: '', text: '' };
  const visit = (part: Part | undefined, depth: number) => {
    if (!part || depth > 10 || part.filename) return;
    const kind =
      part.mimeType === 'text/html' ? 'html' : part.mimeType === 'text/plain' ? 'text' : null;
    if (kind && part.body?.data && !found[kind])
      found[kind] = Buffer.from(part.body.data.slice(0, MAX_BODY_CHARS), 'base64url').toString(
        'utf8',
      );
    for (const child of part.parts ?? []) visit(child, depth + 1);
  };
  visit(payload, 0);
  return found;
}
