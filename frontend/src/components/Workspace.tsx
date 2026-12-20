import { useEffect, useRef, useSyncExternalStore, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ActivityInput } from '@jobpilot/shared';
import { authorized, useSession } from '@/api/client';

const eventName = 'pilot:activity';
export function track(action: (typeof ActivityInput._output)['action']) {
  window.dispatchEvent(new CustomEvent(eventName, { detail: action }));
}
export function ActivityTracker() {
  const { pathname } = useLocation(),
    user = useSession(),
    last = useRef('');
  useEffect(() => {
    if (!user) return;
    function send(action: unknown) {
      const payload = ActivityInput.safeParse({ route: pathname, action });
      if (payload.success)
        void authorized('/activity', 'POST', payload.data).catch(() => undefined);
    }
    const key = user.id + pathname;
    if (last.current !== key) {
      last.current = key;
      send('visit');
    }
    let timer: number | undefined;
    function listener(e: Event) {
      const action = (e as CustomEvent).detail;
      if (action === 'filter') {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => send('filter'), 400);
      } else send(action);
    }
    window.addEventListener(eventName, listener);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener(eventName, listener);
    };
  }, [pathname, user?.id]);
  return null;
}
const defaults = { alerts: true, priority: true, compact: false, india: false };
function subscribe(fn: () => void) {
  window.addEventListener('pilot:settings', fn);
  window.addEventListener('storage', fn);
  return () => {
    window.removeEventListener('pilot:settings', fn);
    window.removeEventListener('storage', fn);
  };
}
export function useOptions() {
  const user = useSession(),
    key = user?.id ? 'jobpilot:display:' + user.id : null;
  const raw = useSyncExternalStore(subscribe, () => {
    if (!key) return null;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  });
  const options = { ...defaults };
  try {
    const saved = JSON.parse(raw || '{}');
    for (const k of Object.keys(defaults) as (keyof typeof defaults)[])
      if (typeof saved[k] === 'boolean') options[k] = saved[k];
  } catch {
    /* reset invalid preferences */
  }
  function change(k: keyof typeof defaults) {
    if (!key) return false;
    try {
      localStorage.setItem(key, JSON.stringify({ ...options, [k]: !options[k] }));
      window.dispatchEvent(new Event('pilot:settings'));
      track('settings');
      return true;
    } catch {
      return false;
    }
  }
  return { options, change };
}
export function WorkspaceSettings() {
  const { options, change } = useOptions(),
    [failed, setFailed] = useState(false);
  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-5 text-card-foreground backdrop-blur-md">
      <h2 className="text-lg font-semibold text-foreground">Workspace preferences</h2>
      <p className="text-sm text-muted-foreground">
        Saved for this account in this browser. Feed defaults apply when you reopen Jobs or Matches.
      </p>
      {(
        [
          [
            'priority',
            'Prioritize target roles and location',
            'Turn off for newest jobs and highest match scores.',
          ],
          [
            'india',
            'Start with India & Remote India',
            'Open both feeds with the India filter selected.',
          ],
          ['alerts', 'Show unread alerts', 'Keep the inbox available even when alerts are muted.'],
          ['compact', 'Compact job cards', 'Hide description previews to see more jobs.'],
        ] as const
      ).map(([key, name, help]) => (
        <label
          key={key}
          className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-border/60 bg-muted/50 p-3 text-sm"
        >
          <span>
            <strong className="block text-foreground">{name}</strong>
            <span className="text-muted-foreground">{help}</span>
          </span>
          <input
            className="size-5 shrink-0 accent-primary"
            type="checkbox"
            checked={options[key]}
            onChange={() => setFailed(!change(key))}
          />
        </label>
      ))}
      {failed && (
        <p role="alert">Browser storage is unavailable. Allow site data to save changes.</p>
      )}
      <Link
        to="/preferences"
        className="inline-block text-sm font-semibold text-primary underline"
      >
        Edit target roles and experience levels
      </Link>
      <p className="text-xs text-muted-foreground">
        Admins can review recent page visits, action types and device category for 30 days. Search
        terms and form contents are excluded.
      </p>
    </section>
  );
}
