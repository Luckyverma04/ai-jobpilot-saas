import { env } from '../../config/env.js';
import { db } from '../auth/session.js';

/** One keyword search sent to a job API: a role, where to look, and how many users want it. */
export type SearchQuery = { keywords: string; location: string; users: number };

/** Used only while no active user has set a target role yet. */
export const DEFAULT_SEARCHES: SearchQuery[] = [
  { keywords: 'software engineer', location: 'India', users: 0 },
  { keywords: 'full stack developer', location: 'Bengaluru', users: 0 },
  { keywords: 'backend engineer', location: 'Remote', users: 0 },
];

const clean = (value: string) =>
  value
    .replace(/[^\p{L}\p{N}+#./&\- ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);

type Role = { keywords: string; users: number; places: Map<string, { label: string; count: number }> };

/**
 * Builds the keyword searches from every active user's own preferences instead of a fixed role.
 * Each distinct target role (case-insensitive) becomes one search, paired with the location most
 * of its users asked for ("Remote" for users who only want remote work). The most requested roles
 * come first and the list is capped, because every search uses metered API quota.
 */
export function buildSearchTargets(
  preferences: { jobTitles: string[]; locations: string[]; remotePreference: string }[],
  limit = env.JOB_SEARCH_MAX_ROLES,
): SearchQuery[] {
  const roles = new Map<string, Role>();
  for (const pref of preferences) {
    const titles = new Map<string, string>();
    for (const raw of pref.jobTitles) {
      const title = clean(raw);
      if (title.length >= 2) titles.set(title.toLowerCase(), title);
    }
    const places =
      pref.remotePreference === 'REMOTE'
        ? ['Remote']
        : pref.locations.map(clean).filter((place) => place.length >= 2).slice(0, 3);
    for (const [key, title] of titles) {
      const role = roles.get(key) ?? { keywords: title, users: 0, places: new Map() };
      role.users++;
      for (const place of places) {
        const slot = role.places.get(place.toLowerCase()) ?? { label: place, count: 0 };
        slot.count++;
        role.places.set(place.toLowerCase(), slot);
      }
      roles.set(key, role);
    }
  }
  const ranked = [...roles.values()]
    .sort((a, b) => b.users - a.users || a.keywords.localeCompare(b.keywords))
    .slice(0, Math.max(1, limit));
  if (!ranked.length) return DEFAULT_SEARCHES;
  return ranked.map((role) => {
    const top = [...role.places.values()].sort(
      (a, b) => b.count - a.count || a.label.localeCompare(b.label),
    )[0];
    return { keywords: role.keywords, location: top?.label ?? 'India', users: role.users };
  });
}

let cached: { at: number; value: SearchQuery[] } | undefined;

/** Searches for this sync. Recomputed at most every 10 minutes so one batch uses one list. */
export async function searchTargets(now = Date.now()): Promise<SearchQuery[]> {
  if (cached && now - cached.at < 10 * 60_000) return cached.value;
  const preferences = await db().jobPreference.findMany({
    where: {
      jobTitles: { isEmpty: false },
      user: { deletedAt: null, accountStatus: 'ACTIVE' },
    },
    select: { jobTitles: true, locations: true, remotePreference: true },
    take: 10_000,
  });
  const value = buildSearchTargets(preferences);
  cached = { at: now, value };
  return value;
}

export function resetSearchTargetsCache() {
  cached = undefined;
}
