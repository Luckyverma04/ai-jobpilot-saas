/**
 * Undoes redaction for resume extraction using only the user's own original text, so that
 * identifiers never leave the server yet nothing is lost or wrongly rejected.
 */
import type { ParsedResumeContent } from '@jobpilot/shared';
import { extractContacts, PLACEHOLDER_PATTERNS } from './minimize.js';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const TOKEN = /(\[email\]|\[phone\]|\[link\]|\[pin\]|\[id\]|\bthe candidate\b)/gi;

/** Finds the original wording of a redacted value, or removes what cannot be recovered. */
function original(value: string, text: string, names: string[]): string {
  if (!value.match(TOKEN) || text.toLowerCase().includes(value.toLowerCase())) return value;
  const nameParts = names
    .flatMap((n) => n.split(/\s+/))
    .filter((p) => p.length >= 3)
    .map(escape);
  const candidate = nameParts.length
    ? `(?:${nameParts.join('|')})(?:[ \\t]+(?:${nameParts.join('|')}))*`
    : '(?!)';
  const pattern = value
    .split(TOKEN)
    .map((part, i) => {
      if (i % 2 === 0) return escape(part).replace(/\s+/g, '\\s+');
      const token = part.toLowerCase();
      return token === 'the candidate'
        ? candidate
        : `(?:${PLACEHOLDER_PATTERNS[token as keyof typeof PLACEHOLDER_PATTERNS]})`;
    })
    .join('');
  const found = text.match(new RegExp(pattern, 'iu'))?.[0];
  return found ?? value.replace(TOKEN, '').replace(/\s+/g, ' ').trim();
}

function walk(value: unknown, text: string, names: string[]): unknown {
  if (typeof value === 'string') {
    const restored = original(value, text, names);
    // Stripped leftovers that are no longer quoted from the resume are dropped.
    if (restored !== value && !text.toLowerCase().includes(restored.toLowerCase())) return null;
    return restored || null;
  }
  if (Array.isArray(value))
    return value.map((v) => walk(v, text, names)).filter((v) => v !== null);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, text, names)]));
  return value;
}

const REQUIRED = {
  skills: ['name'],
  experience: ['company', 'title'],
  education: ['institution'],
  projects: ['name'],
  certifications: ['name'],
} as const;

/**
 * Restores redacted wording in the model's extraction, then takes the contact fields from a
 * local, deterministic reading of the original text.
 */
export function restoreResume(input: unknown, text: string, names: string[]): unknown {
  if (!input || typeof input !== 'object') return input;
  let output = { ...(input as Record<string, unknown>) };
  // Output without placeholders goes to the evidence check exactly as the model wrote it.
  if (JSON.stringify(input).match(TOKEN)) {
    output = walk(input, text, names) as Record<string, unknown>;
    for (const [section, keys] of Object.entries(REQUIRED)) {
      const rows = output[section];
      if (Array.isArray(rows))
        output[section] = rows.filter((row: Record<string, unknown>) => keys.every((k) => row?.[k]));
    }
  }
  const basics = { ...((output.basics ?? {}) as ParsedResumeContent['basics']) };
  const local = extractContacts(text, names);
  for (const key of ['email', 'phone', 'linkedinUrl', 'githubUrl'] as const)
    if (local[key]) basics[key] = local[key];
  // The name guess is weaker than the model's own quote, so it only fills a missing one.
  const quoted = basics.fullName;
  if (local.fullName && !(quoted && text.toLowerCase().includes(quoted.toLowerCase())))
    basics.fullName = local.fullName;
  if (basics.portfolioUrl === null && local.portfolioUrl && /\[link\]/i.test(JSON.stringify(input)))
    basics.portfolioUrl = local.portfolioUrl;
  return { ...output, basics };
}
