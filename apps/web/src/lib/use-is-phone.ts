'use client';

import { useSyncExternalStore } from 'react';

/** Phones are below Tailwind's `md`: the same line every `max-md:` class uses. */
export const PHONE_QUERY = '(max-width: 767px)';

/** A phone or tablet whichever way it is held; not a computer, even one with a touch screen. */
export const TOUCH_QUERY = '(pointer: coarse)';

const subscribeTo =
  (query: string) =>
  (onChange: () => void): (() => void) => {
    const mq = window.matchMedia?.(query);
    mq?.addEventListener?.('change', onChange);
    return () => mq?.removeEventListener?.('change', onChange);
  };
const subscribePhone = subscribeTo(PHONE_QUERY);
const subscribeTouch = subscribeTo(TOUCH_QUERY);

/**
 * Whether the portal is on a phone-sized screen. Prefer `max-md:` classes; use
 * this where the phone needs different markup, so inputs, ids and live
 * subscriptions are never on the page twice.
 */
export function useIsPhone(): boolean {
  return useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia?.(PHONE_QUERY)?.matches ?? false,
    () => false,
  );
}

/**
 * Whether this is a phone or tablet, at any width: for what its browser cannot
 * do (a PDF inside a page, a window opened after a wait), not for layout.
 */
export function useIsTouch(): boolean {
  return useSyncExternalStore(
    subscribeTouch,
    () => window.matchMedia?.(TOUCH_QUERY)?.matches ?? false,
    () => false,
  );
}
