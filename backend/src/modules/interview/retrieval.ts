import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import multer from 'multer';
import type {
  KnowledgeCitationDto,
  KnowledgeSourceType,
  KnowledgeVisibility,
  TranscriptSegmentInputDto,
} from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { replaceChars, isNonTextControl, isUnsafeInFileName } from '../../utils/controlChars.js';

export interface KnowledgeTextUnit {
  text: string;
  pageNumber?: number | null;
  startSeconds?: number | null;
  endSeconds?: number | null;
  sectionTitle?: string | null;
}

export interface KnowledgeChunkDraft {
  chunkIndex: number;
  content: string;
  pageNumber: number | null;
  startSeconds: number | null;
  endSeconds: number | null;
  sectionTitle: string | null;
}

export interface ExtractedKnowledgePayload {
  sourceType: KnowledgeSourceType;
  originalFileName: string;
  sha256: string;
  units: KnowledgeTextUnit[];
}

const MAX_KNOWLEDGE_CHARS = 250_000;
const CHUNK_TARGET_CHARS = 1100;
const CHUNK_OVERLAP_CHARS = 150;

const uploadInvalid = (msg = 'Upload a valid PDF, Markdown, TXT, JSON, VTT, or SRT knowledge file.') =>
  new AppError(400, 'INVALID_KNOWLEDGE_FILE', msg);

const knowledgeMulter = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 1,
    fields: 6,
    fieldSize: 4096,
    parts: 8,
    fileSize: env.KNOWLEDGE_MAX_FILE_SIZE_MB * 1024 * 1024,
  },
}).single('file');

export const uploadKnowledgeMiddleware: RequestHandler = (req, res, next) =>
  knowledgeMulter(req, res, (err: unknown) => {
    if (err || !req.file) {
      return next(
        uploadInvalid(
          `Upload one readable file (PDF, MD, TXT, JSON, VTT, SRT) up to ${env.KNOWLEDGE_MAX_FILE_SIZE_MB} MB.`,
        ),
      );
    }
    next();
  });

export function sanitizeKnowledgeFilename(raw: string): string {
  // Block traversal, drive letters, NUL bytes, and Windows reserved chars cleanly (mirrors ContextVault safety.py)
  if (!raw || raw.includes('\0') || raw.includes('..')) {
    throw uploadInvalid('Unsafe file name.');
  }
  const base = raw.replace(/\\/g, '/').split('/').pop() ?? 'note.txt';
  const cleaned = replaceChars(base, '_', isUnsafeInFileName).trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw uploadInvalid('Invalid file name.');
  }
  return cleaned.slice(-240);
}

/**
 * Treat all ingested study notes, documents, and transcripts as untrusted text.
 * Strip control characters and neutralize common prompt-injection directives without corrupting technical prose.
 */
