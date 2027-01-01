'use client';

import { useEffect, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';
import { parentPath, screenName, stepTrail } from '@/lib/phone-nav';

/** Screens opened since the app was: Back has somewhere to go once there is more than one. */
let trail: string[] = [];

/**
 * The phone's top bar. An app on the Home Screen has no browser Back button,
 * so every screen that is not a tab carries its own.
 */
export function PhoneTopBar({
  pathname,
  root,
  children,
}: {
  pathname: string;
  /** One of the bottom bar's own screens: shows the name, not Back. */
  root: boolean;
  children: ReactNode;
}): JSX.Element {
  const router = useRouter();
  useEffect(() => {
    trail = stepTrail(trail, pathname);
  }, [pathname]);

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-1 border-b border-line-strong bg-surface pl-2 pr-1.5 pt-[env(safe-area-inset-top)] [box-sizing:content-box]">
      {root ? (
        <Link href="/?landing=1" className="flex items-center gap-2 px-2" aria-label="Home">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-600 text-sm font-black text-white">
            D
          </span>
          <span className="text-lg font-bold tracking-tight text-ink">Dhvaj</span>
        </Link>
      ) : (
        <button
          type="button"
          onClick={() => (trail.length > 1 ? router.back() : router.replace(parentPath(pathname)))}
          className="flex h-11 min-w-0 items-center gap-0.5 rounded-lg pr-2 text-[15px] font-semibold text-ink active:bg-surface-sunken"
          aria-label="Back"
        >
          <ChevronLeft className="h-6 w-6 shrink-0 text-primary-600" aria-hidden />
          <span className="truncate">{screenName(pathname) || 'Back'}</span>
        </button>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-0.5 [&>a]:flex [&>a]:h-11 [&>a]:w-11 [&>a]:items-center [&>a]:justify-center [&>button]:flex [&>button]:h-11 [&>button]:w-11 [&>button]:items-center [&>button]:justify-center">
        {children}
      </div>
    </header>
  );
}
