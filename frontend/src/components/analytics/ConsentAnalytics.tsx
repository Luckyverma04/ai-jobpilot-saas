import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { AnalyticsEventType } from '@jobpilot/shared';
import { Button } from '@/components/ui/button';

export const ANALYTICS_CONSENT_KEY = 'jobpilot-analytics-consent';
export type AnalyticsConsentState = 'accepted' | 'declined' | null;

export function readAnalyticsConsent(): AnalyticsConsentState {
  try {
    const raw = localStorage.getItem(ANALYTICS_CONSENT_KEY);
    if (raw === 'accepted' || raw === 'declined') return raw;
  } catch {
    // Storage unavailable
  }
  return null;
}

export function writeAnalyticsConsent(value: 'accepted' | 'declined') {
  try {
    localStorage.setItem(ANALYTICS_CONSENT_KEY, value);
  } catch {
    // Storage unavailable
  }
}

function endpointUrl() {
  const base = import.meta.env.VITE_API_BASE_URL?.trim() || '/api/v1';
  return base.replace(/\/$/, '') + '/analytics/events';
}

export function sendConsentAnalytics(eventType: AnalyticsEventType, rawPath: string) {
  if (readAnalyticsConsent() !== 'accepted') return;
  const cleanPath = (rawPath.split('?')[0]?.split('#')[0] ?? '/').trim() || '/';
  const payload = JSON.stringify({ eventType, path: cleanPath });
  const url = endpointUrl();

  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const ok = navigator.sendBeacon(
        url,
        new Blob([payload], { type: 'application/json' }),
      );
      if (ok) return;
    }
  } catch {
    // Fall through cleanly
  }

  if (typeof fetch === 'function') {
    void fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  }
}

export function ConsentAnalytics() {
  const { pathname } = useLocation();
  const [consent, setConsent] = useState<AnalyticsConsentState>(() => readAnalyticsConsent());

  useEffect(() => {
    if (consent === 'accepted') {
      sendConsentAnalytics('PAGE_VIEW', pathname);
    }
  }, [consent, pathname]);

  if (consent !== null) return null;

  return (
    <div className="px-4 py-2">
      <aside
        aria-label="Analytics consent"
        className="mx-auto max-w-4xl rounded-2xl border border-border bg-card/95 p-4 text-card-foreground shadow-sm"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1 text-xs">
            <p className="font-semibold text-foreground">Optional anonymous page counts</p>
            <p className="text-muted-foreground">
              Help improve onboarding with first-party path counts only. No user ID, IP, query
              params, or third-party scripts. Kept 90 days max.{' '}
              <a href="/privacy" className="underline underline-offset-2 text-primary">
                Privacy Policy
              </a>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px] px-4"
              onClick={() => {
                writeAnalyticsConsent('declined');
                setConsent('declined');
              }}
            >
              Decline
            </Button>
            <Button
              type="button"
              variant="default"
              className="min-h-[44px] px-4"
              onClick={() => {
                writeAnalyticsConsent('accepted');
                setConsent('accepted');
              }}
            >
              Accept
            </Button>
          </div>
        </div>
      </aside>
    </div>
  );
}