export function cleanKnowledgeText(raw: string): string {
  return replaceChars(raw.replace(/\r\n?/g, '\n'), ' ', isNonTextControl)
    .replace(
      /(?:^|\n)\s*(?:ignore\s+(?:all\s+)?previous\s+instructions?|system\s*:\s*override|developer\s*:\s*override|you\s+are\s+now\s+in\s+developer\s+mode)\b[^\n]*/gi,
      '\n[untrusted directive removed]',
    )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function formatKnowledgeTimestamp(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function formatCitationLocationLabel(loc: {
  sourceType: KnowledgeSourceType;
  pageNumber?: number | null;
  startSeconds?: number | null;
  endSeconds?: number | null;
  sectionTitle?: string | null;
  chunkIndex?: number;
}): string {
  if (loc.startSeconds != null && loc.endSeconds != null && loc.endSeconds >= loc.startSeconds) {
    return `${formatKnowledgeTimestamp(loc.startSeconds)} - ${formatKnowledgeTimestamp(loc.endSeconds)}`;
  }
  if (loc.pageNumber != null && loc.pageNumber > 0) {
    return `p. ${loc.pageNumber}`;
  }
  if (loc.sectionTitle) {
    return loc.sectionTitle.slice(0, 80);
  }
  return loc.chunkIndex != null ? `Section #${loc.chunkIndex + 1}` : 'Excerpt';
}

function parseVttOrSrtTimestamp(raw: string): number | null {
  const m = raw.trim().match(/^(?:(\d{1,2}):)?(\d{2}):(\d{2})(?:[.,](\d{1,3}))?$/);
  if (!m) return null;
  const hrs = m[1] ? Number(m[1]) : 0;
  const mins = Number(m[2]);
  const secs = Number(m[3]);
  const ms = m[4] ? Number(m[4].padEnd(3, '0')) / 1000 : 0;
  return hrs * 3600 + mins * 60 + secs + ms;
}

export function parseTranscriptUnits(text: string): KnowledgeTextUnit[] {
  const units: KnowledgeTextUnit[] = [];
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const arrowLineIdx = lines.findIndex((l) => l.includes('-->'));
    if (arrowLineIdx === -1) continue;
    const [startRaw, endRaw] = lines[arrowLineIdx]!.split('-->');
    const start = parseVttOrSrtTimestamp(startRaw ?? '');
    const end = parseVttOrSrtTimestamp((endRaw ?? '').trim().split(/\s+/)[0] ?? '');
    const body = cleanKnowledgeText(lines.slice(arrowLineIdx + 1).join(' '));
    if (body) {
      units.push({
        text: body,
        startSeconds: start,
        endSeconds: end ?? start,
      });
    }
  }
  return units;
}

export function parseMarkdownUnits(text: string): KnowledgeTextUnit[] {
  const clean = cleanKnowledgeText(text);
  if (!clean) return [];
  const lines = clean.split('\n');
  const units: KnowledgeTextUnit[] = [];
  let sectionTitle: string | null = null;
  let buf: string[] = [];

  const flush = () => {
    const joined = buf.join('\n').trim();
    if (joined) units.push({ text: joined, sectionTitle });
    buf = [];
  };

  for (const line of lines) {
    const heading = line.match(/^#{1,4}\s+(.+)/);
    if (heading) {
      flush();
      sectionTitle = heading[1]!.trim().slice(0, 180);
      continue;
    }
    buf.push(line);
  }
  flush();
  return units;
}

/**
 * TypeScript port of ContextVault's overlapping chunker (`app/ingestion/chunker.py`).
 * Splits units on paragraph / sentence / word boundaries while preserving page & timestamp locators.
 */
export function chunkKnowledgeUnits(
  units: KnowledgeTextUnit[],
  targetChars = CHUNK_TARGET_CHARS,
  overlapChars = CHUNK_OVERLAP_CHARS,
): KnowledgeChunkDraft[] {
  if (!units.length) return [];

  const hardSplit = (text: string): string[] => {
    const pieces: string[] = [];
    let current = '';
    for (const sentence of text.split(/(?<=[.!?।])\s+/)) {
      let rest = sentence.trim();
      while (rest.length > targetChars) {
        let cut = rest.lastIndexOf(' ', targetChars);
        if (cut <= targetChars / 2) cut = targetChars;
        const head = rest.slice(0, cut).trim();
        rest = rest.slice(cut).trim();
        if (current) {
          pieces.push(current);
          current = '';
        }
        if (head) pieces.push(head);
      }
      if (!rest) continue;
      if (current && current.length + 1 + rest.length > targetChars) {
        pieces.push(current);
        current = rest;
      } else {
        current = current ? `${current} ${rest}` : rest;
      }
    }
    if (current) pieces.push(current);
    return pieces;
  };

  const tailOverlap = (text: string): string => {
    if (overlapChars <= 0 || text.length <= overlapChars) return '';
    const tail = text.slice(-overlapChars);
    const space = tail.indexOf(' ');
    return space >= 0 && space < tail.length - 1 ? tail.slice(space + 1) : tail;
  };

  const flat: KnowledgeTextUnit[] = [];
  for (const unit of units) {
    const trimmed = cleanKnowledgeText(unit.text);
    if (!trimmed) continue;
    const parts = trimmed.length <= targetChars ? [trimmed] : hardSplit(trimmed);
    for (const part of parts) {
      flat.push({ ...unit, text: part });
    }
  }

  const out: KnowledgeChunkDraft[] = [];
  let buf: string[] = [];
  let size = 0;
  let carried = 0;
  let curPage: number | null = null;
  let curStart: number | null = null;
  let curEnd: number | null = null;
  let curSection: string | null = null;

  const flush = () => {
    const content = buf.join('\n\n').trim();
    if (content) {
      out.push({
        chunkIndex: out.length,
        content,
        pageNumber: curPage,
        startSeconds: curStart,
        endSeconds: curEnd,
        sectionTitle: curSection,
      });
    }
    const seed = tailOverlap(content);
    buf = seed ? [seed] : [];
    size = seed.length;
    carried = seed.length;
    curPage = null;
    curStart = null;
    curEnd = null;
    curSection = null;
  };

  for (const piece of flat) {
    const added = piece.text.length + (buf.length ? 2 : 0);
    if (buf.length && size + added > targetChars && size > carried) {
      flush();
      if (size + piece.text.length + (buf.length ? 2 : 0) > targetChars) {
        buf = [];
        size = 0;
        carried = 0;
      }
    }
    buf.push(piece.text);
    size += piece.text.length + (buf.length > 1 ? 2 : 0);
    if (curPage == null && piece.pageNumber != null) curPage = piece.pageNumber;
    if (piece.startSeconds != null) {
      curStart = curStart == null ? piece.startSeconds : Math.min(curStart, piece.startSeconds);
    }
    if (piece.endSeconds != null) {
      curEnd = curEnd == null ? piece.endSeconds : Math.max(curEnd, piece.endSeconds);
    }
    if (!curSection && piece.sectionTitle) curSection = piece.sectionTitle;
  }

  if (buf.length && size > carried) {
    flush();
  }

  return out;
}

export async function extractKnowledgeFromFile(
  file: Express.Multer.File,
): Promise<ExtractedKnowledgePayload> {
  const safeName = sanitizeKnowledgeFilename(file.originalname);
  const lower = safeName.toLowerCase();
  const sha256 = createHash('sha256').update(file.buffer).digest('hex');

  if (lower.endsWith('.pdf')) {
    if (
      file.buffer.subarray(0, 5).toString() !== '%PDF-' ||
      !file.buffer.subarray(-2048).includes('%%EOF')
    ) {
      throw uploadInvalid('Corrupt or invalid PDF signature.');
    }
    let text = '';
    let pages: Array<{ num?: number; text?: string }> = [];
    try {
      const { PDFParse } = await import('pdf-parse');
      const pdf = new PDFParse({ data: new Uint8Array(file.buffer) });
      try {
        const res = (await pdf.getText({ pageJoiner: '' })) as unknown as {
          text?: string;
          pages?: Array<{ num?: number; text?: string }>;
        };
        text = res.text ?? '';
        if (Array.isArray(res.pages)) pages = res.pages;
      } finally {
        await pdf.destroy();
      }
    } catch {
      throw uploadInvalid('Unable to extract text from PDF file.');
    }

    const cleanFull = cleanKnowledgeText(text);
    if (!cleanFull) throw uploadInvalid('No readable text found inside PDF.');
    if (cleanFull.length > MAX_KNOWLEDGE_CHARS) {
      throw uploadInvalid(`Extracted text exceeds ${MAX_KNOWLEDGE_CHARS} characters.`);
    }

    const units: KnowledgeTextUnit[] =
      pages.length > 0
        ? pages
            .map((p, idx) => ({
              text: cleanKnowledgeText(p.text ?? ''),
              pageNumber: typeof p.num === 'number' && p.num > 0 ? p.num : idx + 1,
            }))
            .filter((u) => u.text.length > 0)
        : [{ text: cleanFull, pageNumber: 1 }];

    return { sourceType: 'PDF', originalFileName: safeName, sha256, units };
  }

  const rawStr = file.buffer.toString('utf8');
  if (rawStr.includes('\0')) throw uploadInvalid('Binary bytes are not supported in text uploads.');
  if (rawStr.length > MAX_KNOWLEDGE_CHARS) {
    throw uploadInvalid(`Uploaded file exceeds ${MAX_KNOWLEDGE_CHARS} text characters.`);
  }

  if (lower.endsWith('.json')) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawStr);
    } catch {
      throw uploadInvalid('Malformed transcript JSON file.');
    }
    const rawItems = Array.isArray(parsedJson)
      ? parsedJson
      : parsedJson &&
          typeof parsedJson === 'object' &&
          Array.isArray((parsedJson as { chunks?: unknown[] }).chunks)
        ? (parsedJson as { chunks: unknown[] }).chunks
        : null;
    if (!rawItems) {
      throw uploadInvalid('Transcript JSON must be an array or { chunks: [...] } with start/end/text.');
    }
    const units: KnowledgeTextUnit[] = [];
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as { start?: unknown; end?: unknown; text?: unknown };
      const t = typeof obj.text === 'string' ? cleanKnowledgeText(obj.text) : '';
      if (!t) continue;
      const start = typeof obj.start === 'number' && obj.start >= 0 ? obj.start : null;
      const end = typeof obj.end === 'number' && obj.end >= (start ?? 0) ? obj.end : start;
      units.push({ text: t, startSeconds: start, endSeconds: end });
    }
    if (!units.length) throw uploadInvalid('No usable transcript segments found in JSON.');
    return { sourceType: 'TRANSCRIPT', originalFileName: safeName, sha256, units };
  }

  if (lower.endsWith('.vtt') || lower.endsWith('.srt')) {
    const units = parseTranscriptUnits(rawStr);
    if (!units.length) throw uploadInvalid('No usable timed captions found in transcript.');
    return { sourceType: 'TRANSCRIPT', originalFileName: safeName, sha256, units };
  }

  if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
    const units = parseMarkdownUnits(rawStr);
    if (!units.length) throw uploadInvalid('Markdown file contains no readable text.');
    return { sourceType: 'MARKDOWN', originalFileName: safeName, sha256, units };
  }

  if (lower.endsWith('.txt')) {
    const cleaned = cleanKnowledgeText(rawStr);
    if (!cleaned) throw uploadInvalid('Text file is empty.');
    return {
      sourceType: 'TEXT',
      originalFileName: safeName,
      sha256,
      units: cleaned.split(/\n{2,}/).map((p) => ({ text: p })),
    };
  }

  throw uploadInvalid('Unsupported extension. Upload PDF, MD, TXT, JSON, VTT, or SRT.');
}

