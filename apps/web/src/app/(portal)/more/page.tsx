'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  ChevronRight,
  Fingerprint,
  HelpCircle,
  KeyRound,
  LogOut,
  MessageSquarePlus,
  Moon,
  RefreshCw,
  Smartphone,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '@/lib/auth';
import { lockAvailable, savedLock, turnLockOff, turnLockOn } from '@/lib/app-lock';
import { useInstall } from '@/lib/install';
import { visibleNavSections } from '@/lib/nav';
import { initials, roleLabel } from '@/lib/principal';
import { useTheme, type ThemeChoice } from '@/lib/theme';
import { useToast } from '@/lib/toast';
import { useCreateActions, useNavOptions } from '@/lib/use-nav';
import { ChangePasswordModal } from '@/components/change-password-modal';
import { HelpPanel } from '@/components/help/help-panel';
import { NewQuickTaskModal } from '@/components/quick-tasks/new-quick-task-modal';
import { NavCount } from '@/components/nav-count';
import { Card } from '@/components/ui';

const ROW =
  'flex min-h-[3.25rem] w-full items-center gap-3.5 px-4 py-2 text-left text-[15px] text-ink active:bg-surface-raised';

function Group({ title, children }: { title?: string; children: ReactNode }): JSX.Element {
  return (
    <section className="mt-5">
      {title && (
        <h2 className="mb-1.5 px-1 text-xs font-semibold uppercase tracking-wide text-ink-faint">
          {title}
        </h2>
      )}
      <Card className="divide-y divide-line overflow-hidden">{children}</Card>
    </section>
  );
}

function RowIcon({ icon: Icon }: { icon: LucideIcon }): JSX.Element {
  return <Icon className="h-5 w-5 shrink-0 text-primary-600" aria-hidden />;
}

/** Everything that is not in the phone's bottom bar: the whole menu, and this phone's settings. */
export default function MorePage(): JSX.Element | null {
  const { principal, logout } = useAuth();
  const options = useNavOptions();
  const { installed } = useInstall();
  const { choice, setChoice } = useTheme();
  const [help, setHelp] = useState(false);
  const [password, setPassword] = useState(false);
  const [composing, setComposing] = useState(false);
  if (!principal) return null;

  return (
    <div className="mx-auto max-w-2xl">
      <div className="flex items-center gap-3.5 px-1">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary-600 font-semibold text-white">
          {initials(principal.displayName)}
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-lg font-bold text-ink">{principal.displayName}</h1>
          <p className="truncate text-sm text-ink-muted">
            {roleLabel(principal.effectiveRole)} · {principal.officeCode}
          </p>
        </div>
      </div>

      <CreateRows onTask={() => setComposing(true)} />

      {visibleNavSections(principal, options).map((s, i) => (
        <Group key={s.title ?? i} title={s.title ?? 'Your work'}>
          {s.items.map((item) => (
            <Link key={item.href} href={item.href} className={ROW}>
              <RowIcon icon={item.icon} />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.badge && options.workLinks && <NavCount badge={item.badge} />}
              <ChevronRight className="h-4 w-4 shrink-0 text-ink-faint" aria-hidden />
            </Link>
          ))}
        </Group>
      ))}

      <Group title="This phone">
        {!installed && (
          <Link href="/mobile-app" className={ROW}>
            <RowIcon icon={Smartphone} />
            <span className="flex-1">Add mobile app</span>
            <ChevronRight className="h-4 w-4 shrink-0 text-ink-faint" aria-hidden />
          </Link>
        )}
        <LockRow userId={principal.userId} email={principal.email} name={principal.displayName} />
        <label className={ROW}>
          <RowIcon icon={Moon} />
          <span className="flex-1">Appearance</span>
          <select
            value={choice}
            onChange={(e) => setChoice(e.target.value as ThemeChoice)}
            className="rounded-lg border border-line-strong bg-surface px-2 py-1.5 text-ink"
          >
            <option value="system">Same as phone</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <button type="button" className={ROW} onClick={() => window.location.reload()}>
          <RowIcon icon={RefreshCw} />
          Reload the app
        </button>
      </Group>

      <Group title="Account">
        <button type="button" className={ROW} onClick={() => setHelp(true)}>
          <RowIcon icon={HelpCircle} />
          Help
        </button>
        {principal.authMethod === 'password' && (
          <button type="button" className={ROW} onClick={() => setPassword(true)}>
            <RowIcon icon={KeyRound} />
            Change password
          </button>
        )}
        <button type="button" className={ROW} onClick={() => logout()}>
          <LogOut className="h-5 w-5 shrink-0 text-danger-600" aria-hidden />
          <span className="text-danger-600">Sign out</span>
        </button>
      </Group>

      <HelpPanel open={help} onClose={() => setHelp(false)} />
      {password && <ChangePasswordModal onClose={() => setPassword(false)} />}
      {composing && <NewQuickTaskModal onClose={() => setComposing(false)} />}
    </div>
  );
}

function CreateRows({ onTask }: { onTask: () => void }): JSX.Element | null {
  const { principal } = useAuth();
  const { actions, mayTask } = useCreateActions(principal!);
  if (!mayTask && actions.length === 0) return null;
  const look =
    'flex flex-1 flex-col items-center gap-1.5 rounded-xl border border-line-strong bg-surface px-2 py-3 text-center text-[13px] font-medium text-ink active:bg-surface-raised';
  return (
    <div className="mt-5 flex gap-2.5">
      {mayTask && (
        <button type="button" onClick={onTask} className={look}>
          <RowIcon icon={MessageSquarePlus} />
          New task
        </button>
      )}
      {actions.map((a) => (
        <Link key={a.href} href={a.href} className={look}>
          <RowIcon icon={a.icon} />
          {a.label}
        </Link>
      ))}
    </div>
  );
}

/** The app lock's switch; hidden where the device has no fingerprint, face or PIN check. */
function LockRow(person: { userId: string; email: string; name: string }): JSX.Element | null {
  const toast = useToast();
  const [can, setCan] = useState(false);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void lockAvailable().then(setCan);
    setOn(savedLock(person.userId) !== null);
  }, [person.userId]);
  if (!can && !on) return null;

  const flip = async (): Promise<void> => {
    if (on) {
      turnLockOff();
      setOn(false);
      return toast('App lock is off.');
    }
    setBusy(true);
    try {
      await turnLockOn(person);
      setOn(true);
      toast('App lock is on.');
    } catch {
      toast('The app lock was not turned on.', 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={busy}
      onClick={() => void flip()}
      className={ROW}
    >
      <RowIcon icon={Fingerprint} />
      <span className="flex-1">
        App lock
        <span className="block text-[13px] text-ink-muted">
          Ask for your fingerprint, face or phone PIN
        </span>
      </span>
      <span
        aria-hidden
        className={`relative h-7 w-12 shrink-0 rounded-full transition ${on ? 'bg-primary-600' : 'bg-line-strong'}`}
      >
        <span
          className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-[left] ${on ? 'left-[1.375rem]' : 'left-0.5'}`}
        />
      </span>
    </button>
  );
}
