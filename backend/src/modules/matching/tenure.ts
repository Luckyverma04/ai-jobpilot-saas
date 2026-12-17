type Role = {
  title: string;
  company: string;
  startDate?: string | Date | null;
  endDate?: string | Date | null;
  current?: boolean | null;
};

function month(value: Role['startDate']) {
  if (value instanceof Date) return value.getUTCFullYear() * 12 + value.getUTCMonth();
  const text = value?.trim() ?? '';
  const iso = /^((?:19|20)\d\d)(?:[-/](\d{1,2})(?:[-/]\d\d)?)?$/.exec(text);
  const local = /^([A-Za-z]+\.?|\d{1,2})[\s,/-]+((?:19|20)\d\d)$/.exec(text);
  if (!iso && !local) return null;
  const token = iso?.[2] ?? local?.[1] ?? '1';
  const index = /^\d+$/.test(token)
    ? Number(token) - 1
    : 'jan feb mar apr may jun jul aug sep oct nov dec'
        .split(' ')
        .indexOf(token.slice(0, 3).toLowerCase());
  return index < 0 || index > 11 ? null : Number(iso?.[1] ?? local?.[2]) * 12 + index;
}

// Literal fallback for unedited resumes such as "Developer | Company | Jan 2024 – Present".
export function literalRoles(text: string): Role[] {
  const roles: Role[] = [];
  let work = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(?:(?:professional|work|relevant) )?(?:experience|employment history):?$/i.test(line)) {
      work = true;
      continue;
    }
    if (/^(?:projects|education|skills|certifications|achievements)\b/i.test(line)) work = false;
    if (!work || line.length > 300 || /^[•*-]/.test(line)) continue;
    const dates =
      /(?:^|\s|\|)((?:[a-z]{3,9}\.?\s+|\d{1,2}\/)?(?:19|20)\d\d(?:-\d\d)?)\s*[-–—]\s*(present|current|now|(?:[a-z]{3,9}\.?\s+|\d{1,2}\/)?(?:19|20)\d\d(?:-\d\d)?)$/i.exec(
        line,
      );
    if (!dates) continue;
    const parts = line
      .slice(0, dates.index)
      .trim()
      .replace(/[|–—-]$/, '')
      .trim()
      .split(/\s+(?:at|[-–—])\s+|\s*\|\s*|,\s+/i);
    if (parts.length !== 2 || !parts[0] || !parts[1]) continue;
    const role =
      /\b(?:engineer|developer|analyst|manager|intern|designer|consultant|specialist|associate|architect|lead|executive|officer)\b/i;
    if (role.test(parts[0]) === role.test(parts[1])) continue;
    const firstIsRole = role.test(parts[0]);
    roles.push({
      title: firstIsRole ? parts[0] : parts[1],
      company: firstIsRole ? parts[1] : parts[0],
      startDate: dates[1],
      endDate: dates[2],
    });
  }
  return roles;
}

export function tenure(roles: Role[], now = new Date()) {
  const today = month(now)!;
  const covered = new Set<number>();
  const history = roles.map(({ title, company, startDate, endDate, current }) => {
    const start = month(startDate);
    const ongoing =
      current ||
      (typeof endDate === 'string' && /^(present|current|now|ongoing)$/i.test(endDate.trim()));
    const end = ongoing ? today : month(endDate);
    if (
      start == null ||
      end == null ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start > end ||
      start > today
    )
      return { title, company, months: null };
    // Count each calendar month once across concurrent jobs and synced profile copies.
    const last = Math.min(today, end);
    for (let i = start; i <= last; i++) covered.add(i);
    return { title, company, months: last - start + 1 };
  });
  return { history, months: covered.size || null };
}

export function statedYears(text: string) {
  const found =
    /\b(\d{1,2}(?:\.\d+)?)\+?\s*(years?|yrs?|months?)\s+(?:of\s+)?(?:(?:total|professional|work|industry)\s+)?experience\b/i.exec(
      text,
    );
  return found ? Number(found[1]) / (/^month/i.test(found[2]!) ? 12 : 1) : null;
}