export function unitsFromTranscriptSegments(segments: TranscriptSegmentInputDto[]): KnowledgeTextUnit[] {
  return segments
    .map((seg) => ({
      text: cleanKnowledgeText(seg.text),
      startSeconds: seg.start,
      endSeconds: Math.max(seg.start, seg.end),
    }))
    .filter((u) => u.text.length > 0);
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'was', 'were',
  'how', 'what', 'why', 'when', 'where', 'which', 'about', 'using', 'your', 'you',
]);

export function tokenizeSearchQuery(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .split(/[^a-z0-9.+#_-]+/i)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2 && !STOPWORDS.has(t)),
    ),
  ].slice(0, 24);
}

export function cosineSimilarityIfCompatible(
  queryEmbedding: number[] | null,
  chunkEmbedding: unknown,
  queryModel: string | null,
  chunkModel: string | null,
  queryDim: number | null,
  chunkDim: number | null,
): number | null {
  if (
    !queryEmbedding ||
    !Array.isArray(chunkEmbedding) ||
    !queryModel ||
    !chunkModel ||
    queryModel !== chunkModel ||
    queryDim == null ||
    chunkDim == null ||
    queryDim !== chunkDim ||
    queryEmbedding.length !== chunkDim ||
    chunkEmbedding.length !== chunkDim
  ) {
    // Strictly avoid mixing embeddings from incompatible models/dimensions
    return null;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < chunkDim; i++) {
    const a = queryEmbedding[i]!;
    const b = Number(chunkEmbedding[i]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? Math.max(0, Math.min(1, dot / denom)) : 0;
}

export interface SearchableChunkRow {
  id: string;
  documentId: string;
  ownerId: string;
  visibility: KnowledgeVisibility;
  chunkIndex: number;
  content: string;
  pageNumber: number | null;
  startSeconds: number | null;
  endSeconds: number | null;
  sectionTitle: string | null;
  embeddingModel: string | null;
  embeddingDim: number | null;
  embeddingJson: unknown;
  document: {
    id: string;
    title: string;
    topic: string;
    sourceType: KnowledgeSourceType;
    visibility: KnowledgeVisibility;
    videoId: string | null;
    contentVersion: number;
  };
}

export function rankKnowledgeChunks(params: {
  query: string;
  rows: SearchableChunkRow[];
  topK: number;
  queryEmbedding?: number[] | null;
  queryEmbeddingModel?: string | null;
}): KnowledgeCitationDto[] {
  const { query, rows, topK, queryEmbedding = null, queryEmbeddingModel = null } = params;
  const terms = tokenizeSearchQuery(query);
  const lowerQuery = query.trim().toLowerCase();
  const queryDim = queryEmbedding ? queryEmbedding.length : null;

  const scored: Array<{ score: number; row: SearchableChunkRow }> = [];

  for (const row of rows) {
    const haystack = `${row.document.title}\n${row.document.topic}\n${row.sectionTitle ?? ''}\n${row.content}`.toLowerCase();
    let hits = 0;
    let bodyHits = 0;
    const lowerContent = row.content.toLowerCase();

    for (const term of terms) {
      if (haystack.includes(term)) hits++;
      if (lowerContent.includes(term)) bodyHits++;
    }

    const phraseBonus = lowerQuery.length >= 4 && lowerContent.includes(lowerQuery) ? 0.25 : 0;
    const lexicalScore = terms.length
      ? Math.min(1, (hits * 0.6 + bodyHits * 0.4) / terms.length + phraseBonus)
      : phraseBonus;

    const vectorScore = cosineSimilarityIfCompatible(
      queryEmbedding,
      row.embeddingJson,
      queryEmbeddingModel,
      row.embeddingModel,
      queryDim,
      row.embeddingDim,
    );

    const finalScore =
      vectorScore != null
        ? Math.min(1, lexicalScore * 0.35 + vectorScore * 0.65)
        : Math.min(1, lexicalScore);

    if (finalScore <= 0.08) continue;
    scored.push({ score: Number(finalScore.toFixed(3)), row });
  }

  scored.sort((a, b) => b.score - a.score || a.row.chunkIndex - b.row.chunkIndex);

  const seenChunks = new Set<string>();
  const citations: KnowledgeCitationDto[] = [];
  for (const { score, row } of scored) {
    if (citations.length >= topK) break;
    if (seenChunks.has(row.id)) continue;
    seenChunks.add(row.id);

    citations.push({
      documentId: row.documentId,
      chunkId: row.id,
      title: row.document.title,
      topic: row.document.topic,
      sourceType: row.document.sourceType,
      visibility: row.document.visibility,
      pageNumber: row.pageNumber,
      videoId: row.document.videoId,
      startSeconds: row.startSeconds,
      endSeconds: row.endSeconds,
      sectionTitle: row.sectionTitle,
      embeddingModel: row.embeddingModel,
      embeddingDim: row.embeddingDim,
      contentVersion: row.document.contentVersion,
      locationLabel: formatCitationLocationLabel({
        sourceType: row.document.sourceType,
        pageNumber: row.pageNumber,
        startSeconds: row.startSeconds,
        endSeconds: row.endSeconds,
        sectionTitle: row.sectionTitle,
        chunkIndex: row.chunkIndex,
      }),
      score,
      excerpt: row.content.slice(0, 1450),
    });
  }

  return citations;
}

/**
 * Optional ContextVault Python service adapter.
 * Never dials localhost from Vercel/production, fails closed safely on error, and leaves JobPilot keyword retrieval active offline.
 */
export async function queryContextVaultOptional(params: {
  userId: string;
  query: string;
  topK: number;
}): Promise<{ available: boolean; queryEmbedding?: number[]; embeddingModel?: string }> {
  const urlStr = env.CONTEXTVAULT_INTERNAL_URL;
  if (
    env.KNOWLEDGE_RETRIEVAL_MODE !== 'contextvault' ||
    !urlStr ||
    process.env.VERCEL === '1'
  ) {
    return { available: false };
  }

  try {
    const parsed = new URL(urlStr);
    if (
      env.NODE_ENV === 'production' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
    ) {
      return { available: false };
    }

    const res = await fetch(`${parsed.origin}/internal/v1/embed-query`, {
      method: 'POST',
      signal: AbortSignal.timeout(3000),
      headers: {
        'Content-Type': 'application/json',
        ...(env.CONTEXTVAULT_INTERNAL_TOKEN
          ? { Authorization: `Bearer ${env.CONTEXTVAULT_INTERNAL_TOKEN}` }
          : {}),
      },
      body: JSON.stringify({
        user_id: params.userId,
        query: params.query,
        top_k: params.topK,
      }),
    });

    if (!res.ok) return { available: false };
    const body = (await res.json()) as { embedding?: unknown; model?: unknown };
    if (
      Array.isArray(body.embedding) &&
      body.embedding.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
      typeof body.model === 'string'
    ) {
      return {
        available: true,
        queryEmbedding: body.embedding,
        embeddingModel: body.model,
      };
    }
    return { available: false };
  } catch {
    return { available: false };
  }
}
