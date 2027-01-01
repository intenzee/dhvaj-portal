'use client';

import { useCallback, useEffect, useState } from 'react';
import { Fingerprint } from 'lucide-react';
import { isLockDue, markSeen, readSeen, savedLock, unlock } from '@/lib/app-lock';
import { Button } from '../ui';

/**
 * Whether the app is waiting for the phone's fingerprint, face or PIN. True
 * when it is opened, and after five minutes away, for someone who turned the
 * lock on.
 */
export function useAppLock(userId: string | undefined): { locked: boolean; open: () => void } {
  const [state, setState] = useState<{ user?: string; open: boolean }>({ open: true });
  let open = state.open;
  if (state.user !== userId) {
    // Worked out while rendering, and used in this same render: nothing behind
    // the lock is ever painted or fetched.
    open = !userId || !savedLock(userId) || !isLockDue(readSeen(), Date.now());
    setState({ user: userId, open });
  }

  useEffect(() => {
    if (!userId || !open) return;
    const stamp = (): void => markSeen();
    const lockIfDue = (): boolean => {
      const due = !!savedLock(userId) && isLockDue(readSeen(), Date.now());
      if (due) setState({ user: userId, open: false });
      return due;
    };
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') stamp();
      else lockIfDue();
    };
    // In front for long: a reload should not ask again. A phone that slept with the
    // app in front may run this before anything else, so it asks first too.
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !lockIfDue()) stamp();
    }, 60_000);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [userId, open]);

  return {
    locked: !open,
    open: useCallback(() => setState((s) => ({ ...s, open: true })), []),
  };
}

export function LockScreen({
  userId,
  name,
  onOpen,
  onSignOut,
}: {
  userId: string;
  name: string;
  onOpen: () => void;
  onSignOut: () => void;
}): JSX.Element {
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const ask = useCallback(async () => {
    const lock = savedLock(userId);
    if (!lock) return onOpen();
    setBusy(true);
    const ok = await unlock(lock);
    setBusy(false);
    if (ok) onOpen();
    else setFailed(true);
  }, [userId, onOpen]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="App locked"
      className="fixed inset-0 z-[2000] flex flex-col items-center justify-center gap-2 bg-canvas px-8 pb-[env(safe-area-inset-bottom)] text-center text-ink"
    >
      <div className="mb-3 flex h-16 w-16 items-center justify-center rounded-2xl bg-primary-600 text-3xl font-black text-white">
        D
      </div>
      <h1 className="text-xl font-bold">Dhvaj is locked</h1>
      <p className="text-sm text-ink-muted">{name}</p>
      <Button className="mt-6 w-full max-w-xs" disabled={busy} onClick={() => void ask()}>
        <Fingerprint className="h-5 w-5" aria-hidden />
        {busy ? 'Waiting for your phone…' : 'Unlock'}
      </Button>
      {failed && (
        <p role="alert" className="mt-2 max-w-xs text-sm text-ink-muted">
          That did not work. Try again, or sign out and sign in with your password.
        </p>
      )}
      <Button variant="ghost" className="mt-1" onClick={onSignOut}>
        Sign out
      </Button>
    </div>
  );
}
