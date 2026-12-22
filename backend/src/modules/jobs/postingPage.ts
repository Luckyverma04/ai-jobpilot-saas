import { convert } from 'html-to-text';

const LOGIN_WALLED_HOSTS =
  /(?:^|\.)(?:linkedin\.com|lnkd\.in|naukri\.com|wellfound\.com|angel\.co|instahyre\.com|foundit\.in|monsterindia\.com|glassdoor\.com|indeed\.com)$/i;
/** Boards we never request, whether linked directly or reached through a redirect. */
export const isLoginWalled = (url: URL) =>
  LOGIN_WALLED_HOSTS.test(url.hostname.replace(/\.+$/, ''));

type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined => {
  const first = Array.isArray(value) ? value[0] : value;
  return first && typeof first === 'object' ? (first as Json) : undefined;
};
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const isPosting = (value: unknown): value is Json =>
  !!value &&
  typeof value === 'object' &&
  [(value as Json)['@type']].flat().includes('JobPosting');

/** Reads schema.org JobPosting data, falling back to the page title and visible text. */
export function parsePosting(html: string, url: URL) {
  const titleTag =
    html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)?.[1] ??
    html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] ??
    '';
  const siteName =
    html.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i)?.[1] ??
    url.hostname.replace(/^www\./, '');
  let posting: Json | undefined;
  for (const script of html.matchAll(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      const parsed = JSON.parse(script[1]!) as unknown;
      const graph = object(parsed)?.['@graph'];
      const items: unknown[] = Array.isArray(graph) ? graph : [parsed].flat();
      posting = items.find(isPosting);
      if (posting) break;
    } catch {
      continue;
    }
  }
  const address = object(object(posting?.jobLocation)?.address);
  const place = [address?.addressLocality, address?.addressRegion, address?.addressCountry]
    .map((part) => text(part) || text(object(part)?.name))
    .filter((part) => part.trim())
    .join(', ');
  const clean = (value: string) => convert(value, { wordwrap: false }).trim();
  const title = clean(text(posting?.title));
  const companyName = clean(text(object(posting?.hiringOrganization)?.name));
  return {
    /** The page itself declares a complete job, so its fields can be trusted as they are. */
    structured: !!(title && companyName && text(posting?.description)),
    title: (title || clean(titleTag)).slice(0, 240),
    companyName: (companyName || clean(siteName)).slice(0, 160),
    location: place ? place.slice(0, 240) : null,
    description: clean(text(posting?.description) || html).slice(0, 140000),
    datePosted: text(posting?.datePosted) || null,
    validThrough: text(posting?.validThrough) || null,
  };
}
