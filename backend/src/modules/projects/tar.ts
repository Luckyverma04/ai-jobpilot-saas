/**
 * Minimal read-only tar reader (ustar, pax, GNU long names). It never writes to disk and never
 * follows links: only regular files are yielded, and every path is validated.
 */
export class TarError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TarError';
  }
}

export interface TarFile {
  /** Normalised path with the archive's top-level folder removed. */
  path: string;
  size: number;
  /** View into the source buffer; not copied. */
  data: Buffer;
}

const BLOCK = 512;
const MAX_ENTRIES = 100_000;
const text = (buf: Buffer, start: number, length: number) => {
  const slice = buf.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
};

function octal(buf: Buffer, start: number, length: number): number {
  if (buf[start]! & 0x80) throw new TarError('Unsupported tar size encoding');
  const raw = text(buf, start, length).trim();
  if (!/^[0-7]*$/.test(raw)) throw new TarError('Invalid tar number');
  return raw ? parseInt(raw, 8) : 0;
}

function checksumOk(header: Buffer): boolean {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : header[i]!;
  return sum === octal(header, 148, 8);
}

function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let pos = 0;
  while (pos < data.length) {
    const space = data.indexOf(0x20, pos);
    if (space === -1) break;
    const length = Number(data.subarray(pos, space).toString('ascii'));
    if (!Number.isInteger(length) || length <= space - pos + 1 || pos + length > data.length) break;
    const record = data.subarray(space + 1, pos + length - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    pos += length;
  }
  return out;
}

/** Validates a path and strips the first (repository) folder. Returns null for the folder itself. */
export function normalizeArchivePath(raw: string): string | null {
  if (raw.includes('\0')) throw new TarError('Unsafe path in archive');
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || raw.includes('\\'))
    throw new TarError('Unsafe path in archive');
  const parts = raw.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.includes('..')) throw new TarError('Unsafe path in archive');
  return parts.length > 1 ? parts.slice(1).join('/') : null;
}

export function* readTar(buf: Buffer): Generator<TarFile> {
  let offset = 0;
  let longName: string | null = null;
  let pax: Record<string, string> = {};
  let entries = 0;
  while (offset + BLOCK <= buf.length) {
    const header = buf.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) return;
    if (++entries > MAX_ENTRIES) throw new TarError('Too many archive entries');
    if (!checksumOk(header)) throw new TarError('Corrupt tar header');
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0x30);
    const dataStart = offset + BLOCK;
    if (dataStart + size > buf.length) throw new TarError('Truncated archive');
    const data = buf.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x') {
      pax = parsePax(data);
    } else if (type === 'L') {
      longName = text(data, 0, data.length);
    } else if (type === 'g' || type === 'K') {
      // Global pax headers and long link targets carry nothing we use.
    } else {
      const prefix = text(header, 345, 155);
      const base = text(header, 0, 100);
      const rawName = pax.path ?? longName ?? (prefix ? prefix + '/' + base : base);
      pax = {};
      longName = null;
      // Only regular files; directories, symlinks, hard links and devices are skipped.
      if (type === '0') {
        const path = normalizeArchivePath(rawName);
        if (path) yield { path, size, data };
      }
    }
  }
}
