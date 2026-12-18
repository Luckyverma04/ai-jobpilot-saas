import multer from 'multer';
import type { RequestHandler } from 'express';
import mammoth from 'mammoth';
import yauzl from 'yauzl';
import { resumeMime, ResumeFileType } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';

const invalid = (msg = 'Use a valid, readable PDF or DOCX file') =>
  new AppError(400, 'INVALID_RESUME', msg);
const handler = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 1,
    fields: 3,
    fieldSize: 1024,
    parts: 5,
    fileSize: env.MAX_RESUME_SIZE_MB * 1024 * 1024,
  },
}).single('file');
export const upload: RequestHandler = (req, res, next) =>
  handler(req, res, (error: unknown) => {
    if (error || !req.file)
      return next(invalid('Upload one PDF or DOCX up to ' + env.MAX_RESUME_SIZE_MB + ' MB'));
    next();
  });
export function validateFile(
  file: Pick<Express.Multer.File, 'originalname' | 'mimetype' | 'buffer'>,
) {
  const name = file.originalname.toLowerCase();
  if (
    name.endsWith('.pdf') &&
    file.mimetype === resumeMime.PDF &&
    file.buffer.subarray(0, 5).toString() === '%PDF-'
  )
    return ResumeFileType.PDF;
  if (
    name.endsWith('.docx') &&
    file.mimetype === resumeMime.DOCX &&
    file.buffer.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))
  )
    return ResumeFileType.DOCX;
  throw invalid();
}
async function inspectArchive(buffer: Buffer) {
  await new Promise<void>((resolve, reject) =>
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(invalid());
      let total = 0;
      const names = new Set<string>();
      zip.on('error', () => reject(invalid()));
      zip.on('entry', (entry: yauzl.Entry) => {
        total += entry.uncompressedSize;
        if (
          total > 32 * 1024 * 1024 ||
          names.size >= 1024 ||
          names.has(entry.fileName) ||
          entry.isEncrypted() ||
          /vbaProject\.bin$/i.test(entry.fileName)
        ) {
          zip.close();
          reject(invalid());
          return;
        }
        names.add(entry.fileName);
        zip.readEntry();
      });
      zip.on('end', () =>
        names.has('word/document.xml') && names.has('[Content_Types].xml')
          ? resolve()
          : reject(invalid()),
      );
      zip.readEntry();
    }),
  );
}
export async function extract(file: Express.Multer.File | undefined) {
  if (!file) throw invalid();
  const fileType = validateFile(file);
  let raw: string;
  try {
    if (fileType === 'PDF') {
      if (!file.buffer.subarray(-2048).includes('%%EOF')) throw invalid();
      const { PDFParse } = await import('pdf-parse');
      const pdf = new PDFParse({ data: new Uint8Array(file.buffer) });
      try {
        raw = (await pdf.getText({ pageJoiner: '' })).text;
      } finally {
        await pdf.destroy();
      }
    } else {
      await inspectArchive(file.buffer);
      raw = (await mammoth.extractRawText({ buffer: file.buffer })).value;
    }
  } catch {
    throw invalid('File is corrupt, encrypted or unreadable. Upload another PDF or DOCX.');
  }
  const extractedText = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!extractedText) throw invalid('No text found. Scanned images need OCR before uploading.');
  if (extractedText.length > 100000) throw invalid('Resume exceeds 100,000 text characters');
  return {
    originalFileName: file.originalname.replace(/[\x00-\x1f/\\]/g, '_').slice(-240),
    mimeType: file.mimetype,
    fileSizeBytes: file.buffer.length,
    fileType,
    extractedText,
  };
}
