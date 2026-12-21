const REDACTED = '[REDACTED]';

// Replacements never change the number of lines, so line-based evidence stays accurate.
const blank = (match: string) => REDACTED + '\n'.repeat(match.split('\n').length - 1);

const PATTERNS: Array<[RegExp, string | ((match: string, ...groups: string[]) => string)]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, blank],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, REDACTED],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g, REDACTED],
  [/\bxox[baprs]-[A-Za-z0-9-]{8,}/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, REDACTED],
  [
    /((?:secret|password|passwd|token|api[_-]?key)[\w-]*['"]?\s*[:=]\s*)(['"])[^'"\n]{8,}\2/gi,
    (_m, head: string, quote: string) => head + quote + REDACTED + quote,
  ],
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const [pattern, replacement] of PATTERNS) {
    out = out.replace(pattern, replacement as never);
  }
  return out;
}

/** Keeps only variable names from an example env file, one per original line. */
export function envNamesOnly(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const name = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line)?.[1];
      return name ? name + '=' : '';
    })
    .join('\n');
}
