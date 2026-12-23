/**
 * Defence in depth: strips direct identifiers from anything sent to an AI provider or
 * written to diagnostics. It never changes a payload's data class. Redacted resume
 * content is still PERSONAL.
 */
import type { Messages } from './provider.js';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
// Stops at whitespace, quotes, brackets and backslashes so escaped newlines survive.
const URL_LIKE =
  /(?:\bhttps?:\/\/|\bwww\.|\b(?:[a-z]{2,3}\.)?linkedin\.com\/|\bgithub\.com\/)[^\s"'<>()[\]{}\\|]*[^\s"'<>()[\]{}\\|.,;:!?]/gi;
const PAN = /(?<![A-Za-z0-9])[A-Z]{5}[0-9]{4}[A-Z](?![A-Za-z0-9])/gi;
const AADHAAR = /(?<![\w.,])(\d{4})([ -]?)(\d{4})\2(\d{4})(?![\w]|[.,]\d)/g;
const NOT_MONEY = String.raw`(?<!(?:[₹$€£]|\brs\.?|\binr|\busd)\s?)`;
const PHONES = [
  // International with a leading +, with or without separators.
  /\+\d{1,3}(?:[ .()-]{0,2}\d){7,12}(?!\d)/g,
  // North American style 3-3-4.
  /(?<![\w.,])\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?![\w]|[.,]\d)/g,
  // Indian mobile, optionally prefixed, optionally split 5-5.
  new RegExp(
    NOT_MONEY + String.raw`(?<![\w.,])(?:0|91[ -]?)?[6-9]\d{4}[ -]\d{5}(?![\w]|[.,]\d)`,
    'gi',
  ),
  // Indian landline with STD code.
  /(?<![\w.,])0\d{2,4}[ -]\d{6,8}(?![\w]|[.,]\d)/g,
  // Bare ten digits (round figures are amounts, not phone numbers).
  new RegExp(
    NOT_MONEY + String.raw`(?<![\w.,])(?:91|0)?(?!\d{5}00000)\d{10}(?![\w]|[.,]\d)`,
    'gi',
  ),
];
// Six standalone digits. Round thousands and amounts next to money words are left alone.
const PIN = new RegExp(
  String.raw`(?<!(?:[₹$€£]|\brs\.?|\binr|\busd|\bctc|\bsalary|\bstipend)\s?(?:of\s|is\s|:\s?|-\s?)?)` +
    String.raw`(?<![\w.,])(?![1-9]\d{2}000)[1-9]\d{2} ?\d{3}(?![\w]|[.,]\d)` +
    String.raw`(?!\s?(?:%|\+|/|lpa\b|inr\b|usd\b|per\b|p\.?a\b|users?\b|requests?\b|records?\b|rows?\b|lines?\b))`,
  'gi',
);
const isYear = (v: string) => /^(?:19|20)\d{2}$/.test(v);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `fullName` may hold several known names, one per line. */
function redactName(value: string, fullName: string): string {
  const names = fullName.split('\n').map((n) => n.trim().split(/\s+/).filter(Boolean));
  const parts = names.flat();
  const candidates = [
    ...names.filter((n) => n.length > 1).map((n) => n.map(escape).join(String.raw`\s+`)),
    ...parts
      .map((p) => p.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
      .filter((p) => p.length >= 3)
      .map(escape),
  ];
  return candidates.reduce(
    (text, pattern) =>
      text.replace(
        new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${pattern})(?![\p{L}\p{N}])`, 'giu'),
        'the candidate',
      ),
    value,
  );
}

export function minimizeText(value: string, context: { fullName?: string | null } = {}): string {
  // Record identifiers are not personal data and must survive (citations rely on them).
  const ids: string[] = [];
  let text = value.replace(UUID, (id) => `\u0000${ids.push(id) - 1}\u0000`);
  text = text
    .replace(EMAIL, '[email]')
    .replace(URL_LIKE, '[link]')
    .replace(PAN, '[id]')
    .replace(AADHAAR, (match, a: string, _sep: string, b: string, c: string) =>
      isYear(a) && isYear(b) && isYear(c) ? match : '[id]',
    );
  for (const phone of PHONES) text = text.replace(phone, '[phone]');
  text = text.replace(PIN, '[pin]');
  if (context.fullName) text = redactName(text, context.fullName);
  return text.replace(/\u0000(\d+)\u0000/g, (_, i: string) => ids[Number(i)]!);
}

/** JSON payloads are minimized value by value so keys and numbers stay intact. */
function minimizeContent(content: string, context: { fullName?: string | null }): string {
  if (/^\s*[[{]/.test(content)) {
    try {
      return JSON.stringify(JSON.parse(content), (_, v: unknown) =>
        typeof v === 'string' ? minimizeText(v, context) : v,
      );
    } catch {
      /* Not JSON: treat as plain text below. */
    }
  }
  return minimizeText(content, context);
}

export function minimizeMessages(
  messages: Messages,
  context: { fullName?: string | null } = {},
): Messages {
  return messages.map((m) => ({
    role: m.role,
    // Name redaction skips our own instructions so ordinary words are never rewritten there.
    content: minimizeContent(m.content, m.role === 'system' ? {} : context),
  }));
}

/** What each placeholder may stand for when restoring from the user's own text. */
export const PLACEHOLDER_PATTERNS = {
  '[email]': EMAIL.source,
  '[link]': URL_LIKE.source,
  '[phone]': String.raw`\+?\(?\d[\d ().-]{6,18}\d`,
  '[pin]': String.raw`\d{3} ?\d{3}`,
  '[id]': String.raw`(?:[A-Z]{5}\d{4}[A-Z]|\d{4}[ -]?\d{4}[ -]?\d{4})`,
} as const;

const HEADINGS = /\b(resume|curriculum|vitae|profile|summary|objective|experience|skills)\b/i;

/** Contact details read locally and deterministically, exactly as written. */
export function extractContacts(text: string, names: string[] = []) {
  const email = text.match(new RegExp(EMAIL.source, 'u'))?.[0];
  const links = text.match(new RegExp(URL_LIKE.source, 'gi')) ?? [];
  const phone = PHONES.map((p) => new RegExp(p.source, p.flags.replace('g', '')).exec(text))
    .filter((m): m is RegExpExecArray => !!m)
    .sort((a, b) => a.index - b.index || b[0].length - a[0].length)[0]?.[0];
  const known = names
    .filter((n) => n.trim())
    .map((n) =>
      text.match(new RegExp(n.trim().split(/\s+/).map(escape).join(String.raw`[ \t]+`), 'i'))?.[0],
    )
    .find(Boolean);
  const header = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  const fullName =
    known ??
    (header && /^\p{Lu}[\p{L}.'-]*(?: \p{Lu}[\p{L}.'-]*){1,3}$/u.test(header) && !HEADINGS.test(header)
      ? header
      : undefined);
  const linkedinUrl = links.find((l) => /linkedin\.com\//i.test(l));
  const githubUrl = links.find((l) => /github\.com\/[^/]+\/?$/i.test(l));
  return {
    fullName,
    email,
    phone,
    linkedinUrl,
    githubUrl,
    portfolioUrl: links.find((l) => !/linkedin\.com|github\.com/i.test(l)),
  };
}

/** Diagnostics text: identifiers removed and bounded. */
export function safeErrorText(value: string, max = 300): string {
  return minimizeText(value.slice(0, 2000)).slice(0, max);
}
