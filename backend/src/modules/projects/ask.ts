import type {
  AskRepositoryResponseDto,
  ProjectEvidenceDto,
  ProjectFactDto,
} from '@jobpilot/shared';
import { type SearchableChunkRow } from '../interview/retrieval.js';

/**
 * Deterministic question answering over one repository. An answer is GROUNDED only when at least
 * one citation (a fact's evidence or a stored code excerpt) matches the question terms; otherwise
 * the response is NOT_FOUND and nothing is guessed.
 */
export const NOT_FOUND_ANSWER = "I couldn't find this in your repository.";

const STOP = new Set(
  (
    'what which does where when how why is are was were the this that and for with from into your you ' +
    'our can will would should show find tell about explain have has any there their them they use used ' +
    'uses using work works repo repository project code app implemented implement'
  ).split(' '),
);
const ALIASES: Record<string, string> = {
  authentication: 'auth',
  authenticate: 'auth',
  authorization: 'auth',
  login: 'auth',
  endpoint: 'route',
  database: 'model',
  schema: 'model',
  caching: 'cache',
  container: 'docker',
  deployment: 'deploy',
};

const stem = (t: string) =>
  ALIASES[t] ?? (t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);
function tokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2)
    .map(stem);
}
const queryTerms = (question: string) => [
  ...new Set(tokens(question).filter((t) => t.length >= 3 && !STOP.has(t))),
];

const notFound = (): AskRepositoryResponseDto => ({
  status: 'NOT_FOUND',
  answer: NOT_FOUND_ANSWER,
  citations: [],
  factIds: [],
});

/** BM25 term saturation with length normalization over this repository only. */
export function rankCode(terms: string[], rows: SearchableChunkRow[]) {
  const frequency = new Map<string, number>();
  let total = 0;
  const wanted = new Set(terms);
  const docs = rows.map((row) => {
    const words = tokens((row.sectionTitle ?? '') + ' ' + row.content);
    total += words.length;
    const counts = new Map<string, number>();
    for (const word of words) if (wanted.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
    for (const word of counts.keys()) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    return { row, length: words.length, counts };
  });
  const average = total / rows.length || 1;
  return docs
    .filter((d) => d.counts.size >= terms.length / 2)
    .map(({ row, length, counts }) => {
      let score = 0;
      for (const [word, n] of counts) {
        const df = frequency.get(word)!;
        score +=
          (Math.log(1 + (rows.length - df + 0.5) / (df + 0.5)) * n * 2.2) /
          (n + 1.2 * (0.25 + (0.75 * length) / average));
      }
      return { row, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);
}
export function answerQuestion(
  question: string,
  facts: ProjectFactDto[],
  rows: SearchableChunkRow[],
): AskRepositoryResponseDto {
  const terms = queryTerms(question);
  if (!terms.length) return notFound();
  const overlap = (text: string) => {
    const set = new Set(tokens(text));
    return terms.filter((t) => set.has(t));
  };
  const enough = (matched: number) => matched / terms.length >= 0.5;

  const matchedFacts = facts
    .filter((f) => f.status === 'IMPLEMENTED' && f.evidence.length)
    .map((f) => ({
      f,
      hits: overlap(
        `${f.category} ${f.label} ${f.detail} ${f.evidence.map((e) => e.path).join(' ')}`,
      ).length,
    }))
    .filter(({ hits }) => enough(hits))
    .sort((a, b) => b.hits - a.hits)
    .slice(0, 4)
    .map(({ f }) => f);

  const chunkCitations: ProjectEvidenceDto[] = [];
  for (const { row } of rankCode(terms, rows)) {
    if (!row || row.pageNumber == null || !row.sectionTitle) continue;
    if (!enough(overlap(`${row.sectionTitle} ${row.content}`).length)) continue;
    const lines = row.content.split('\n');
    const first = Math.max(
      0,
      lines.findIndex((line) => overlap(line).length > 0),
    );
    const shown = lines.slice(first, first + 3);
    chunkCitations.push({
      path: row.sectionTitle,
      startLine: row.pageNumber + first,
      endLine: row.pageNumber + first + shown.length - 1,
      snippet: shown.join('\n').slice(0, 300),
    });
    if (chunkCitations.length === 3) break;
  }

  const seen = new Set<string>();
  const citations = [...matchedFacts.flatMap((f) => f.evidence.slice(0, 1)), ...chunkCitations]
    .filter((c) => {
      const key = `${c.path}:${c.startLine}`;
      return seen.has(key) ? false : (seen.add(key), true);
    })
    .slice(0, 8);
  if (!citations.length) return notFound();

  const factPart = matchedFacts.map((f) => `${f.label}: ${f.detail}`).join(' ');
  const codePart = chunkCitations.length
    ? `Relevant code: ${chunkCitations.map((c) => `${c.path}:${c.startLine}-${c.endLine}`).join(', ')}.`
    : '';
  return {
    status: 'GROUNDED',
    answer: ['From your repository.', factPart, codePart].filter(Boolean).join(' ').slice(0, 1800),
    citations,
    factIds: matchedFacts.map((f) => f.id),
  };
}
