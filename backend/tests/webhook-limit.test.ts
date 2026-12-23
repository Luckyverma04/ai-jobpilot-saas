/** Payment webhooks have their own limit and are not counted by the global one. */
import { expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

it('keeps accepting webhooks past the global limit, up to their own', async () => {
  const api = request(createApp());
  const send = async (path: string, times: number) => {
    const statuses: number[] = [];
    for (let done = 0; done < times; done += 50)
      statuses.push(
        ...(await Promise.all(
          Array.from({ length: Math.min(50, times - done) }, () =>
            api.post(path).then((res) => res.status),
          ),
        )),
      );
    return statuses;
  };

  // Use up the global allowance of 1800 for this address.
  const general = await send('/api/v1/not-a-route', 1801);
  expect(general.filter((s) => s === 429)).toHaveLength(1);

  // 1000 deliveries across both providers, far past the previous limit of 120.
  const stripe = await send('/api/v1/billing/webhooks/stripe', 500);
  const razorpay = await send('/api/v1/billing/webhooks/razorpay', 500);
  expect([...stripe, ...razorpay]).not.toContain(429);
  await api.post('/api/v1/billing/webhooks/stripe').expect(429);

  // Only the two webhook routes are exempt.
  await api.get('/api/v1/billing/webhooks/stripe').expect(429);
  await api.post('/api/v1/billing/webhooks/other').expect(429);
}, 60000);
