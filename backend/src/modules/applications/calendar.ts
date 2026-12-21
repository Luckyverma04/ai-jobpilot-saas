import { db } from '../auth/session.js';
import { AppError } from '../../utils/AppError.js';
import { assertOwnership } from '../../utils/assertOwnership.js';

export type CalendarEvent = { id: string; title: string; company: string | null; start: Date };

const utc = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
/** RFC 5545 §3.3.11 TEXT escaping. */
export const escapeText = (v: string) =>
  v
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
/** RFC 5545 §3.1: lines are limited to 75 octets; continuations start with one space. */
export function fold(line: string) {
  const out: string[] = [];
  let current = '';
  let size = 0;
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch);
    const max = out.length ? 74 : 75; // continuation lines spend one octet on the leading space
    if (size + bytes > max) {
      out.push(current);
      current = '';
      size = 0;
    }
    current += ch;
    size += bytes;
  }
  out.push(current);
  return out.map((l, i) => (i ? ' ' + l : l)).join('\r\n');
}
export function buildCalendar(events: CalendarEvent[], now = new Date()) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AI JobPilot//Tracker//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const e of events) {
    lines.push(
      'BEGIN:VEVENT',
      'UID:' + e.id + '@ai-jobpilot',
      'DTSTAMP:' + utc(now),
      'DTSTART:' + utc(e.start),
      'DTEND:' + utc(new Date(e.start.getTime() + 3_600_000)),
      'SUMMARY:' + escapeText('Interview: ' + e.title + (e.company ? ' at ' + e.company : '')),
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
const select = {
  id: true,
  userId: true,
  interviewAt: true,
  job: { select: { title: true, importedCompany: true, company: { select: { name: true } } } },
} as const;
type Row = {
  id: string;
  userId: string;
  interviewAt: Date | null;
  job: { title: string; importedCompany: string | null; company: { name: string } | null };
};
const event = (userId: string, row: Row): CalendarEvent => {
  assertOwnership(userId, row);
  return {
    id: row.id,
    title: row.job.title,
    company: row.job.importedCompany ?? row.job.company?.name ?? null,
    start: row.interviewAt!,
  };
};
export async function interviewCalendar(userId: string, applicationId?: string, now = new Date()) {
  if (applicationId) {
    const row = await db().application.findFirst({
      where: { id: applicationId, userId },
      select,
    });
    assertOwnership(userId, row);
    if (!row.interviewAt) throw new AppError(404, 'NO_INTERVIEW', 'No interview date is set');
    return buildCalendar([event(userId, row)], now);
  }
  const rows = await db().application.findMany({
    where: {
      userId,
      interviewAt: { gte: now, lte: new Date(now.getTime() + 90 * 86_400_000) },
    },
    orderBy: [{ interviewAt: 'asc' }, { id: 'asc' }],
    take: 100,
    select,
  });
  return buildCalendar(
    rows.map((r) => event(userId, r)),
    now,
  );
}
