'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Smartphone, X } from 'lucide-react';
import { useInstall } from '@/lib/install';

const HIDDEN_KEY = 'hsdg.installBannerHidden';

/** On a phone's browser: offers the Home Screen app until it is added or waved away. */
export function InstallBanner(): JSX.Element | null {
  const { kind, installed } = useInstall();
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    try {
      setHidden(window.localStorage.getItem(HIDDEN_KEY) === '1');
    } catch {
      setHidden(false);
    }
  }, []);
  if (hidden || installed || kind === null || kind === 'other') return null;
  const hide = (): void => {
    setHidden(true);
    try {
      window.localStorage.setItem(HIDDEN_KEY, '1');
    } catch {
      /* storage refused: it comes back next time */
    }
  };
  return (
    <div className="flex items-center gap-3 border-b border-primary-200 bg-primary-50 py-1.5 pl-4 pr-1.5 text-sm text-primary-800">
      <Smartphone className="h-5 w-5 shrink-0" aria-hidden />
      <Link href="/mobile-app" className="min-w-0 flex-1 py-1.5 font-medium">
        Add Dhvaj to your home screen
      </Link>
      <button
        type="button"
        onClick={hide}
        aria-label="Hide"
        className="flex h-10 w-10 items-center justify-center"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
