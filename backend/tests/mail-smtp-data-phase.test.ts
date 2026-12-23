/** Real nodemailer against a local fake SMTP server: where the connection dies decides fallback. */
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { resetMailTransportCacheForTests, sendSystemEmail } from '../src/modules/auth/mail.js';

vi.mock('nodemailer', async (importOriginal) => {
  const real = (await importOriginal<typeof import('nodemailer')>()).default;
  return {
    default: {
      // The fake server speaks plain SMTP only.
      createTransport: (options: object) =>
        real.createTransport({ ...options, requireTLS: false, ignoreTLS: true }),
    },
  };
});
vi.mock('../src/config/prisma.js', () => ({ getPrismaClient: () => null }));

let server: Server;
let backup: Server;
let dropAt: 'MAIL' | 'BODY' = 'MAIL';
let backupDeliveries = 0;

function fakeSmtp(onBody: (socket: Socket) => void, drop: () => 'MAIL' | 'BODY' | null) {
  return createServer((socket) => {
    let inBody = false;
    socket.on('error', () => {});
    socket.write('220 fake\r\n');
    socket.on('data', (chunk) => {
      const line = chunk.toString();
      if (inBody) {
        if (line.includes('\r\n.\r\n')) onBody(socket);
        return;
      }
      if (line.startsWith('MAIL') && drop() === 'MAIL') return void socket.destroy();
      if (line.startsWith('DATA')) {
        inBody = true;
        return void socket.write('354 go\r\n');
      }
      socket.write('250 ok\r\n');
    });
  });
}

const listen = (s: Server) =>
  new Promise<number>((resolve) =>
    s.listen(0, '127.0.0.1', () => resolve((s.address() as AddressInfo).port)),
  );

beforeAll(async () => {
  server = fakeSmtp(
    (socket) => socket.destroy(),
    () => dropAt,
  );
  backup = fakeSmtp(
    (socket) => {
      backupDeliveries += 1;
      socket.write('250 accepted\r\n');
    },
    () => null,
  );
  Object.assign(env, {
    BREVO_API_KEY: '',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: await listen(server),
    SMTP_FROM: 'primary@jobpilot.invalid',
    SMTP_BACKUP_HOST: '127.0.0.1',
    SMTP_BACKUP_PORT: await listen(backup),
    SMTP_BACKUP_FROM: 'backup@jobpilot.invalid',
    SMTP_USER: '',
    SMTP_BACKUP_USER: '',
  });
});

afterAll(() => {
  server.close();
  backup.close();
});

beforeEach(() => {
  resetMailTransportCacheForTests();
  backupDeliveries = 0;
});

describe('SMTP connection lost', () => {
  const mail = { to: 'a@example.org', subject: 'S', text: 'B' };

  it('before the message body: the backup sends it', async () => {
    dropAt = 'MAIL';
    await expect(sendSystemEmail(mail)).resolves.toEqual({ delivered: true, recipients: 1 });
    expect(backupDeliveries).toBe(1);
  });

  it('after the message body: no second send', async () => {
    dropAt = 'BODY';
    await expect(sendSystemEmail(mail)).resolves.toEqual({
      delivered: true,
      recipients: 1,
      ambiguous: true,
    });
    expect(backupDeliveries).toBe(0);
  });
});
