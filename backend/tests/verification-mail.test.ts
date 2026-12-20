import { expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { deliver, sendSystemEmail } from '../src/modules/auth/mail.js';
const { first, second } = vi.hoisted(() => ({ first: vi.fn(), second: vi.fn() }));
vi.mock('nodemailer', () => ({
  default: {
    createTransport: ({ host }: { host: string }) => ({
      sendMail: host === 'primary' ? first : second,
    }),
  },
}));
vi.mock('../src/config/env.js', () => ({
  env: {
    SMTP_HOST: 'primary',
    SMTP_FROM: 'primary@example.org',
    SMTP_BACKUP_HOST: 'backup',
    SMTP_BACKUP_FROM: 'backup@example.org',
    APP_BASE_URL: 'https://example.org',
  },
}));
vi.mock('../src/config/logger.js', () => ({ logger: { warn: vi.fn() } }));
it('falls back on rejection, prefers backup on resend and reports total failure', async () => {
  first.mockRejectedValue(new Error('transport offline'));
  second.mockResolvedValue({ accepted: ['a@example.org'] });
  await deliver('a@example.org', 'verify-email', 'test-token', '123456');
  expect(second).toHaveBeenCalledWith(
    expect.objectContaining({
      from: 'backup@example.org',
      text: expect.stringContaining('123456'),
    }),
  );
  expect(second.mock.calls[0]![0].text).toContain('/verify-email#token=test-token');
  await deliver('a@example.org', 'verify-email', 'test-token', '123456', true);
  expect(first).toHaveBeenCalledTimes(1);
  second.mockResolvedValue({ accepted: [] });
  await expect(deliver('a@example.org', 'verify-email', 'token', '000001')).rejects.toThrow(
    'Mail not accepted',
  );
});

it('uses Brevo first for signup, resend, recovery and private deduplicated alerts', async () => {
  const api = vi.fn().mockResolvedValue({ ok: true, status: 201 });
  vi.stubGlobal('fetch', api);
  vi.clearAllMocks();
  try {
    Object.assign(env, { BREVO_API_KEY: 'fake-test-key' });
    await deliver('a@example.org', 'verify-email', 'abc', '012345');
    await deliver('a@example.org', 'verify-email', 'xyz', '123456', true);
    await deliver('a@example.org', 'reset-password', 'xyz');
    const alert = {
      to: ['a@example.org', 'b@example.org'],
      subject: 'Reminder',
      text: 'xkeysib-test-secret',
    };
    const results = await Promise.all([sendSystemEmail(alert), sendSystemEmail(alert)]);
    expect(results[0]).toEqual({ delivered: true, recipients: 2 });
    expect(api).toHaveBeenCalledTimes(4);
    expect(api.mock.calls[0]![0]).toBe('https://api.brevo.com/v3/smtp/email');
    expect(api.mock.calls[0]![1].headers['api-key']).toBe('fake-test-key');
    const payload = (i: number) => JSON.parse(api.mock.calls[i]![1].body);
    expect(payload(0).sender.email).toBe('primary@example.org');
    expect(payload(0).textContent).toContain('012345');
    expect(payload(2).textContent).toContain('/reset-password#token=xyz');
    expect(payload(3).textContent).not.toContain('xkeysib');
    expect(payload(3).messageVersions).toEqual(alert.to.map((email) => ({ to: [{ email }] })));
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    first.mockResolvedValue({ accepted: ['a@example.org'] });
    api
      .mockResolvedValueOnce({ ok: false, status: 429 })
      .mockRejectedValueOnce(new Error('timeout'));
    await deliver('a@example.org', 'verify-email', 'abc', '123456');
    await deliver('a@example.org', 'reset-password', 'xyz');
    expect(first).toHaveBeenCalledTimes(2);
  } finally {
    Reflect.deleteProperty(env, 'BREVO_API_KEY');
    vi.unstubAllGlobals();
  }
});
