'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { ChatConversation } from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useToast } from '@/lib/toast';
import { MessageCircle } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useAuth } from '@/lib/auth';
import { EmptyState, PageHeader, Spinner } from '@/components/ui';
import { ChatList } from '@/components/chat/chat-list';
import { ChatThread } from '@/components/chat/chat-thread';
import { useIsPhone } from '@/lib/use-is-phone';

function Chat(): JSX.Element {
  const params = useSearchParams();
  const router = useRouter();
  const { principal } = useAuth();
  const open = params.get('c');
  const phone = useIsPhone();
  // On a phone a chat opens over the list, so Back returns to the list.
  const pushed = useRef(false);
  const go = (id: string | null): void => {
    if (!id && pushed.current) {
      pushed.current = false;
      router.back();
    } else if (id && !open && phone) {
      pushed.current = true;
      router.push(`/chat?c=${id}`, { scroll: false });
    } else router.replace(id ? `/chat?c=${id}` : '/chat', { scroll: false });
  };
  const toast = useToast();

  // Change list 12 — /chat?to=<person>&draft=<text> (a task's Chat link): open
  // (or start) the chat with them, the message box holding the draft once.
  const to = params.get('to');
  const [draft, setDraft] = useState<{ id: string; text: string } | null>(null);
  const opening = useRef<string | null>(null);
  useEffect(() => {
    if (!to || opening.current === to) return;
    opening.current = to;
    const text = params.get('draft') ?? '';
    apiFetch<ChatConversation>('/chat/conversations', {
      method: 'POST',
      body: { employeeId: to },
    })
      .then((c) => {
        setDraft({ id: c.id, text });
        router.replace(`/chat?c=${c.id}`, { scroll: false });
      })
      .catch((err: unknown) => {
        toast(err instanceof ApiError ? err.message : 'Could not open that chat.', 'error');
        router.replace('/chat', { scroll: false });
      });
  }, [to, params, router, toast]);

  if (principal && !principal.employeeId) {
    return (
      <>
        <PageHeader title="Chat" />
        <EmptyState>
          Chat is for people on the firm&apos;s staff list; this sign-in is not linked to one.
        </EmptyState>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Chat"
        className="max-md:hidden"
        subtitle="Direct messages with anyone in the firm — text, photos, voice messages and documents. Only the two of you can read a chat."
      />
      <div
        className={cn(
          'phone-fill grid h-[calc(100vh-13rem)] min-h-[28rem] overflow-hidden rounded-xl border border-line-strong bg-surface shadow-card md:grid-cols-[22rem_1fr]',
          open && 'phone-over',
        )}
      >
        <div className={cn('min-h-0 min-w-0 border-r border-line', open && 'hidden md:block')}>
          <ChatList activeId={open} onOpen={(id) => go(id)} />
        </div>
        <div className={cn('min-h-0 min-w-0', !open && 'hidden md:block')}>
          {open ? (
            <ChatThread
              key={open}
              id={open}
              onBack={() => go(null)}
              draft={draft?.id === open ? draft.text : undefined}
            />
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 bg-surface-raised px-6 text-center">
              <MessageCircle className="h-12 w-12 text-ink-faint" aria-hidden />
              <div className="text-lg font-semibold text-ink">Chat</div>
              <p className="max-w-sm text-sm text-ink-muted">
                Pick a chat, or start a new one. One grey tick: sent. Two grey: delivered to their
                portal. Two blue: they read it.
              </p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export default function ChatPage(): JSX.Element {
  return (
    <Suspense fallback={<Spinner />}>
      <Chat />
    </Suspense>
  );
}
