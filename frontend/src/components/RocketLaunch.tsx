import { useEffect, useId, useSyncExternalStore } from 'react';

let launchVersion = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function shouldAnimateRocket(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    if (window.matchMedia('(pointer: coarse)').matches) return false;
  }
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.hardwareConcurrency === 'number' &&
    navigator.hardwareConcurrency > 0 &&
    navigator.hardwareConcurrency <= 2
  ) {
    return false;
  }
  return true;
}

export function triggerLoginRocket() {
  if (!shouldAnimateRocket()) {
    launchVersion = 0;
    notify();
    return;
  }
  launchVersion += 1;
  notify();
}

export function clearLoginRocket() {
  if (launchVersion === 0) return;
  launchVersion = 0;
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return launchVersion;
}

export function RocketLaunch() {
  const version = useSyncExternalStore(subscribe, getSnapshot, () => 0);
  const gradientId = useId().replace(/:/g, '');

  useEffect(() => {
    if (version === 0) return;
    const timer = window.setTimeout(() => {
      if (launchVersion === version) clearLoginRocket();
    }, 1300);
    return () => window.clearTimeout(timer);
  }, [version]);

  if (version === 0) return null;

  return (
    <div
      key={version}
      data-testid="login-rocket-launch"
      data-status="launching"
      aria-hidden="true"
      className="rocket-launch-overlay"
    >
      <div
        className="rocket-launch-vessel"
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget && launchVersion === version) clearLoginRocket();
        }}
      >
        <svg viewBox="0 0 120 180" width="96" height="144" fill="none">
          <defs>
            <linearGradient id={gradientId + 'body'} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#ffffff" />
              <stop offset="65%" stopColor="#e0e7ff" />
              <stop offset="100%" stopColor="#a5b4fc" />
            </linearGradient>
            <linearGradient id={gradientId + 'flame'} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#fef08a" />
              <stop offset="55%" stopColor="#f59e0b" />
              <stop offset="100%" stopColor="#ef4444" stopOpacity="0" />
            </linearGradient>
          </defs>
          {/* Exhaust plume */}
          <path
            d="M49 124 C45 142 52 162 60 176 C68 162 75 142 71 124 Z"
            fill={'url(#' + gradientId + 'flame)'}
          />
          {/* Left & Right Fins */}
          <path d="M40 94 L22 122 L43 116 Z" fill="#6d28d9" />
          <path d="M80 94 L98 122 L77 116 Z" fill="#4338ca" />
          {/* Thruster nozzle */}
          <path d="M48 118 L72 118 L68 126 L52 126 Z" fill="#312e81" />
          {/* Rocket Body */}
          <path
            d="M60 14 C78 36 82 72 78 118 L42 118 C38 72 42 36 60 14 Z"
            fill={'url(#' + gradientId + 'body)'}
            stroke="#4338ca"
            strokeWidth="2.5"
          />
          {/* Nose Cone Accent */}
          <path d="M60 14 C69 25 74 36 76 46 L44 46 C46 36 51 25 60 14 Z" fill="#4338ca" />
          {/* Teal Speed Band */}
          <rect x="44" y="96" width="32" height="7" rx="3.5" fill="#2dd4bf" />
          {/* Porthole Window */}
          <circle cx="60" cy="68" r="11" fill="#312e81" />
          <circle cx="60" cy="68" r="7.5" fill="#5eead4" />
          <circle cx="57.5" cy="65.5" r="2.2" fill="#ffffff" />
        </svg>
      </div>
    </div>
  );
}
