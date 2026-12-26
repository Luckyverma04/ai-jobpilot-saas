import multer from 'multer';
import type { RequestHandler } from 'express';
import mammoth from 'mammoth';
import yauzl from 'yauzl';
import { resumeMime, ResumeFileType } from '@jobpilot/shared';
import { env } from '../../config/env.js';
import { AppError } from '../../utils/AppError.js';
import { replaceChars, isNonTextControl, isUnsafeInUploadName } from '../../utils/controlChars.js';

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
async function inspectArchive(buffer: Buffer, flags: string[]) {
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
        if (entry.fileName.startsWith('word/media/') && !flags.includes('images'))
          flags.push('images');
        if (entry.fileName === 'word/document.xml' && entry.uncompressedSize <= 4 * 1024 * 1024) {
          zip.openReadStream(entry, (error, stream) => {
            if (error || !stream) {
              zip.close();
              reject(invalid());
              return;
            }
            let xml = '';
            stream.setEncoding('utf8');
            stream.on('data', (part) => {
              xml += part;
            });
            stream.on('error', () => {
              zip.close();
              reject(invalid());
            });
            stream.on('end', () => {
              if (/<w:tbl\b/.test(xml)) flags.push('tables');
              if (/<w:cols\b[^>]*w:num=["'](?:[2-9]|\d{2,})["']/.test(xml)) flags.push('columns');
              zip.readEntry();
            });
          });
          return;
        }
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
  const layoutFlags: string[] = [];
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
      await inspectArchive(file.buffer, layoutFlags);
      raw = (await mammoth.extractRawText({ buffer: file.buffer })).value;
    }
  } catch {
    throw invalid('File is corrupt, encrypted or unreadable. Upload another PDF or DOCX.');
  }
  if (fileType === 'PDF' && /\/Subtype\s*\/Image\b/.test(file.buffer.toString('latin1')))
    layoutFlags.push('images');
  if (/\S\t+\S.*\t+\S/.test(raw)) layoutFlags.push('tables');
  if ((raw.match(/\S {4,}\S/g) ?? []).length >= 3) layoutFlags.push('columns');
  const extractedText = replaceChars(raw.replace(/\r\n?/g, '\n'), ' ', isNonTextControl)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!extractedText) throw invalid('No text found. Scanned images need OCR before uploading.');
  if (extractedText.length > 100000) throw invalid('Resume exceeds 100,000 text characters');
  return {
    originalFileName: replaceChars(file.originalname, '_', isUnsafeInUploadName).slice(-240),
    mimeType: file.mimetype,
    fileSizeBytes: file.buffer.length,
    fileType,
    extractedText,
    layoutFlags,
  };
}
