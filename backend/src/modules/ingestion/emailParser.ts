import { convert } from 'html-to-text';
import { isLoginWalled } from '../jobs/postingPage.js';
import { indiaBased } from '../jobs/priority.js';
import { parseDeadline } from '../jobs/deadline.js';

/*
 * Fixed rules only: no AI. Email text is untrusted, so it is matched against patterns and never
 * followed as an instruction. Anything that cannot be read with confidence stays unknown.
 */

export type EmailHeaders = { from: string; subject: string };
export type Sender = {
  email: string;
  domain: string;
  companyName: string;
  /** Sends for many employers, so each job names its own company. */
  portal: boolean;
  /** The address itself says recruitment, such as careers@ or a hiring platform. */
  recruiting: boolean;
};
export type ParsedJob = {
  title: string;
  companyName: string | null;
  location: string | null;
  experience: string | null;
  skills: string[];
  salary: string | null;
  employmentType: 'FULL_TIME' | 'PART_TIME' | 'CONTRACT' | 'INTERNSHIP' | null;
  externalJobId: string | null;
  deadline: Date | null;
  url: string;
  /** False while the link is only a tracking address that hides the real page. */
  direct: boolean;
  confidence: number;
};

const words = (list: string) => new RegExp('(?:^|[^a-z])(?:' + list + ')(?:$|[^a-z])', 'i');
const portals: [RegExp, string][] = [
  [/(?:^|\.)linkedin\.com$/, 'LinkedIn'],
  [/(?:^|\.)naukri\.com$/, 'Naukri'],
  [/(?:^|\.)indeed\.(?:com|co\.in)$/, 'Indeed'],
  [/(?:^|\.)(?:foundit\.in|monsterindia\.com|monster\.com)$/, 'Foundit'],
  [/(?:^|\.)glassdoor\.(?:com|co\.in)$/, 'Glassdoor'],
  [/(?:^|\.)(?:wellfound\.com|angel\.co)$/, 'Wellfound'],
  [/(?:^|\.)instahyre\.com$/, 'Instahyre'],
  [/(?:^|\.)cutshort\.io$/, 'Cutshort'],
  [/(?:^|\.)hirist\.(?:com|tech)$/, 'Hirist'],
  [/(?:^|\.)iimjobs\.com$/, 'iimjobs'],
  [/(?:^|\.)timesjobs\.com$/, 'TimesJobs'],
  [/(?:^|\.)shine\.com$/, 'Shine'],
  [/(?:^|\.)internshala\.com$/, 'Internshala'],
  [/(?:^|\.)unstop\.(?:com|news)$/, 'Unstop'],
  [/(?:^|\.)freshersworld\.com$/, 'Freshersworld'],
  [/(?:^|\.)ziprecruiter\.(?:com|in)$/, 'ZipRecruiter'],
  [/(?:^|\.)apna\.co$/, 'Apna'],
];
/** Hiring systems that send for many employers from their own domain. */
const HIRING_PLATFORM =
  /(?:^|\.)(?:jobs2web\.com|successfactors\.(?:com|eu)|sapsf\.(?:com|eu)|myworkday(?:jobs)?\.com|workday\.com|taleo\.net|oraclecloud\.com|icims\.com|smartrecruiters\.com|greenhouse(?:-mail)?\.io|lever\.co|ashbyhq\.com|workable(?:mail)?\.com|recruitee\.com|phenom(?:people|pro)?\.com|avature\.net|brassring\.com|jobvite\.com|eightfold\.ai|darwinbox\.(?:in|com)|zohorecruit\.(?:com|in)|keka\.com|turbohire\.co|teamtailor-mail\.com|peoplestrong\.com)$/;
