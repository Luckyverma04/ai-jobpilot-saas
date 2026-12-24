import { useSyncExternalStore } from 'react';

/**
 * An admin request refused for want of a two-factor code waits here while the prompt is on screen,
 * and is sent again once the code is accepted.
 */
export type MfaChallenge = 'code' | 'setup';
let challenge: MfaChallenge | null = null;
let held: ((verified: boolean) => void)[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function useMfaChallenge() {
  return useSyncExternalStore(subscribe, () => challenge);
}
export function requireMfaSetup() {
  challenge = 'setup';
  emit();
}
/** Resolves true once a code is accepted; false if dismissed, aborted or nothing can ask. */
export function waitForMfaCode(signal?: AbortSignal): Promise<boolean> {
  if (!listeners.size || signal?.aborted) return Promise.resolve(false);
  challenge = 'code';
  emit();
  return new Promise((resolve) => {
    held.push(resolve);
    signal?.addEventListener('abort', () => resolve(false), { once: true });
  });
}
export function closeMfaChallenge(verified: boolean) {
  challenge = null;
  const waiting = held;
  held = [];
  waiting.forEach((resolve) => resolve(verified));
  emit();
}
