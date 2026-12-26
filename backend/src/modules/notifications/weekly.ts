import { Prisma } from '@prisma/client';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { sendSystemEmail } from '../auth/mail.js';
import { db } from '../auth/session.js';
import { pickFreshestCanonical } from '../jobs/dedupe.js';
import type { EmailAllowance } from './digest.js';
import { ensurePreference } from './preferences.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const BATCH = 100;
const eligible = { emailVerified: true, deletedAt: null, accountStatus: 'ACTIVE' } as const;

export type WeeklySummary = {
  users: number;
  emails: number;
  skipped: number;
  failed: number;
};

/** Returns ISO-8601 week key e.g. '2026-W52' in UTC. */
export function isoWeekKey(date: Date): string {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / DAY + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();

export async function runWeeklyProgressEmails(
  options: { now?: Date; deadline?: number; force?: boolean; allowance?: EmailAllowance } = {},
): Promise<WeeklySummary> {
  const now = options.now ?? new Date();
  const summary: WeeklySummary = { users: 0, emails: 0, skipped: 0, failed: 0 };

  // Recaps go out Monday (UTC); Tuesday and Wednesday catch up users a capped or timed-out run
  // missed. The per-week delivery key keeps it to one each. `force` skips the day check.
  const day = now.getUTCDay();
  if (!options.force && (day < 1 || day > 3)) return summary;
  const stop = () => options.deadline !== undefined && Date.now() >= options.deadline;
  if (stop()) return summary;

  const weekKey = isoWeekKey(now);
  const weekStart = new Date(+now - 7 * DAY);
  const sentToday = await db().digestDelivery.count({
    where: { sentAt: { gte: new Date(+now - DAY) } },
  });
  const allowance = options.allowance ?? { remaining: env.DIGEST_MAX_EMAILS_PER_RUN };
  const capped = () =>
    allowance.remaining <= 0 ||
    sentToday + summary.emails >= env.DIGEST_MAX_EMAILS_PER_DAY;

  // Keyset paging over (createdAt, id): every user is visited once and the query never grows.
  let last: { createdAt: Date; id: string } | undefined;
  const base = env.APP_BASE_URL.replace(/\/$/, '');

  for (;;) {
    if (stop() || capped()) return summary;
    const users = await db().user.findMany({
      where: {
        ...eligible,
        digestDeliveries: { none: { kind: 'WEEKLY', weekKey } },
        OR: [{ notificationPreference: null }, { notificationPreference: { weeklyEmail: true } }],
        ...(last && {
          AND: {
            OR: [
              { createdAt: { gt: last.createdAt } },
              { createdAt: last.createdAt, id: { gt: last.id } },
            ],
          },
        }),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: BATCH,
      select: { id: true, email: true, createdAt: true },
    });
    if (!users.length) break;

    for (const user of users) {
      last = user;
      if (stop() || capped()) return summary;

      try {
        const pref = await ensurePreference(user.id);
        if (!pref.weeklyEmail) {
          summary.skipped++;
          continue;
        }

        const [jobPref, sentCount, interviewCount, offerCount, followUpsDue] =
          await Promise.all([
            db().jobPreference.findUnique({
              where: { userId: user.id },
              select: { minMatchScore: true },
            }),
            db().application.count({
              where: {
                userId: user.id,
                appliedAt: { gte: weekStart, lte: now },
                status: { in: ['SUBMITTED', 'INTERVIEW', 'OFFER', 'REJECTED'] },
              },
            }),
            db().application.count({
              where: {
                userId: user.id,
                status: 'INTERVIEW',
                OR: [
                  { stageUpdatedAt: { gte: weekStart, lte: now } },
                  { interviewAt: { gte: weekStart, lte: now } },
                ],
              },
            }),
            db().application.count({
              where: {
                userId: user.id,
                status: 'OFFER',
                stageUpdatedAt: { gte: weekStart, lte: now },
              },
            }),
            db().application.count({
              where: {
                userId: user.id,
                nextFollowUpAt: { lte: now },
                status: { in: ['SAVED', 'PENDING', 'SUBMITTED', 'INTERVIEW'] },
              },
            }),
          ]);

        const minScore = jobPref?.minMatchScore ?? 70;
        const rawTopMatches = await db().jobMatch.findMany({
          where: {
            userId: user.id,
            createdAt: { gte: weekStart, lte: now },
            score: { gte: minScore },
            job: {
              isExpired: false,
              duplicateOfId: null,
              AND: [{ OR: [{ riskLevel: null }, { riskLevel: { not: 'HIGH' } }] }],
              feedback: { none: { userId: user.id, kind: 'NOT_INTERESTED' } },
              applications: { none: { userId: user.id } },
            },
          },
          orderBy: [{ score: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
          take: 25,
          select: {
            score: true,
            job: {
              select: {
                id: true,
                title: true,
                location: true,
                dedupeKey: true,
                duplicateOfId: true,
                postedAt: true,
                createdAt: true,
                importedCompany: true,
                company: { select: { name: true } },
              },
            },
          },
        });
        const topMatches = pickFreshestCanonical(rawTopMatches, (m) => m.job).slice(0, 3);

        if (
          sentCount === 0 &&
          interviewCount === 0 &&
          offerCount === 0 &&
          followUpsDue === 0 &&
          topMatches.length === 0
        ) {
          summary.skipped++;
          continue;
        }

        let claimId: string | null = null;
        try {
          const claim = await db().digestDelivery.create({
            data: {
              userId: user.id,
              kind: 'WEEKLY',
              weekKey,
              jobCount: topMatches.length,
              sentAt: now,
            },
            select: { id: true },
          });
          claimId = claim.id;
        } catch (err) {
          if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
            summary.skipped++;
            continue;
          }
          throw err;
        }

        const lines: string[] = [
          `Your AI JobPilot weekly progress (${weekKey})`,
          '',
          `Applications sent this week: ${sentCount}`,
          `Interviews: ${interviewCount}`,
          `Offers: ${offerCount}`,
          `Follow-ups due: ${followUpsDue}`,
          '',
        ];
        if (topMatches.length > 0) {
          lines.push('Top new matches this week:');
          for (const m of topMatches) {
            const company = m.job.importedCompany ?? m.job.company?.name ?? null;
            lines.push(
              `- ${oneLine(m.job.title)}${company ? ' · ' + oneLine(company) : ''} (${m.score}% match)`,
            );
          }
          lines.push('');
        }
        lines.push(
          `Open Applications: ${base}/applications`,
          `Open Matches: ${base}/matches`,
          '',
          `Stop these emails: ${base}/api/v1/notifications/unsubscribe?t=${pref.unsubscribeToken}`,
        );

        let delivered = false;
        try {
          const res = await sendSystemEmail({
            to: user.email,
            subject: `AI JobPilot weekly recap (${weekKey})`,
            text: lines.join('\n'),
            respectDailyCap: true,
          });
          delivered = res.delivered;
        } catch {
          delivered = false;
        }

        if (!delivered) {
          if (claimId) {
            await db()
              .digestDelivery.deleteMany({ where: { id: claimId } })
              .catch(() => {});
          }
          summary.failed++;
          continue;
        }

        summary.users++;
        summary.emails++;
        allowance.remaining--;
      } catch (err) {
        summary.failed++;
        logger.warn(
          { userId: user.id, err: err instanceof Error ? err.name : 'unknown' },
          'Weekly progress email failed for user',
        );
      }
    }
  }
  return summary;
}
