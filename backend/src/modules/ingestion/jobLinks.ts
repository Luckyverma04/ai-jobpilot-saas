import { FeedError, publicUrl, readText } from '../job-sources/http.js';
import { isLoginWalled, parsePosting } from '../jobs/postingPage.js';
import { cleanJobUrl, isJobUrl, type ParsedJob, type Sender } from './emailParser.js';

/** Email delivery services whose links only redirect. Anything else must belong to the sender. */
const TRACKERS =
  /(?:^|\.)(?:sendgrid\.net|list-manage\.com|mandrillapp\.com|awstrack\.me|exct\.net|exacttarget\.com|sparkpostmail\.com|mailgun\.org|mailjet\.com|hubspotlinks\.com|hubspotemail\.net|rs6\.net|jobs2web\.com|successfactors\.(?:com|eu)|phenompeople\.com|phenompro\.com|avature\.net|icims\.com|smartrecruiters\.com|greenhouse\.io|lever\.co|myworkday(?:jobs)?\.com|eightfold\.ai|brassring\.com|taleo\.net)$/i;
const LOGIN_PATH =
  /\/(?:login|log-in|signin|sign-in|sso|auth|oauth2?|saml2?|authenticate)(?:[/?#.]|$)/i;
const LINK_TIMEOUT_MS = 6000;
const PAGE_TIMEOUT_MS = 9000;

const siteOf = (host: string) => {
  const labels = host.toLowerCase().split('.');
  const size = /^(?:co|com|org|net|ac|gov)$/.test(labels.at(-2) ?? '') && labels.length > 2 ? 3 : 2;
  return labels.slice(-size).join('.');
};
const mayOpen = (url: URL, sender: Sender) =>
  !isLoginWalled(url) &&
  (TRACKERS.test(url.hostname) || siteOf(url.hostname) === siteOf(sender.domain));

/**
 * Finds the page behind a tracking link by reading redirects only. It stops at the first job page
 * and never requests a login page or a site that forbids automatic reading.
 */
export async function resolveLink(
  job: ParsedJob,
  sender: Sender,
  signal: AbortSignal,
): Promise<ParsedJob> {
  if (job.direct) return job;
  let url: URL;
  try {
    url = publicUrl(job.url);
  } catch {
    return job;
  }
  if (!mayOpen(url, sender)) return job;
  let target: URL | null = null;
  await readText(
    url.href,
    AbortSignal.any([signal, AbortSignal.timeout(LINK_TIMEOUT_MS)]),
    65536,
    true,
    (next) => {
      if (isJobUrl(next) || isLoginWalled(next)) target = next;
      if (target || LOGIN_PATH.test(next.pathname) || !mayOpen(next, sender))
        throw new FeedError('Stop following this link');
    },
  ).catch(() => {});
  if (!target) return job;
  const clean = cleanJobUrl(target);
  return {
    ...job,
    url: clean.href,
    direct: true,
    confidence: Math.min(95, job.confidence + 20),
  };
}

/** Matches "*" and a final "$" without a regular expression, so no rule can be slow to test. */
function robotsMatch(rule: string, path: string) {
  const exact = rule.endsWith('$');
  const [first = '', ...rest] = (exact ? rule.slice(0, -1) : rule).split('*');
  if (!path.startsWith(first)) return false;
  let at = first.length;
  const last = exact ? rest.pop() : undefined;
  for (const part of rest) {
    const found = path.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  if (!exact) return true;
  return last === undefined
    ? at === path.length
    : path.length - last.length >= at && path.endsWith(last);
}

/** Whether robots.txt lets a general crawler read this path. The most specific rule wins. */
export function robotsAllow(robots: string, path: string) {
  let applies = false;
  let grouping = false;
  let best = { length: -1, allow: true };
  for (const raw of robots.slice(0, 200000).split(/\r?\n/)) {
    const [, field = '', value = ''] =
      raw.replace(/#.*/, '').match(/^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i) ?? [];
    if (/^user-agent$/i.test(field)) {
      if (!grouping) applies = false;
      grouping = true;
      if (value === '*' || /^ai-?jobpilot$/i.test(value)) applies = true;
      continue;
    }
    if (!field) continue;
    grouping = false;
    if (!applies || !value || !/^(?:dis)?allow$/i.test(field)) continue;
    const allow = /^allow$/i.test(field);
    if (
      robotsMatch(value, path) &&
      (value.length > best.length || (value.length === best.length && allow))
    )
      best = { length: value.length, allow };
  }
  return best.allow;
}

export type PageResult =
  | { kind: 'DETAILS'; page: ReturnType<typeof parsePosting> }
  | { kind: 'LOGIN' | 'CLOSED' | 'SKIPPED' | 'RETRY' };

export function pageReader(signal: AbortSignal) {
  const robots = new Map<string, Promise<string | null>>();
  const rules = (origin: string) => {
    const known = robots.get(origin);
    if (known) return known;
    const load = readText(
      origin + '/robots.txt',
      AbortSignal.any([signal, AbortSignal.timeout(LINK_TIMEOUT_MS)]),
      500000,
    )
      // No robots file means no restriction. Any other failure means we do not know, so do not read.
      .catch((error: unknown) => (/HTTP 4(?:04|10)$/.test((error as Error)?.message) ? '' : null));
    robots.set(origin, load);
    return load;
  };
  return async (raw: string): Promise<PageResult> => {
    let url: URL;
    try {
      url = publicUrl(raw);
    } catch {
      return { kind: 'SKIPPED' };
    }
    if (isLoginWalled(url) || !isJobUrl(url)) return { kind: 'SKIPPED' };
    const allowed = await rules(url.origin);
    if (allowed === null) return { kind: signal.aborted ? 'RETRY' : 'SKIPPED' };
    if (!robotsAllow(allowed, url.pathname + url.search)) return { kind: 'SKIPPED' };
    let login = false;
    try {
      const html = await readText(
        url.href,
        AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]),
        3 * 1024 * 1024,
        true,
        (next) => {
          login = LOGIN_PATH.test(next.pathname);
          if (login || isLoginWalled(next) || siteOf(next.hostname) !== siteOf(url.hostname))
            throw new FeedError('Stop following this link');
        },
      );
      const page = parsePosting(html, url);
      // Without the page's own job data, its text could be anything, so the details stay unknown.
      return page.structured ? { kind: 'DETAILS', page } : { kind: 'SKIPPED' };
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (login || message.endsWith('HTTP 401')) return { kind: 'LOGIN' };
      if (/HTTP (?:404|410)$/.test(message)) return { kind: 'CLOSED' };
      return { kind: signal.aborted ? 'RETRY' : 'SKIPPED' };
    }
  };
}
