/**
 * Error monitoring scrubber, shared by the server and the browser.
 *
 * It is an allowlist: a NEW event is built from the few fields named here and everything else
 * (user, headers, cookies, bodies, contexts, extra, breadcrumbs, local variables, source
 * lines) is dropped. Not exported from the package index, so it stays out of the main bundle.
 */
type Fields = Record<string, unknown>;
type Minimize = (value: string) => string;

export const MAX_MONITORING_TEXT = 1000;

const object = (value: unknown): Fields =>
  value && typeof value === 'object' ? (value as Fields) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const number = (value: unknown) => (typeof value === 'number' ? value : undefined);
const word = (value: unknown, max = 100) => {
  const found = text(value);
  return found && /^[\w.@+:/-]+$/.test(found) ? found.slice(0, max) : undefined;
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** A URL path without query or fragment; segments that look like identifiers become ":id". */
export function maskPath(value: string): string {
  const path = value
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '')
    .split(/[?#]/)[0]!
    .slice(0, 500);
  const masked = path.split('/').map((segment) => {
    let plain = segment;
    try {
      plain = decodeURIComponent(segment);
    } catch {
      return ':id';
    }
    const identifier =
      !/^[\w.:~-]*$/.test(plain) ||
      UUID.test(plain) ||
      /^\d+$/.test(plain) ||
      (plain.length >= 16 && /\d/.test(plain)) ||
      plain.length >= 32;
    return identifier ? ':id' : plain;
  });
  return masked.join('/') || '/';
}

/** A quoted code name such as 'title' stays; any other quoted text is removed. */
const keepNames = (match: string, quote: string, inner: string, end: string) =>
  end && /^[A-Za-z_$][\w$.]{0,40}(\(\))?$/.test(inner) ? match : quote + '[removed]' + end;

/**
 * One short line with identifiers and secrets removed. Only the first line is kept because
 * later lines of a library error often repeat the input that caused it.
 */
export function scrubText(value: string, minimize: Minimize = (v) => v): string {
  const line = value.split(/\r?\n/).find((part) => part.trim()) ?? '';
  return (
    minimize(line.trim().slice(0, 4000))
      // Text quoted back by a parser or validator is usually the user's own input.
      .replace(/(\bwith value:).*$/i, '$1 [removed]')
      .replace(/(["`])([^"`]*)(\1|$)/g, keepNames)
      .replace(/(?<![A-Za-z0-9])(')([^']*)(')(?![A-Za-z0-9])/g, keepNames)
      .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi, '$1 [secret]')
      .replace(/\b(cookie|authorization|set-cookie)\s*[:=].*$/i, '$1: [removed]')
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, '[link]')
      .replace(/[?#][\w.%[\]-]+=[^\s"'<>]*/g, '')
      .replace(/[\w.%+-]+(@|%40)[\w-]+(\.[\w-]+)+/g, '[email]')
      .replace(new RegExp(UUID.source, 'gi'), '[id]')
      .replace(/\beyJ[\w-]+\.[\w-]+(\.[\w-]+)?/g, '[secret]')
      .replace(
        /\b(token|password|passwd|secret|api[_-]?key|session|otp|code)(\s*[:=]\s*)[^\s,;&]+/gi,
        '$1$2[secret]',
      )
      .replace(/\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{20,}\b/g, '[secret]')
      .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, '[id]')
      .replace(/\+?\d[\d ().-]{6,}\d/g, '[number]')
      .slice(0, MAX_MONITORING_TEXT)
  );
}

function fileName(value: unknown): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  const bare = raw.split(/[?#]/)[0]!.slice(0, 300);
  if (/^[^\s@]+\.[cm]?[jt]sx?$/.test(bare) || /^node:[\w/]+$/.test(bare)) return bare;
  return /^https?:\/\//i.test(bare) ? maskPath(bare) : undefined;
}

function frames(stacktrace: unknown) {
  return list(object(stacktrace).frames)
    .slice(-50)
    .map((entry) => {
      const frame = object(entry);
      const fn = text(frame.function);
      return {
        filename: fileName(frame.filename),
        function: fn && /^[\w$.<>?#/[\] ]{1,120}$/.test(fn) ? fn : undefined,
        lineno: number(frame.lineno),
        colno: number(frame.colno),
        in_app: typeof frame.in_app === 'boolean' ? frame.in_app : undefined,
      };
    })
    // A line of a multi-line message can look like a stack frame. Real frames have a position.
    .filter((frame) => frame.lineno !== undefined && (frame.filename || frame.function));
}

export function scrubEvent(input: object, minimize?: Minimize) {
  const event = input as Fields;
  const clean = (value: unknown) => {
    const found = text(value);
    return found === undefined ? undefined : scrubText(found, minimize);
  };
  const tags = object(event.tags);
  const request = object(event.request);
  const url = text(request.url);
  const sdk = object(event.sdk);
  const values = list(object(event.exception).values)
    .slice(-5)
    .map((entry) => {
      const error = object(entry);
      return {
        type: text(error.type)
          ?.replace(/[^\w.$ ]/g, '')
          .slice(0, 100),
        value: clean(error.value),
        stacktrace: { frames: frames(error.stacktrace) },
      };
    });
  const requestId = text(tags.requestId);
  const route = text(tags.route);
  return {
    // Marks an error event for the SDK types.
    type: undefined,
    event_id: word(event.event_id),
    timestamp: number(event.timestamp),
    level: word(event.level) as 'error' | undefined,
    platform: word(event.platform),
    release: word(event.release),
    environment: word(event.environment),
    // Asks Sentry not to record the sender's IP address.
    sdk: { name: word(sdk.name), version: word(sdk.version), settings: { infer_ip: 'never' as const } },
    message: clean(event.message),
    exception: values.length ? { values } : undefined,
    tags: {
      ...(requestId && UUID.test(requestId) ? { requestId } : {}),
      ...(route ? { route: maskPath(route) } : {}),
    },
    request: url
      ? { method: word(request.method, 10), url: maskPath(url) }
      : undefined,
  };
}
