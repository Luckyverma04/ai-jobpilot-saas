import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';

function parseEncryptionKey(raw: string | undefined): Buffer | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  if (!/^[A-Za-z0-9+/]{43}=?$/.test(trimmed)) return null;
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.length === 32) return decoded;
  return null;
}

export function isEncryptionConfigured(): boolean {
  return parseEncryptionKey(env.AI_CONFIG_ENCRYPTION_KEY) !== null;
}

export function encryptSecret(plaintext: string): string {
  const key = parseEncryptionKey(env.AI_CONFIG_ENCRYPTION_KEY);
  if (!key) {
    throw new AppError(
      503,
      'ENCRYPTION_UNCONFIGURED',
      'AI_CONFIG_ENCRYPTION_KEY must be configured on the server to store provider secrets in the database.',
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptSecret(payload: string): string {
  const key = parseEncryptionKey(env.AI_CONFIG_ENCRYPTION_KEY);
  if (!key) {
    throw new AppError(
      503,
      'ENCRYPTION_UNCONFIGURED',
      'AI_CONFIG_ENCRYPTION_KEY is not configured to decrypt stored credentials.',
    );
  }
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new AppError(500, 'INVALID_CIPHERTEXT', 'Stored credential format is invalid.');
  }
  if (!/^[a-f0-9]{24}$/i.test(parts[1]!) || !/^[a-f0-9]{32}$/i.test(parts[2]!) ||
      !/^(?:[a-f0-9]{2})+$/i.test(parts[3]!))
    throw new AppError(500, 'INVALID_CIPHERTEXT', 'Stored credential format is invalid.');
  const iv = Buffer.from(parts[1]!, 'hex');
  const tag = Buffer.from(parts[2]!, 'hex');
  const ciphertext = Buffer.from(parts[3]!, 'hex');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function maskSecret(secret: string): string {
  const clean = secret.trim();
  if (!clean) return '••••';
  if (clean.length <= 8) return '••••' + clean.slice(-2);
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

export function fingerprintSecret(secret: string): string {
  return createHash('sha256').update(secret.trim()).digest('hex').slice(0, 16);
}
