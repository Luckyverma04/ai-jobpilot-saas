import { describe, expect, it } from 'vitest';
import { deadlineFields, parseDeadline } from '../src/modules/jobs/deadline.js';
import { buildCalendar, escapeText, fold } from '../src/modules/applications/calendar.js';

const now = new Date('2026-12-21T10:00:00Z');
const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

describe('parseDeadline', () => {
  it.each([
    ['Last date to apply: 15/01/2027', '2027-01-15'],
    ['Apply by 15-01-2027.', '2027-01-15'],
    ['Deadline - 15.01.2027', '2027-01-15'],
    ['Closing date: 15 Jan 2027', '2027-01-15'],
    ['Applications close on 15th January 2027', '2027-01-15'],
    ['Apply before January 15, 2027 please', '2027-01-15'],
    ['Deadline: 2027-01-15', '2027-01-15'],
    ['LAST DATE: 05/02/2027', '2027-02-05'], // day-first, not May 2nd
  ])('reads %s', (text, expected) => {
    expect(day(parseDeadline(text, now))).toBe(expected);
  });
  it('requires a cue word close to the date', () => {
    expect(parseDeadline('Posted on 15/01/2027 for a great team', now)).toBeNull();
    expect(parseDeadline('Deadline: ' + ' '.repeat(60) + '15/01/2027', now)).toBeNull();
    expect(parseDeadline('Founded 15 Jan 2027', now)).toBeNull();
  });
  it('rejects past, distant and impossible dates', () => {
    expect(parseDeadline('Apply by 15/01/2026', now)).toBeNull();
    expect(parseDeadline('Apply by 15/01/2028', now)).toBeNull();
    expect(parseDeadline('Apply by 31/02/2027', now)).toBeNull();
    expect(parseDeadline('Apply by 2027-13-01', now)).toBeNull();
    // The end of the closing day must fall within 183 days of now.
    expect(day(parseDeadline('Apply by 21/06/2027', now))).toBe('2027-06-21');
    expect(parseDeadline('Apply by 22/06/2027', now)).toBeNull();
  });
  it('accepts a closing date that is later today and falls through to a later valid cue', () => {
    expect(day(parseDeadline('Deadline: 21/12/2026', now))).toBe('2026-12-21');
    expect(day(parseDeadline('Deadline 31/02/2027. Apply by 10/01/2027', now))).toBe('2027-01-10');
  });
  it('prefers explicit source dates', () => {
    const explicit = '2027-02-01T00:00:00.000Z';
    expect(deadlineFields({ applicationDeadline: explicit, description: 'Apply by 15/01/2027' }, now)).toEqual({
      applicationDeadline: new Date(explicit),
      deadlineSource: 'SOURCE',
    });
    expect(deadlineFields({ description: 'Apply by 15/01/2027' }, now).deadlineSource).toBe('PARSED');
    expect(deadlineFields({ description: 'Nothing here' }, now)).toEqual({
      applicationDeadline: null,
      deadlineSource: null,
    });
  });
});

describe('ICS builder', () => {
  it('escapes text and folds at 75 octets without splitting characters', () => {
    expect(escapeText('a;b,c\\d\ne')).toBe('a\\;b\\,c\\\\d\\ne');
    const folded = fold('SUMMARY:' + 'é'.repeat(100));
    for (const line of folded.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, '')).toBe('SUMMARY:' + 'é'.repeat(100));
  });
  it('writes CRLF events with a stable UID and UTC times', () => {
    const ics = buildCalendar(
      [{ id: 'abc', title: 'Dev; Lead', company: 'Acme, Inc', start: new Date('2027-01-05T09:30:00Z') }],
      now,
    );
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
    expect(ics).toContain('UID:abc@ai-jobpilot\r\n');
    expect(ics).toContain('DTSTAMP:20261221T100000Z\r\n');
    expect(ics).toContain('DTSTART:20270105T093000Z\r\n');
    expect(ics).toContain('DTEND:20270105T103000Z\r\n');
    expect(ics).toContain('SUMMARY:Interview: Dev\\; Lead at Acme\\, Inc\r\n');
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
  });
});
