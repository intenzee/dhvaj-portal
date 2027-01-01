'use client';

import Link from 'next/link';
import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Briefcase, Building2, MessageCircle } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { formatDate } from '@/lib/format';
import type { MyTask } from '@/lib/types';
import { Badge } from '@/components/ui';

/**
 * Change list 12 — every given task leads three ways: its engagement (the
 * filing's period, as the title does), its client, and a chat with the other
 * person, the message box already holding "About: …" and a link back.
 */

/** "GSTR-3B · Oct 2026 · ABC Pvt Ltd" — the filing (else the task) and the client. Pure. */
export function aboutLine(
  t: Pick<MyTask, 'title' | 'entityName'> & { filing?: MyTask['filing'] },
): string {
  const f = t.filing;
  const what = f ? [f.formLabel, f.periodLabel].filter(Boolean).join(' · ') || t.title : t.title;
  return `${what} · ${t.entityName}`;
}

/** The chat with `personId`, the box starting "About: …" and the link back. Pure. */
export function chatAboutHref(
  personId: string,
  about: string,
  backHref: string,
  origin = '',
): string {
  const draft = `About: ${about}\n${origin}${backHref}`;
  return `/chat?to=${encodeURIComponent(personId)}&draft=${encodeURIComponent(draft)}`;
}

/** The client page. Pure. */
export const clientHref = (entityId: string): string => `/entities/${entityId}`;

/** "Given by Asha Rao · 5 Dec 2026" (or "to …" on what you gave). Pure. */
export function givenLine(t: MyTask, side: 'to_me' | 'by_me'): string | null {
  const who = side === 'to_me' ? t.givenByName : t.assignedToName;
  if (!who) return null;
  const when = t.givenAt ? ` · ${formatDate(t.givenAt)}` : '';
  return `${side === 'to_me' ? 'Given by' : 'Given to'} ${who}${when}`;
}

/**
 * Marks a task opened (no longer "New") and refreshes My Work's count. Fire
 * and forget: a failed mark only leaves the badge up.
 */
export function useMarkOpened(): (t: Pick<MyTask, 'id' | 'isNew'>) => void {
  const qc = useQueryClient();
  return useCallback(
    (t) => {
      if (!t.isNew) return;
      void apiFetch(`/work/tasks/${t.id}/opened`, { method: 'POST' })
        .then(() => {
          void qc.invalidateQueries({ queryKey: ['work'] });
        })
        .catch(() => undefined);
    },
    [qc],
  );
}

export function NewBadge({ task }: { task: Pick<MyTask, 'isNew'> }): JSX.Element | null {
  if (!task.isNew) return null;
  return (
    <Badge tone="info" className="ml-2 align-middle">
      New
    </Badge>
  );
}

const linkClass =
  'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-primary-700 hover:bg-surface-sunken hover:underline';

/**
 * Engagement · Client · Chat for one task. `person` is who to chat with: the
 * giver on your own work, the holder on work you gave.
 */
export function TaskLinks({
  task,
  href,
  person,
  onOpened,
}: {
  task: MyTask;
  /** The engagement on the right tab — the filing's period for a filing's task. */
  href: string;
  person: { id: string; name: string } | null;
  onOpened?: () => void;
}): JSX.Element {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Link
        href={href}
        onClick={onOpened}
        className={linkClass}
        aria-label={`Engagement ${task.engagementCode}`}
      >
        <Briefcase className="h-3.5 w-3.5 max-md:shrink-0" aria-hidden /> {task.engagementCode}
      </Link>
      {task.entityId && (
        <Link
          href={clientHref(task.entityId)}
          onClick={onOpened}
          className={linkClass}
          aria-label={`Client ${task.entityName}`}
        >
          <Building2 className="h-3.5 w-3.5 max-md:shrink-0" aria-hidden /> {task.entityName}
        </Link>
      )}
      {person && (
        <Link
          href={chatAboutHref(person.id, aboutLine(task), href, origin)}
          onClick={onOpened}
          className={linkClass}
          aria-label={`Chat with ${person.name} about ${task.title}`}
        >
          <MessageCircle className="h-3.5 w-3.5 max-md:shrink-0" aria-hidden /> Chat
        </Link>
      )}
    </span>
  );
}

/** The giver to chat with about my own task (never myself). Pure. */
export function giverOf(t: MyTask, me: string | null): { id: string; name: string } | null {
  if (!t.givenById || t.givenById === me) return null;
  return { id: t.givenById, name: t.givenByName ?? 'them' };
}

/**
 * Who a row's Chat link reaches: the holder when it is someone else's task
 * (work you gave, or your team's), else whoever gave it to you. Pure.
 */
export function chatPersonOf(t: MyTask, me: string | null): { id: string; name: string } | null {
  if (t.assignedToId && t.assignedToId !== me) {
    return { id: t.assignedToId, name: t.assignedToName ?? 'them' };
  }
  return giverOf(t, me);
}