const RECRUITING = words(
  'careers?|jobs?|job-?alerts?|jobalerts|recruit(?:ment|ing|er|ers)?|talent|hiring|campus|vacanc(?:y|ies)|staffing|hr|tatkal',
);
const JOB_SUBJECT = words(
  'jobs?|hiring|careers?|openings?|vacanc(?:y|ies)|opportunit(?:y|ies)|internships?|interns?|walk-?ins?|off-?campus|campus drive|recruit(?:ment|ing)|graduates?|freshers?|roles? for you|positions?|requisitions?|we are looking for',
);
const PERSONAL_SECURITY =
  /\b(?:otp|one[- ]time (?:password|code|pin)|(?:verification|security|login|access) code|(?:reset|change|changed|forgot|new) (?:your )?password|password (?:reset|change)|new (?:sign|log)[- ]?in|sign-in attempt|verify (?:your )?(?:identity|device|login))\b/i;
const APPLICATION =
  /\b(?:your (?:job )?application|application (?:received|submitted|status|update|confirmation|acknowledg\w+|for (?:the )?(?:position|role|post))|thank(?:s| you) for (?:applying|your (?:application|interest))|you(?:'ve| have)? applied|applied (?:to|for)|interview (?:invit\w+|schedul\w+|confirm\w+|reminder|call letter)|invitation (?:to|for) (?:an? )?interview|(?:online )?assessment (?:link|invit\w+)|short-?listed|not (?:been )?(?:selected|shortlisted)|regret to inform|offer letter|update on your candidature|your candidature)\b/i;
const REGISTRATION =
  /\b(?:welcome to|thank(?:s| you) for (?:registering|signing up|joining|creating)|registration (?:successful|confirm\w+|complete)|successfully registered|account (?:has been |was )?(?:created|activated)|activate your|confirm your (?:e-?mail|account|registration|subscription)|verify your (?:e-?mail|account)|profile (?:has been )?(?:created|completed)|complete your profile|job alert (?:has been |was )?(?:created|activated|confirmed))\b/i;

/** Matches the subject or sender before any email is opened. Newest first, no spam, trash or sent mail. */
export const RECRUITMENT_QUERY =
  '-in:sent -in:drafts -in:chats {' +
  'subject:job subject:jobs subject:hiring subject:career subject:careers subject:opening subject:openings ' +
  'subject:vacancy subject:vacancies subject:opportunity subject:opportunities subject:internship subject:internships ' +
  'subject:recruitment subject:walkin subject:"walk-in" subject:"off campus" subject:"campus drive" subject:fresher subject:freshers ' +
  'subject:graduate subject:application subject:interview ' +
  'from:careers from:career from:jobs from:job from:jobalerts from:recruitment from:recruiting from:recruiter from:talent from:hiring ' +
  portals.map(([, name]) => 'from:' + name.toLowerCase()).join(' ') +
  ' from:jobs2web from:successfactors from:myworkday from:taleo from:icims from:smartrecruiters from:greenhouse from:lever from:phenom from:darwinbox}';

const LABEL_PREFIX =
  /^(?:careers?|jobs?|career-?site|recruit\w*|talent\w*|hiring|www\d*|e?mail\w*|mailer|news\w*|notif\w*|alerts?|info|click|links?|e|em|m|t|go|my|noreply|no-reply|reply|updates?|apply|sf|global|in|india)$/i;
const SECOND_LEVEL = /^(?:co|com|org|net|ac|gov|edu|gen|ind)$/i;
const knownCase = [
  'LinkedIn',
  'HCLTech',
  'TCS',
  'IBM',
  'HCL',
  'YASH',
  'LTIMindtree',
  'NTT',
  'EY',
  'KPMG',
  'PwC',
  'SAP',
  'CGI',
  'DXC',
  'EPAM',
  'UST',
];
function brand(host: string) {
  const labels = host.toLowerCase().split('.').filter(Boolean);
  labels.pop();
  if (labels.length > 1 && SECOND_LEVEL.test(labels.at(-1)!)) labels.pop();
  const name = labels.reverse().find((label) => !LABEL_PREFIX.test(label)) ?? '';
  return casing(name.replace(/^(?:careers?|jobs?)-?|-?(?:careers?|jobs?)$/g, '') || name);
}
function casing(name: string) {
  const known = knownCase.find((item) => item.toLowerCase() === name.toLowerCase());
  return (
    known ?? name.replace(/[-_]+/g, ' ').replace(/(^|\s)[a-z]/g, (letter) => letter.toUpperCase())
  );
}
const HOST = /(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}/i;
const GENERIC_NAME =
  /\b(?:careers?|jobs?|job alerts?|alerts?|recruit(?:ment|ing|er|ers)?|talent(?: acquisition| community| network| team)?|hiring|human resources|hr|team|no[- ]?reply|do[- ]?not[- ]?reply|notifications?|notifier|updates?|support|portal|site|website|e-?mail|mailer|system|admin|india careers|opportunities|openings)\b/gi;
function cleanName(value: string) {
  const name = value
    .replace(/["<>()[\]|]/g, ' ')
    .replace(/\bvia\b.*$/i, ' ')
    .trim();
  const host = name.match(HOST)?.[0];
  if (host || name.includes('@')) return host && !name.includes('@') ? brand(host) : '';
  const rest = name
    .replace(GENERIC_NAME, ' ')
    .replace(/\s+(?:at|from|by|of|the|-|–|&|:|,)\s*$/i, ' ')
    .replace(/^\s*(?:at|from|by|of|the|-|–|&|:|,)\s+/i, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /[a-z0-9]{2}/i.test(rest) ? rest.slice(0, 160) : '';
}

export function parseSender({ from, subject }: EmailHeaders): Sender | null {
  const address = (
    from.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] ??
    from.match(/[^\s<>"]+@[^\s<>"]+/)?.[0] ??
    ''
  )
    .toLowerCase()
    .slice(0, 320);
  const [local = '', domain = ''] = address.split('@');
  if (!local || !HOST.test(domain)) return null;
  const display = from.includes('<') ? from.slice(0, from.lastIndexOf('<')) : '';
  const portal = portals.find(([host]) => host.test(domain))?.[1];
  const platform = HIRING_PLATFORM.test(domain);
  // "New jobs posted from careers.wipro.com" names the employer even when a platform sent it.
  const site = subject.match(new RegExp('\\b(?:from|at|on)\\s+(' + HOST.source + ')', 'i'))?.[1];
  const siteBrand = site && !HIRING_PLATFORM.test(site.toLowerCase()) ? brand(site) : '';
  const named = cleanName(display);
  const platformNamed =
    platform && !!named && domain.includes(named.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const localName = platform && !words(GENERIC_NAME.source).test(local) ? casing(local) : '';
  const companyName =
    portal ||
    (platformNamed ? '' : casing(named)) ||
    siteBrand ||
    (GENERIC_LOCAL.test(local) ? '' : localName) ||
    brand(domain) ||
    domain;
  return {
    email: address,
    domain,
    companyName: companyName.slice(0, 160),
    portal: !!portal,
    recruiting: !!portal || platform || RECRUITING.test(address) || RECRUITING.test(display),
  };
}
const GENERIC_LOCAL =
  /^(?:no-?_?reply|do-?_?not-?_?reply|notifications?|system|info|support|admin|mailer|alerts?|workflow|careers?|jobs?)/i;
export const sendsForManyCompanies = (domain: string) => HIRING_PLATFORM.test(domain);

export type Triage = 'IGNORE' | 'APPLICATION_UPDATES' | 'REGISTRATION' | 'OPEN';
/** Decides from the sender and subject alone whether an email needs to be opened. */
export function triage(sender: Sender, subject: string): Triage {
  if (PERSONAL_SECURITY.test(subject)) return 'IGNORE';
  if (!sender.recruiting && !JOB_SUBJECT.test(subject)) return 'IGNORE';
  if (APPLICATION.test(subject)) return 'APPLICATION_UPDATES';
  if (REGISTRATION.test(subject)) return 'REGISTRATION';
  return 'OPEN';
}
export const looksLikeAlert = (sender: Sender, subject: string) =>
  sender.recruiting && JOB_SUBJECT.test(subject);

// --- Links -------------------------------------------------------------------------------------

/** Never followed and never stored: account actions, preferences and promotion. */
const BLOCKED_TEXT =
  /\b(?:unsubscribe|opt[- ]?out|manage|preferences?|settings?|edit (?:your )?(?:alert|profile)|(?:update|complete|view|edit) (?:your |my )?(?:profile|resume|cv|account)|delete|stop receiving|log ?in|sign ?in|sign ?up|register|password|verify|confirm|activate|privacy|terms|legal|cookie|contact us|help|support|faq|about us|view (?:this )?(?:e-?mail|message|newsletter)|(?:in|with) (?:your )?browser|forward|refer|share|follow us|facebook|twitter|instagram|youtube|linkedin page|download (?:the )?app|app store|google play|upgrade|premium|(?:see|view|browse|show|search|explore) (?:all|more)\b.*|all jobs|more jobs|search jobs|job search|home ?page|visit (?:our )?(?:web)?site|create (?:a |an )?(?:job )?alert|feedback|survey)\b/i;
const BLOCKED_URL =
  /unsub|opt-?out|\/(?:preferences?|settings?|login|log-in|signin|sign-in|signup|register|password|reset|verify|confirm|activate|logout|account|privacy|terms|legal|help|contact)(?:[/?#.]|$)|manage-?(?:job-?)?(?:alerts?|subscriptions?|preferences?)|job-?alerts?\/|email-?settings|\/(?:talentcommunity|profile)\/(?:manage|subscribe)/i;
const SOCIAL =
  /(?:^|\.)(?:facebook\.com|fb\.me|twitter\.com|x\.com|instagram\.com|youtube\.com|youtu\.be|whatsapp\.com|wa\.me|t\.me|telegram\.me|play\.google\.com|apps\.apple\.com|itunes\.apple\.com|w3\.org|gstatic\.com)$/i;
const CTA =
  /^(?:apply(?: (?:now|here|online|today|for this job))?|(?:view|see|explore|open|check)(?: (?:the |this |full )?(?:job|role|opportunity|opening|position|details?|careers?|description))?(?: details?)?|submit (?:your )?application|read more|know more|learn more|more details?|details?|click here(?: to apply)?|i'?m interested|easy apply|quick apply)\s*[>»→›!.]*$/i;
const ROLE =
  /\b(?:engineers?|engineering|developers?|programmers?|architects?|analysts?|administrators?|admins?|consultants?|managers?|leads?|leaders?|specialists?|associates?|executives?|officers?|directors?|heads?|designers?|testers?|scientists?|technicians?|interns?|internships?|trainees?|apprentices?|graduates?|freshers?|assistants?|coordinators?|supervisors?|advisors?|experts?|professionals?|sde|sdet|swe|devops|qa|full[- ]?stack|front[- ]?end|back[- ]?end|accountants?|writers?|recruiters?|partners?|operators?|agents?|researchers?|teachers?|trainers?|nurses?|sales|support|java|python|react|node|\.net|sap|salesforce|data|cloud|security)\b/i;
const ROLE_NOUN =
  /\b(?:engineers?|developers?|programmers?|architects?|analysts?|administrators?|consultants?|managers?|leads?|specialists?|associates?|executives?|officers?|designers?|testers?|scientists?|technicians?|interns?|internship|trainees?|apprentices?|assistants?|coordinators?|accountants?|writers?|recruiters?|sde|sdet|swe)\b/i;
const TITLE_LABEL = /^\W*(?:job )?(?:title|role|position|designation|profile)\s*[:\-–]+\s*(.+)$/i;
const JOB_PATH =
  /\/(?:jobs?|job-?detail\w*|job-?listings?|jobdescription|job-openings?|careers?|openings?|vacanc(?:y|ies)|positions?|requisitions?|opportunit(?:y|ies)|internships?)\/[^/?#]*[\w%-]*(?:\d|-)|\/job-listings-|\/viewjob|\/rc\/clk|\/jobs\/view\/|\/JobDetail|\/requisition|\/details\/[^/?#]+_[A-Z]*-?\d/i;
/** "/job/Pune/12345/": the number may come later than the word before it. */
const JOB_SECTION =
  /\/(?:jobs?|careers?|openings?|vacanc(?:y|ies)|positions?|requisitions?|opportunit(?:y|ies))\//i;
const JOB_PARAM =
  /^(?:job_?id|jid|jk|gh_jid|req_?id|requisition_?id|job_?req(?:_?id)?|career_job_req_id|currentJobId|pid|vacancy_?id|opening_?id|position_?id|job)$/i;
const JOB_HOST =
  /(?:^|\.)(?:boards\.greenhouse\.io|job-boards\.greenhouse\.io|jobs\.lever\.co|jobs\.ashbyhq\.com|apply\.workable\.com|jobs\.smartrecruiters\.com)$/i;
const TRACKING_PARAM =
  /^(?:utm_.*|trk.*|tracking_?id|ref_?id|lipi|mid(?:token|sig)|otp_?token|eid|e?m?ail_?id|mc_.*|_hs.*|hs.*|fbclid|gclid|igshid|source|src|from|ref|refer(?:rer|er)?|campaign.*|cmp.*|sid|sig|xp_?id|app_?track.*|l|tk|alid|bb|rgtk|uid|user.*|u|recipient.*|contact.*|subscriber.*|key|api_?key|token|access_?token|auth|secret|signature|password|email|hash)$/i;

const jobParam = (url: URL) =>
  [...url.searchParams].find(
    ([key, value]) => JOB_PARAM.test(key) && /\d|[a-f0-9]{8}/i.test(value),
  );
export const isJobUrl = (url: URL) =>
  !BLOCKED_URL.test(url.pathname) &&
  (JOB_HOST.test(url.hostname)
    ? url.pathname.split('/').filter(Boolean).length > 1
    : JOB_PATH.test(url.pathname) ||
      !!jobParam(url) ||
      (JOB_SECTION.test(url.pathname) && !!pathId(url)));

/** Removes tracking and any personal token, so a stored link says nothing about the mailbox. */
export function cleanJobUrl(input: URL) {
  const url = new URL(input.href);
  url.hash = '';
  if (url.protocol === 'http:') url.protocol = 'https:';
  const linkedIn =
    url.hostname.endsWith('linkedin.com') && url.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d+)/);
  if (linkedIn) return new URL('https://www.linkedin.com/jobs/view/' + linkedIn[1]);
  if (pathId(url) && !jobParam(url)) url.search = '';
  else
    for (const key of Array.from(url.searchParams.keys()))
      if (!JOB_PARAM.test(key) && TRACKING_PARAM.test(key)) url.searchParams.delete(key);
  return url;
}
function pathId(url: URL) {
  let path = url.pathname.replace(/\/(?:apply|details?)?\/?$/i, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep the raw path when the encoding is broken.
  }
  return (
    path.match(/_((?:JR|REQ|R)?-?\d{3,}(?:-\d{1,2})?)$/i)?.[1] ??
    path.match(/(?:^|[/-])((?:JR|REQ|R)-?\d{3,})$/i)?.[1] ??
    path.match(/(?:^|[/_-])(\d{4,})(?:-[a-z]{2}[_-][a-z]{2})?$/i)?.[1] ??
    path.match(/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)?.[1] ??
    null
  );
}
export const urlJobId = (url: URL) => (jobParam(url)?.[1] ?? pathId(url))?.slice(0, 160) ?? null;

/** Many trackers carry the real address in the link, so it can be read without opening anything. */
function unwrap(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  for (let i = 0; i < 3; i++) {
    if (!/^https?:$/.test(url.protocol)) return null;
    const inner = isJobUrl(url)
      ? undefined
      : [...url.searchParams.values()].find((value) => /^https?:\/\/[^\s]+$/i.test(value));
    if (!inner) return url;
    try {
      url = new URL(inner);
    } catch {
      return url;
    }
  }
  return url;
}

// --- Body --------------------------------------------------------------------------------------

// Private-use characters mark links inside the text, so each link keeps the lines around it.
const OPEN = '\uE000';
const MID = '\uE001';
const CLOSE = '\uE002';
const MARKS = /[\uE000-\uE002]/g;
// U+034F is a combining mark, so it stands outside the class.
const INVISIBLE = /\u034F|[\u00AD\u200B-\u200F\u2028-\u202E\u2060-\u2064\uFEFF]/g;

function toText(html: string) {
  const links: string[] = [];
  const text = convert(html.replace(MARKS, ''), {
    wordwrap: false,
    limits: { maxInputLength: 2_000_000 },
    formatters: {
      markedLink: (elem, walk, builder) => {
        links.push(String(elem.attribs?.href ?? ''));
        builder.addInline(OPEN + (links.length - 1) + MID, {
          noWordTransform: true,
        });
        walk(elem.children, builder);
        builder.addInline(CLOSE, { noWordTransform: true });
      },
    },
    selectors: [
      { selector: 'a', format: 'markedLink' },
      { selector: 'img', format: 'skip' },
      { selector: 'style', format: 'skip' },
      { selector: 'script', format: 'skip' },
      { selector: '[style*="display:none"]', format: 'skip' },
      { selector: '[style*="display: none"]', format: 'skip' },
      ...[
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'table',
        'tr',
        'td',
        'th',
        'div',
        'p',
        'li',
        'ul',
        'ol',
      ].map((selector) => ({
        selector,
        format: 'block',
        options: { leadingLineBreaks: 1, trailingLineBreaks: 1 },
      })),
    ],
  });
  return { text, links };
}
function plainToText(input: string) {
  const links: string[] = [];
  const lines = input.replace(MARKS, '').split(/\r?\n/);
  const text = lines
    .map((line, i) =>
      line.replace(/<?(https?:\/\/[^\s<>"']+)>?/gi, (_match, raw: string, at: number) => {
        links.push(raw.replace(/[.,;:!?)\]}]+$/, ''));
        // "Title: https://..." or a title on the line above: the link itself has no text.
        const before = line.slice(0, at).trim() || (lines[i - 1] ?? '').trim();
        return (
          OPEN +
          (links.length - 1) +
          MID +
          (before && !/https?:/i.test(before) ? 'Apply' : '') +
          CLOSE
        );
      }),
    )
    .join('\n');
  return { text, links };
}

const COUNTRY =
  'IN|IND|US|USA|UK|GB|SG|AE|UAE|AU|CA|DE|FR|PH|MY|NL|IE|India|United States|United Kingdom|Singapore|Germany|Canada|Australia';
const PLACE = new RegExp(
  "^[\\p{L} .'()/-]{2,60}(?:,\\s*[\\p{L} .'()/-]{2,60}){0,3}" +
    ',\\s*(?:' +
    COUNTRY +
    ')(?:,?\\s*\\d{4,6})?$',
  'u',
);
const EXPERIENCE =
  /\b\d{1,2}(?:\.\d)?\s*(?:(?:-|–|to)\s*\d{1,2}(?:\.\d)?\s*)?\+?\s*(?:years?|yrs?)\b/i;
const isExperience = (line: string) => EXPERIENCE.test(line) && !/\bago\b/i.test(line);
const SALARY =
  /(?:₹|\brs\.?|\binr\b)\s?[\d,.]+[^\n]{0,40}|\b\d[\d.,]*\s*(?:-|–|to)\s*[\d.,]+\s*(?:lpa|lakhs?|lacs?)\b[^\n]{0,20}|\bnot disclosed\b/i;
const isPlace = (line: string) =>
  line.length <= 120 &&
  !/[.!?]$/.test(line) &&
  (PLACE.test(line) ||
    indiaBased(line) ||
    /^(?:remote|hybrid|work from home|onsite|on-site)\b/i.test(line)) &&
  !ROLE.test(line.replace(/\b(?:data|cloud|security|support|sales)\b/gi, ''));

function labelled(lines: string[], label: string, max: number) {
  const pattern = new RegExp('^\\W*(?:' + label + ')\\s*[:\\-–|]+\\s*(.+)$', 'iu');
  for (const [i, line] of lines.entries()) {
    const value = line.match(pattern)?.[1]?.trim();
    if (value) return value.slice(0, max);
    // Two-column layouts put the value in the next cell.
    if (new RegExp('^\\W*(?:' + label + ')\\s*[:\\-–|]*$', 'iu').test(line) && lines[i + 1])
      return lines[i + 1]!.slice(0, max);
  }
  return null;
}

function splitTitle(raw: string) {
  const parts = raw.split(/\s+[-–—|]\s+/);
  const tail = parts.at(-1)!;
  if (parts.length > 1 && isPlace(tail))
    return { title: parts.slice(0, -1).join(' - '), place: tail };
  return { title: raw, place: null };
}

function details(lines: string[], sender: Sender, receivedAt: Date) {
  const block = lines.join('\n');
  const experience =
    labelled(lines, '(?:work |required |total )?exp(?:erience)?(?: required)?', 80) ??
    lines.find((line) => line.length <= 60 && isExperience(line))?.match(EXPERIENCE)?.[0] ??
    null;
  let location = labelled(lines, '(?:job |work )?locations?|city|place of work', 240);
  let companyName = labelled(lines, 'company(?: name)?|employer|organi[sz]ation', 160);
  if (sender.portal) {
    // Portal cards read "Company · City" or put the company directly under the title.
    const pair = lines
      .slice(0, 3)
      .map((line) => line.split(/\s+[·•|–-]\s+/))
      .find((parts) => parts.length === 2 && isPlace(parts[1]!));
    if (pair) {
      companyName ??= pair[0]!.slice(0, 160);
      location ??= pair[1]!.slice(0, 240);
    }
    const first = lines[0];
    if (
      !companyName &&
      first &&
      first.length <= 80 &&
      !/[:?!]|\d{3,}/.test(first) &&
      !isPlace(first) &&
      !isExperience(first) &&
      !SALARY.test(first) &&
      !CTA.test(first) &&
      !BLOCKED_TEXT.test(first) &&
      !/\b(?:ago|today|new|applicants?|posted|recruiting|hiring)\b/i.test(first)
    )
      companyName = first;
  }
  location ??= lines.find((line) => line.length <= 80 && isPlace(line)) ?? null;
  const skills = (
    labelled(
      lines,
      '(?:key |required |primary |must have )?skills?(?: required)?|technolog(?:y|ies)',
      400,
    ) ?? ''
  )
    .split(/[,;|•·]|\s\/\s/)
    .map((skill) => skill.trim())
    .filter((skill) => skill.length > 0 && skill.length <= 40)
    .slice(0, 20);
  const type = block.match(
    /\b(?:(internship)|(full[- ]?time)|(part[- ]?time)|(contract(?:ual)?))\b/i,
  );
  return {
    companyName,
    location,
    experience,
    skills,
    salary:
      labelled(lines, 'salary|ctc|compensation|package|stipend', 80) ??
      block.match(SALARY)?.[0]?.trim() ??
      null,
    employmentType: !type
      ? null
      : type[1]
        ? ('INTERNSHIP' as const)
        : type[2]
          ? ('FULL_TIME' as const)
          : type[3]
            ? ('PART_TIME' as const)
            : ('CONTRACT' as const),
    // A label is required, so an unrelated number is never taken for a job ID.
    externalJobId:
      block.match(
        /\b(?:job|req(?:uisition)?|reference|posting|vacancy)\s*(?:id|no\.?|number|code|#)\s*[:#–-]?\s*([a-z]{0,6}-?\d[\w/-]{1,38})/i,
      )?.[1] ?? null,
    deadline: parseDeadline(block, receivedAt),
  };
}

const MAX_JOBS = 150;
export function extractJobs(
  body: { html: string; text: string },
  sender: Sender,
  receivedAt: Date,
): ParsedJob[] {
  const fromHtml = body.html ? read(toText(body.html), sender, receivedAt) : [];
  return fromHtml.length || !body.text
    ? fromHtml
    : read(plainToText(body.text), sender, receivedAt);
}

type Token = { line: string } | { label: string; url: URL };
function read(
  { text, links }: { text: string; links: string[] },
  sender: Sender,
  receivedAt: Date,
) {
  const tokens: Token[] = [];
  const addLines = (chunk: string) => {
    for (const raw of chunk.split('\n')) {
      const line = raw.replace(MARKS, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
      if (/[\p{L}\d]/u.test(line)) tokens.push({ line });
    }
  };
  let from = 0;
  for (const match of text.matchAll(
    new RegExp(OPEN + '(\\d+)' + MID + '([^' + OPEN + CLOSE + ']*)' + CLOSE, 'g'),
  )) {
    addLines(text.slice(from, match.index));
    from = match.index + match[0].length;
    const url = unwrap(links[Number(match[1])] ?? '');
    const lines = match[2]!
      .split('\n')
      .map((line) => line.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim())
      .filter((line) => /[\p{L}\d]/u.test(line));
    if (!lines.length) continue;
    if (url) tokens.push({ label: lines[0]!, url });
    // A whole card can be one link: its first line is the title and the rest are details.
    for (const line of url ? lines.slice(1) : lines) tokens.push({ line });
  }
  addLines(text.slice(from));

  type Found = {
    title: string;
    url: URL;
    jobUrl: boolean;
    viaButton: boolean;
    before: string[];
    after: string[];
  };
  const found: Found[] = [];
  let pending: string[] = [];
  let current: Found | null = null;
  for (const token of tokens) {
    if ('line' in token) {
      if (current && current.after.length < 14) current.after.push(token.line);
      pending.push(token.line);
      continue;
    }
    const { label, url } = token;
    if (url.href.length > 2048) continue;
    if (SOCIAL.test(url.hostname) || BLOCKED_URL.test(url.pathname)) continue;
    const button = CTA.test(label);
    if (!button && BLOCKED_TEXT.test(label) && !(isJobUrl(url) && ROLE.test(label))) continue;
    const jobUrl = isJobUrl(url);
    if (button) {
      // After a linked title, a button only repeats that job.
      if (current && !current.viaButton) continue;
      const usable = (line: string) =>
        line.length <= 160 && !/[.!?:]$/.test(line) && !isPlace(line);
      const labels = pending.map((line) => usable(line) && TITLE_LABEL.test(line));
      const nouns = pending.map(
        (line) => usable(line) && !/^[^:]{2,30}:/.test(line) && ROLE_NOUN.test(line),
      );
      const at = labels.includes(true) ? labels.lastIndexOf(true) : nouns.lastIndexOf(true);
      if (at < 0 || !(jobUrl || sender.recruiting)) continue;
      current = {
        title: pending[at]!.match(TITLE_LABEL)?.[1] ?? pending[at]!,
        url,
        jobUrl,
        viaButton: true,
        before: pending.slice(at + 1),
        after: [],
      };
    } else {
      if (label.length < 3 || label.length > 200 || (HOST.test(label) && !label.includes(' ')))
        continue;
      if (!(jobUrl || (sender.recruiting && ROLE.test(label)))) continue;
      current = {
        title: label,
        url,
        jobUrl,
        viaButton: false,
        before: [],
        after: [],
      };
    }
    pending = [];
    found.push(current);
    if (found.length >= MAX_JOBS) break;
  }

  const seen = new Set<string>();
  return found.flatMap((item): ParsedJob[] => {
    const url = cleanJobUrl(item.url);
    const { title: named, place } = splitTitle(item.title.replace(/^\d{1,3}[.)]\s+/, ''));
    const title = named.trim().slice(0, 240);
    if (!/\p{L}{2}/u.test(title)) return [];
    // A title link and an image or button link to the same page are one job.
    const key = url.href + '\n' + title.toLowerCase();
    if (seen.has(key)) return [];
    seen.add(key);
    const facts = details([...item.before, ...item.after], sender, receivedAt);
    const direct = item.jobUrl || isLoginWalled(url);
    return [
      {
        ...facts,
        title,
        companyName: facts.companyName ?? (sender.portal ? null : sender.companyName),
        location: place ?? facts.location,
        externalJobId: urlJobId(url) && item.jobUrl ? urlJobId(url) : facts.externalJobId,
        url: url.href,
        direct,
        confidence: (item.jobUrl ? (ROLE.test(title) ? 95 : 80) : 65) - (item.viaButton ? 10 : 0),
      },
    ];
  });
}
