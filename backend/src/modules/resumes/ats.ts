import type { AtsReport, StudioLine, StudioDiff } from '@jobpilot/shared';
const heading =
  /^(?:(?:professional|work|relevant|technical|personal|career|key|core|selected|employment) )?(?:summary|objective|profile|skills|technologies|experience|history|education|projects|certifications|achievements|awards|languages|training|publications|interests|volunteering|contact):?$/i;
export const bullet = /^[-*•▪◦‣–]\s*/;
const verb =
  /^(built|created|developed|designed|deployed|delivered|automated|improved|led|implemented|reduced|increased|managed|optimized|wrote|shipped|maintained|tested|launched|migrated|scaled|architected|integrated|resolved|mentored|analyzed)\b/i;
const quantified =
  /\b\d+(?:[.,]\d+)?(?:%|x\b|\s+(?:users|teams|tests|requests|customers|clients|hours|minutes|seconds|ms|services|projects|engineers|features|days)\b)/i;
export function parseLines(text: string, sourceId: string): StudioLine[] {
  let section = 'Contact';
  const occurrences = new Map<string, number>();
  return text
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((quote, n) => {
      if (heading.test(quote)) {
        const name = quote.replace(/:$/, '');
        const n = (occurrences.get(name) ?? 0) + 1;
        occurrences.set(name, n);
        section = n === 1 ? name : name + ' (' + n + ')';
      }
      return {
        section,
        id: String(n),
        text: quote,
        provenance: { sourceType: 'RESUME', sourceId, quote },
      };
    });
}
export function improve(text: string) {
  const clean = text.replace(bullet, '');
  const issues: string[] = [];
  if (!verb.test(clean)) issues.push('Weak opening verb');
  if (
    !/\b(result|resulting|saved|cut|increased|reduced|improved|enabled|boosted|achieved|grew|delivered)\b/i.test(
      clean,
    )
  )
    issues.push('Missing result');
  if (/\b(?:was|were|been|is|are)\s+\w+(?:ed|en)\b/i.test(clean)) issues.push('Passive voice');
  if (clean.length > 180) issues.push('Too long');
  if (!quantified.test(clean)) issues.push('No metric');
  return {
    issues,
    suggestion: [
      !verb.test(clean) ? '[add accurate action verb]' : '',
      clean,
      issues.includes('Missing result') ? '[add result]' : '',
      !quantified.test(clean) ? '[add number and unit if known]' : '',
    ]
      .filter(Boolean)
      .join(' '),
  };
}
export function score(
  text: string,
  keywords: AtsReport['keywords'] = [],
  flags: string[] = [],
): AtsReport {
  const lines = text
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
  const headings = lines.filter((x) => heading.test(x));
  const bullets = lines.filter((x) => bullet.test(x));
  const subScores: AtsReport['subScores'] = {
    parseability: 100,
    structure: 100,
    keywords: keywords.length ? 100 : null,
    impact: 100,
    hygiene: 100,
  };
  const issues: AtsReport['issues'] = [];
  function deduct(
    category: keyof typeof subScores,
    id: string,
    points: number,
    message: string,
    suggestion: string,
    location?: string,
  ) {
    subScores[category] = (subScores[category] ?? 100) - points;
    issues.push({
      id,
      category,
      points,
      message,
      suggestion,
      location,
      severity: points >= 35 ? 'high' : points >= 20 ? 'medium' : 'low',
    });
  }
  if (!headings.some((x) => /experience|history|projects/i.test(x)))
    deduct(
      'parseability',
      'sections',
      35,
      'Experience or projects not detected',
      'Use an Experience or Projects heading.',
    );
  if (!/\S+@\S+\.\S+/.test(text.slice(0, 1000)) && !/\+?\d[\d ()-]{8,}\d/.test(text.slice(0, 500)))
    deduct(
      'parseability',
      'contact',
      35,
      'No contact information detected',
      'Add your email or phone near the top.',
      'Contact',
    );
  if (!/\b(?:19|20)\d{2}\b/.test(text))
    deduct(
      'parseability',
      'dates',
      30,
      'No dates detected',
      'Include accurate dates for education or work.',
    );
  if (headings.length < 2)
    deduct(
      'structure',
      'headings',
      35,
      'Few standard headings',
      'Use separate headings for skills, education and work.',
    );
  const words = text.trim().split(/\s+/).length;
  if (words < 80 || words > 1000)
    deduct(
      'structure',
      'length',
      25,
      words < 80 ? 'Very short resume' : 'Very long resume',
      'Aim for 80–1,000 relevant words.',
    );
  if (!bullets.length)
    deduct(
      'structure',
      'bullets',
      40,
      'No bullets detected',
      'Use simple bullet markers for accomplishments.',
    );
  if (
    !bullets.length ||
    bullets.filter((x) => verb.test(x.replace(bullet, ''))).length < bullets.length / 2
  )
    deduct(
      'impact',
      'verbs',
      50,
      'Few action verbs',
      'Start at least half of bullets with specific actions.',
    );
  if (!bullets.length || !bullets.some((x) => quantified.test(x)))
    deduct(
      'impact',
      'metrics',
      50,
      'No quantified outcome detected',
      'Include a verified measure of scale or change.',
    );
  const long = lines.findIndex((x) => bullet.test(x) && x.length > 180);
  if (long >= 0)
    deduct(
      'hygiene',
      'long',
      25,
      'Long bullet',
      'Shorten to 180 characters or fewer.',
      'Line ' + (long + 1),
    );
  if (/\b(I|me|my|myself|we|our)\b/i.test(text))
    deduct('hygiene', 'person', 15, 'First-person phrasing', 'Lead with the action.');
  if (/\b([a-z]+)\s+\1\b/i.test(text))
    deduct('hygiene', 'repeated', 15, 'Repeated word', 'Remove accidental duplicates.');
  if (flags.includes('tables') || /\|.+\|/.test(text))
    deduct('hygiene', 'tables', 15, 'Possible table', 'Use plain lines.');
  if (flags.includes('columns'))
    deduct('hygiene', 'columns', 15, 'Possible columns', 'Use a single column.');
  if (flags.includes('images') || /!\[.*\]\(/.test(text))
    deduct('hygiene', 'images', 15, 'Possible image', 'Keep key details in text.');
  if (keywords.length) {
    const weight = (x: (typeof keywords)[number]) => (x.priority === 'required' ? 2 : 1);
    const total = keywords.reduce((a, x) => a + weight(x), 0);
    const loss = keywords.reduce(
      (a, x) => a + weight(x) * (x.status === 'weak' ? 0.5 : x.status === 'missing' ? 1 : 0),
      0,
    );
    if (loss)
      deduct(
        'keywords',
        'gap',
        Math.ceil((100 * loss) / total),
        'Missing or weak job keywords',
        'Review the evidence below. Required terms count twice. Weak terms receive half credit.',
      );
  }
  const values = Object.values(subScores).filter((x) => x !== null);
  return {
    score: Math.round(values.reduce((a, b) => a + b, 0) / values.length),
    subScores,
    issues,
    keywords,
  };
}

// Match duplicates by occurrence. Preserve line positions so moves remain visible.
export function diff(a: StudioLine[], b: StudioLine[]): StudioDiff['sections'] {
  const group = (rows: StudioLine[]) => {
    const map = new Map<string, string[]>();
    for (const line of rows) {
      if (!map.has(line.section)) map.set(line.section, []);
      map.get(line.section)!.push(line.text);
    }
    return map;
  };
  const left = group(a),
    right = group(b);
  const order = [...left.keys()],
    other = [...right.keys()];
  return [...new Set([...order, ...other])].map((name) => {
    const prev = left.get(name) ?? [],
      next = right.get(name) ?? [];
    const positions = new Map<string, number[]>();
    prev.forEach((text, index) => {
      if (!positions.has(text)) positions.set(text, []);
      positions.get(text)!.push(index);
    });
    const lines = next.map((text, index) => {
      const old = positions.get(text)?.shift();
      return { text, change: old === undefined ? 'added' : old === index ? 'same' : 'moved' };
    });
    for (const [text, remaining] of positions)
      for (const _pos of remaining) lines.push({ text, change: 'removed' });
    return {
      name,
      change: !prev.length
        ? 'added'
        : !next.length
          ? 'removed'
          : order.indexOf(name) !== other.indexOf(name)
            ? 'moved'
            : lines.some((l) => l.change !== 'same')
              ? 'changed'
              : 'same',
      lines,
    };
  });
}
