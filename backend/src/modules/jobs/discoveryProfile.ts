import { Prisma } from '@prisma/client';
import type { DiscoveryProfileDto } from '@jobpilot/shared';
import { assertOwnership } from '../../utils/assertOwnership.js';
import { db } from '../auth/session.js';
import { PROFILE_TAG, tagLabel } from './quality.js';

type Tx = Prisma.TransactionClient;
export type Weights = { liked: Record<string, number>; disliked: Record<string, number> };
export type Signal = 'INTERESTED' | 'NOT_INTERESTED' | 'SAVE' | 'APPLY';
/** Ranking bonus from learned tags never exceeds this, well below the role-fit weight of 8. */
export const BONUS_CAP = 4;
const MAX_WEIGHT = 12;
const MAX_TAGS = 80;
const DELTA: Record<Signal, number> = { INTERESTED: 2, NOT_INTERESTED: 2, SAVE: 1, APPLY: 3 };

const asWeights = (value: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (value && typeof value === 'object' && !Array.isArray(value))
    for (const [k, v] of Object.entries(value))
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = Math.min(MAX_WEIGHT, Math.round(v));
  return out;
};
export async function loadWeights(userId: string, client: Pick<Tx, 'discoveryProfile'> = db()): Promise<Weights> {
  const row = await client.discoveryProfile.findUnique({ where: { userId } });
  if (row) assertOwnership(userId, row);
  return weightsFrom(row);
}
export function weightsFrom(row: { likedTags: unknown; dislikedTags: unknown } | null): Weights {
  return row
    ? { liked: asWeights(row.likedTags), disliked: asWeights(row.dislikedTags) }
    : { liked: {}, disliked: {} };
}
export function netWeights(w: Weights) {
  const net: Record<string, number> = {};
  for (const [tag, v] of Object.entries(w.liked)) net[tag] = (net[tag] ?? 0) + v;
  for (const [tag, v] of Object.entries(w.disliked)) net[tag] = (net[tag] ?? 0) - v;
  for (const tag of Object.keys(net)) if (net[tag] === 0) delete net[tag];
  return net;
}
/** Net tag-overlap bonus for one job, clamped to ±BONUS_CAP. Mirrors weightsSql(). */
export function bonusFor(w: Weights, tags: string[]) {
  const net = netWeights(w);
  let sum = 0;
  for (const tag of tags) sum += net[tag] ?? 0;
  return Math.max(-BONUS_CAP, Math.min(BONUS_CAP, sum));
}
/** SQL fragment evaluating the same bonus against j."searchTags"; `0` when nothing was learned yet. */
export function weightsSql(w: Weights) {
  const net = netWeights(w);
  if (!Object.keys(net).length) return Prisma.sql`0`;
  return Prisma.sql`greatest(${-BONUS_CAP}::int,least(${BONUS_CAP}::int,coalesce((SELECT sum(e.value::int) FROM jsonb_each_text(${JSON.stringify(net)}::jsonb) e WHERE e.key=ANY(j."searchTags")),0)))::int`;
}
/** Up to three human-readable reasons a job resembles what the user liked. */
export function whyRecommended(w: Weights, tags: string[]) {
  const net = netWeights(w);
  const labels: string[] = [];
  for (const tag of tags
    .filter((t) => PROFILE_TAG.test(t) && (net[t] ?? 0) > 0)
    .sort((a, b) => net[b]! - net[a]! || a.localeCompare(b))) {
    const label = tagLabel(tag);
    if (label && !labels.includes(label)) labels.push(label);
    if (labels.length === 3) break;
  }
  return labels;
}
const prune = (map: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(map)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, MAX_TAGS),
  );
/**
 * Deterministic learning step: adds (or, with `undo`, removes) the job's tags to the liked or disliked
 * map. Callers already hold the per-user lock inside their transaction.
 */
export async function recordSignal(tx: Tx, userId: string, jobId: string, signal: Signal, undo = false) {
  const job = await tx.job.findUnique({ where: { id: jobId }, select: { searchTags: true } });
  const tags = (job?.searchTags ?? []).filter((t) => PROFILE_TAG.test(t));
  if (!tags.length) return;
  const w = await loadWeights(userId, tx);
  const target = signal === 'NOT_INTERESTED' ? w.disliked : w.liked;
  const delta = DELTA[signal] * (undo ? -1 : 1);
  for (const tag of tags) {
    const next = Math.min(MAX_WEIGHT, (target[tag] ?? 0) + delta);
    if (next > 0) target[tag] = next;
    else delete target[tag];
  }
  const data = { likedTags: prune(w.liked), dislikedTags: prune(w.disliked) };
  await tx.discoveryProfile.upsert({
    where: { userId },
    create: { userId, ...data },
    update: data,
  });
}
const toList = (map: Record<string, number>) =>
  Object.entries(map)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 20)
    .map(([tag, weight]) => ({ tag, label: tagLabel(tag), weight }));
export async function getDiscoveryProfile(userId: string): Promise<DiscoveryProfileDto> {
  const row = await db().discoveryProfile.findUnique({ where: { userId } });
  if (!row) return { liked: [], disliked: [], updatedAt: null };
  assertOwnership(userId, row);
  return {
    liked: toList(asWeights(row.likedTags)),
    disliked: toList(asWeights(row.dislikedTags)),
    updatedAt: row.updatedAt.toISOString(),
  };
}
export async function resetDiscoveryProfile(userId: string) {
  const { count } = await db().discoveryProfile.deleteMany({ where: { userId } });
  return { reset: count > 0 };
}
