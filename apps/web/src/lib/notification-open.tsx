'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/** Whether a field holds something typed that would be lost by leaving the screen. */
export function isUnsaved(el: HTMLInputElement | HTMLTextAreaElement | null): boolean {
  if (!el?.isConnected || !el.value.trim()) return false;
  const name = `${el.type} ${el.getAttribute('aria-label') ?? ''} ${el.placeholder}`;
  return !/search|find|filter/i.test(name);
}

/**
 * A tapped notification (public/sw.js) opens its screen here without loading
 * the portal again, and asks first when something typed would be lost.
 */
export function NotificationOpen(): null {
  const router = useRouter();
  useEffect(() => {
    const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined;
    if (!worker) return;
    let typed: HTMLInputElement | HTMLTextAreaElement | null = null;
    const onInput = (e: Event): void => {
      const el = e.target;
      if (el instanceof HTMLTextAreaElement) typed = el;
      else if (el instanceof HTMLInputElement && !/checkbox|radio|file/.test(el.type)) typed = el;
    };
    const onMessage = (e: MessageEvent): void => {
      const d = e.data as { type?: string; url?: string } | null;
      if (d?.type !== 'open' || !d.url?.startsWith('/')) return;
      e.ports[0]?.postMessage('ok'); // Before the question, which holds the page.
      if (isUnsaved(typed) && !window.confirm('Leave this screen? What you typed is not saved.'))
        return;
      router.push(d.url);
    };
    document.addEventListener('input', onInput, true);
    worker.addEventListener('message', onMessage);
    return () => {
      document.removeEventListener('input', onInput, true);
      worker.removeEventListener('message', onMessage);
    };
  }, [router]);
  return null;
}
