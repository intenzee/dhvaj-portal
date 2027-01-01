'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { LayoutGrid, MessageCircle, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import type { PhoneTab } from '@/lib/phone-nav';
import { ChatButton } from '../chat/chat-button';
import { NavCount } from '../nav-count';

function Tab({
  href,
  label,
  icon: Icon,
  on,
  children,
}: {
  href: string;
  label: string;
  icon: LucideIcon;
  on: boolean;
  children?: React.ReactNode;
}): JSX.Element {
  return (
    <Link
      href={href}
      aria-current={on ? 'page' : undefined}
      // Tapping the tab you are on goes back to its top, as in any app.
      onClick={() => on && window.scrollTo({ top: 0, behavior: 'smooth' })}
      className={cn(
        'relative flex flex-1 flex-col items-center justify-center gap-0.5 text-[11px] font-medium',
        on ? 'text-primary-600' : 'text-ink-muted',
      )}
    >
      <span className="relative">
        <Icon className="h-6 w-6" strokeWidth={on ? 2.4 : 1.9} aria-hidden />
        <span className="absolute -top-1 left-3.5 flex">{children}</span>
      </span>
      {label}
    </Link>
  );
}

/** Home · two by role · Chat · More — always one tap away on a phone. */
export function BottomBar({
  tabs,
  active,
  pathname,
}: {
  tabs: PhoneTab[];
  /** The tab the screen belongs to; null puts it under More. */
  active: string | null;
  pathname: string;
}): JSX.Element {
  // What floats above the page (toasts, save bars) keeps clear of the bar.
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--bottom-bar', 'calc(3.75rem + env(safe-area-inset-bottom))');
    return () => void root.style.removeProperty('--bottom-bar');
  }, []);
  const chat = pathname.startsWith('/chat');
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-30 flex h-[3.75rem] border-t border-line-strong bg-surface pb-[env(safe-area-inset-bottom)] [box-sizing:content-box]"
    >
      {tabs.map((t) => (
        <Tab key={t.href} {...t} on={!chat && active === t.href}>
          {t.badge && <NavCount badge={t.badge} />}
        </Tab>
      ))}
      <ChatButton
        render={(unread) => (
          <Tab href="/chat" label="Chat" icon={MessageCircle} on={chat}>
            {unread > 0 && (
              <span
                className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[#25D366] px-1 text-[10px] font-semibold text-white"
                aria-label={`${unread} unread`}
              >
                {unread > 99 ? '99+' : unread}
              </span>
            )}
          </Tab>
        )}
      />
      <Tab href="/more" label="More" icon={LayoutGrid} on={!chat && active === null} />
    </nav>
  );
}
