import { EventEmitter } from 'node:events';
import type { BrowserContext, Route } from 'playwright';
import { it, expect, vi } from 'vitest';
import { guard } from '../src/modules/automation/network.js';
import { env } from '../src/config/env.js';
const { relay } = vi.hoisted(() => ({ relay: vi.fn() }));
vi.mock('node:https', () => ({ request: relay }));
vi.mock('../src/modules/job-sources/http.js', () => ({
  destination: async (raw: string) => ({
    url: new URL(raw),
    pinned: { family: 4, address: '192.0.2.1' },
  }),
}));
const origin = 'https://jobs.lever.co';
async function fixture(submit = false) {
  let handle!: (r: Route) => Promise<void>;
  const context = {
    routeWebSocket: async () => {},
    route: async (_s: string, h: typeof handle) => {
      handle = h;
    },
  };
  const redirect = await guard(context as unknown as BrowserContext, origin, () =>
    submit ? origin : null,
  );
  const send = async (body?: Buffer, size = body?.length) => {
    const abort = vi.fn(),
      fulfill = vi.fn();
    const request = () => ({
      url: () => origin + '/opening',
      method: () => (body ? 'POST' : 'GET'),
      resourceType: () => 'document',
      isNavigationRequest: () => true,
      frame: () => ({ parentFrame: () => null }),
      postDataBuffer: () => body,
      allHeaders: async () => (size === undefined ? {} : { 'content-length': String(size) }),
    });
    await handle({ request, abort, fulfill } as unknown as Route);
    return { abort, fulfill };
  };
  return { send, redirect };
}
it('blocks pre-approval writes and oversized or truncated uploads before HTTPS', async () => {
  const { send } = await fixture();
  const { send: approved } = await fixture(true);
  for (const r of [
    await send(Buffer.from('a')),
    await approved(Buffer.alloc(1), 2),
    await approved(Buffer.alloc((env.MAX_RESUME_SIZE_MB + 1) * 1024 * 1024 + 1)),
  ])
    expect(r.abort).toHaveBeenCalledOnce();
  expect(relay).not.toHaveBeenCalled();
});
it('only hands back same-origin top-level GET redirects for a new pinned navigation', async () => {
  const { send, redirect } = await fixture();
  for (const location of ['/apply', 'https://example.org/redirect', 'http://127.0.0.1/']) {
    relay.mockImplementationOnce((_url, _options, receive) => {
      const upstream = Object.assign(new EventEmitter(), {
        statusCode: 302,
        headers: { location },
      });
      return Object.assign(new EventEmitter(), {
        end() {
          receive(upstream);
          upstream.emit('end');
        },
      });
    });
    const r = await send();
    if (location === '/apply') {
      expect(r.fulfill).toHaveBeenCalledWith(expect.objectContaining({ status: 200 }));
      expect(redirect()).toBe(origin + '/apply');
    } else expect(r.abort).toHaveBeenCalledOnce();
    expect(redirect()).toBeUndefined();
  }
});
