'use client';

import { useSyncExternalStore } from 'react';

/** Phones are below Tailwind's `md`: the same line every `max-md:` class uses. */
export const PHONE_QUERY = '(max-width: 767px)';

function subscribe(onChange: () => void): () => void {
  const mq = window.matchMedia?.(PHONE_QUERY);
  mq?.addEventListener?.('change', onChange);
  return () => mq?.removeEventListener?.('change', onChange);
}

/**
 * Whether the portal is on a phone-sized screen. Prefer `max-md:` classes; use
 * this where the phone needs different markup, so inputs, ids and live
 * subscriptions are never on the page twice.
 */
export function useIsPhone(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia?.(PHONE_QUERY)?.matches ?? false,
    () => false,
  );
}
