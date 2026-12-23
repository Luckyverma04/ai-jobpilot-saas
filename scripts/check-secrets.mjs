/**
 * Fails when a tracked file holds something shaped like a real credential. It reports the file,
 * line and kind, never the value. It reads the current files only, not the git history.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

// Lengths follow the real formats, so the short placeholders used in tests do not match.
const start = '(?<![A-Za-z0-9+/_-])';
const RULES = [
  // A header followed by key material; a header on its own appears in the redaction code.
  [
    'private key',
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:\r?\n|\\r|\\n|\s|[A-Za-z-]+: [^\n]*)*[A-Za-z0-9+/=]{40,}/g,
  ],
  ['AWS access key', new RegExp(start + '(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])', 'g')],
  ['Stripe live key', new RegExp(start + '(?:sk|rk)_live_[A-Za-z0-9]{20,}', 'g')],
  ['Slack token', new RegExp(start + 'xox[abeoprs]-[0-9]{9,}-[A-Za-z0-9-]{10,}', 'g')],
  ['GitHub token', new RegExp(start + '(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})', 'g')],
  ['Google API key', new RegExp(start + 'AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])', 'g')],
];

/** Exact values that are public and fake, each with the reason it may stay. */
const ALLOWED = new Map([
  ['AKIAIOSFODNN7EXAMPLE', "AWS's documented example key, used to test redaction"],
]);

const findings = [];
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 26 })
  .split('\0')
  .filter(Boolean);
for (const file of files) {
  const name = basename(file);
  if (/^\.env(\.|$)|\.env$/.test(name) && !name.endsWith('.example'))
    findings.push(file + ': environment file must not be committed');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    // Deleted but not yet staged, or a submodule directory.
    if (error.code === 'ENOENT' || error.code === 'EISDIR') continue;
    throw error;
  }
  for (const [kind, pattern] of RULES)
    for (const match of text.matchAll(pattern))
      if (!ALLOWED.has(match[0]))
        findings.push(file + ':' + text.slice(0, match.index).split('\n').length + ': ' + kind);
}

if (findings.length) {
  console.error('Possible secrets in tracked files:\n  ' + findings.join('\n  '));
  console.error('Remove the value and rotate it. A fake fixture should be shorter than a real one.');
  process.exit(1);
}
console.log('Secret scan passed: ' + files.length + ' tracked files.');
