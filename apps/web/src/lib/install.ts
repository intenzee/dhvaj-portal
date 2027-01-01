'use client';

import { useEffect, useState } from 'react';

/** Chrome's offer to install the portal as an app (Android, and desktop Chrome / Edge). */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

declare global {
  interface Window {
    /** Kept by the inline script in app/layout.tsx: the offer can come before React is up. */
    __dhvajInstall?: InstallPromptEvent | null;
  }
}

/** Sent by that script when the offer arrives, and here once it is used. */
export const INSTALL_EVENT = 'dhvaj:install';

export type PhoneKind = 'ios' | 'android' | 'other';

/** iPhone, iPad (which calls itself a Mac with a touch screen), Android, or neither. Pure — tested. */
export function phoneKind(userAgent: string, touchPoints = 0): PhoneKind {
  if (/iPad|iPhone|iPod/.test(userAgent)) return 'ios';
  if (/Macintosh/.test(userAgent) && touchPoints > 1) return 'ios';
  return /Android/.test(userAgent) ? 'android' : 'other';
}

export function isIos(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    phoneKind(navigator.userAgent, navigator.maxTouchPoints) === 'ios'
  );
}

/** Opened from the Home Screen icon rather than in a browser tab. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches === true ||
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

export interface InstallState {
  /** Null until the page is up in the browser. */
  kind: PhoneKind | null;
  installed: boolean;
  /** The browser can add the app in one tap. */
  canPrompt: boolean;
  install: () => Promise<boolean>;
}

export function useInstall(): InstallState {
  const [state, setState] = useState<Omit<InstallState, 'install'>>({
    kind: null,
    installed: false,
    canPrompt: false,
  });
  useEffect(() => {
    const read = (): void =>
      setState({
        kind: phoneKind(navigator.userAgent, navigator.maxTouchPoints),
        installed: isStandalone(),
        canPrompt: !!window.__dhvajInstall,
      });
    read();
    window.addEventListener(INSTALL_EVENT, read);
    return () => window.removeEventListener(INSTALL_EVENT, read);
  }, []);

  const install = async (): Promise<boolean> => {
    const offer = window.__dhvajInstall;
    if (!offer) return false;
    await offer.prompt();
    const { outcome } = await offer.userChoice;
    // An offer works once; the browser sends a new one if it still applies.
    window.__dhvajInstall = null;
    window.dispatchEvent(new Event(INSTALL_EVENT));
    return outcome === 'accepted';
  };
  return { ...state, install };
}
