const MONTHS = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const CUE =
  /\b(?:last\s+date(?:\s+(?:to|for)\s+(?:apply|application|applying|submission))?|apply\s+(?:by|before)|deadline|closing\s+date|applications?\s+close[sd]?)\b/gi;
const WINDOW = 40;
const MAX_SCAN = 200_000;
const MAX_AHEAD_DAYS = 183;

const patterns: { re: RegExp; read: (m: RegExpExecArray) => [number, number, number] }[] = [
  { re: /\b(\d{4})-(\d{2})-(\d{2})\b/, read: (m) => [+m[1]!, +m[2]!, +m[3]!] },
  { re: /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/, read: (m) => [+m[3]!, +m[2]!, +m[1]!] },
  {
    re: new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?' + MONTHS + '\\b\\.?,?\\s+(\\d{4})\\b', 'i'),
    read: (m) => [+m[3]!, month(m[2]!), +m[1]!],
  },
  {
    re: new RegExp('\\b' + MONTHS + '\\b\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b', 'i'),
    read: (m) => [+m[3]!, month(m[1]!), +m[2]!],
  },
];
function month(name: string) {
  return ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(
    name.slice(0, 3).toLowerCase(),
  ) + 1;
}
/** End of the given UTC calendar day, or null when the date does not exist. */
function endOfDay(year: number, mon: number, day: number) {
  const date = new Date(Date.UTC(year, mon - 1, day, 23, 59, 59));
  return date.getUTCFullYear() === year && date.getUTCMonth() === mon - 1 && date.getUTCDate() === day
    ? date
    : null;
}
export function isPlausibleDeadline(date: Date, now: Date) {
  const time = date.getTime();
  return (
    Number.isFinite(time) && time >= now.getTime() && time - now.getTime() <= MAX_AHEAD_DAYS * 86_400_000
  );
}
/**
 * Conservative extraction of a closing date. Only dates written within a short distance after a cue
 * word are considered; numeric dates are read day-first (Indian convention).
 */
export function parseDeadline(text: string | null | undefined, now = new Date()): Date | null {
  if (!text) return null;
  const input = text.slice(0, MAX_SCAN);
  for (const cue of input.matchAll(CUE)) {
    const start = cue.index! + cue[0].length;
    const window = input.slice(start, start + WINDOW);
    const found = patterns
      .map(({ re, read }) => {
        const m = re.exec(window);
        return m ? { at: m.index, parts: read(m) } : null;
      })
      .filter((x): x is { at: number; parts: [number, number, number] } => !!x)
      .sort((a, b) => a.at - b.at)[0];
    if (!found) continue;
    const date = endOfDay(...found.parts);
    if (date && isPlausibleDeadline(date, now)) return date;
  }
  return null;
}
export function deadlineFields(
  job: { applicationDeadline?: string | Date | null; description?: string | null },
  now = new Date(),
): { applicationDeadline: Date | null; deadlineSource: 'SOURCE' | 'PARSED' | null } {
  if (job.applicationDeadline) {
    const explicit = new Date(job.applicationDeadline);
    if (Number.isFinite(explicit.getTime()))
      return { applicationDeadline: explicit, deadlineSource: 'SOURCE' };
  }
  const parsed = parseDeadline(job.description, now);
  return parsed
    ? { applicationDeadline: parsed, deadlineSource: 'PARSED' }
    : { applicationDeadline: null, deadlineSource: null };
}
