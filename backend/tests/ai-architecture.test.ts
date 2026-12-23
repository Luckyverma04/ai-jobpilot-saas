import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name).replaceAll('\\', '/')],
  );

// The provider module is the gate. The control centre only calls read-only model listings.
const ALLOWED = new Set(['src/modules/ai/provider.ts', 'src/modules/ai/controlCenter.ts']);
const DIRECT_AI = [
  /\binvokeProviderOnce\b/,
  /generativelanguage\.googleapis\.com/,
  /api\.openai\.com|new OpenAI\(|from ['"]openai['"]/,
  /api\.groq\.com/,
  /openrouter\.ai\/api/,
  /api\.mistral\.ai/,
  /api\.deepseek\.com/,
  /api\.together\.(xyz|ai)/,
  /api\.anthropic\.com/,
  /\/api\/(chat|generate)['"`]/,
];

it('routes every AI request through the gated provider module', () => {
  const offenders = files('src')
    .filter((f) => f.endsWith('.ts') && !ALLOWED.has(f))
    .filter((f) => {
      const source = readFileSync(f, 'utf8');
      return DIRECT_AI.some((pattern) => pattern.test(source));
    });
  expect(offenders).toEqual([]);
});

it('keeps the control centre to metadata requests that carry no user data', () => {
  const source = readFileSync('src/modules/ai/controlCenter.ts', 'utf8');
  expect(source).not.toMatch(
    /invokeProviderOnce|structuredWithMeta|chat\/completions|:generateContent|\/api\/chat/,
  );
});

it('declares a data class at every structured call site', () => {
  const sites = files('src')
    .filter((f) => f.endsWith('.ts') && f !== 'src/modules/ai/provider.ts')
    .flatMap((f) => {
      const source = readFileSync(f, 'utf8');
      const calls = source.match(/\bstructured(WithMeta)?\(/g)?.length ?? 0;
      return calls ? [{ f, calls, classes: source.match(/\bdataClass\b/g)?.length ?? 0 }] : [];
    });
  expect(sites).toHaveLength(12);
  expect(sites.filter((s) => s.classes < s.calls)).toEqual([]);
});
