/** RFC 6238 time-based one-time passwords (SHA-1, 6 digits, 30 s) and RFC 4648 base32. */
import { createHmac, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;

export function base32Encode(data: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of data) {
    value = ((value << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text.toUpperCase().replace(/=+$/, '')) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error('Invalid base32 text');
    value = ((value << 5) | index) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 4226 HOTP with dynamic truncation. */
export function hotp(secret: Buffer, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', secret).update(message).digest();
  const offset = digest[digest.length - 1]! & 15;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

export const totpStep = (at = Date.now()) => Math.floor(at / 1000 / TOTP_STEP_SECONDS);

/**
 * The time step the code belongs to, within one step either side of now, or null. A step at or
 * before `lastStep` has been used and is refused.
 */
export function matchTotp(
  secret: Buffer,
  code: string,
  lastStep: number | null = null,
  at = Date.now(),
): number | null {
  const given = Buffer.from(code);
  if (given.length !== TOTP_DIGITS) return null;
  const now = totpStep(at);
  let matched: number | null = null;
  // Every step is compared, so the time taken does not say which one matched.
  for (const step of [now - 1, now, now + 1]) {
    const equal = timingSafeEqual(given, Buffer.from(hotp(secret, step)));
    if (equal && (lastStep === null || step > lastStep)) matched ??= step;
  }
  return matched;
}
