'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Phone } from 'lucide-react';
import { whatsappNumber, type ClientFollowUp } from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { useToast } from '@/lib/toast';
import { Button, Card } from '@/components/ui';
import { FollowUpWhatsapp } from '@/components/filing/client-chase';

export const FOLLOW_UPS_KEY = ['work', 'client-follow-ups'] as const;

/** "GSTR-3B 2026-09 · waiting since 17 Dec 2026 for Bank statement". Pure — tested. */
export function followUpWaiting(f: ClientFollowUp): string {
  return [
    [f.form, f.periodKey].filter(Boolean).join(' '),
    `waiting since ${formatDate(f.waitingSince)}${f.waitingOn ? ` for ${f.waitingOn}` : ''}`,
  ].join(' · ');
}

/**
 * AU-06 — My Work: the client follow-ups raised for you. Day 3: send a
 * WhatsApp reminder from your own WhatsApp. Day 5: call the client. They
 * close on their own once the data arrives.
 */
export function ClientFollowUps(): JSX.Element | null {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: FOLLOW_UPS_KEY,
    queryFn: () => apiFetch<ClientFollowUp[]>('/automations/follow-ups'),
  });
  const done = useMutation({
    mutationFn: (id: string) => apiFetch(`/automations/follow-ups/${id}/done`, { method: 'POST' }),
    onSuccess: () => {
      toast('Done.');
      void qc.invalidateQueries({ queryKey: FOLLOW_UPS_KEY });
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not update.', 'error'),
  });
  const items = Array.isArray(q.data) ? q.data : [];
  if (!items.length) return null;
  return (
    <Card className="mb-4 p-4" aria-label="Client follow-ups">
      <p className="mb-2 text-sm font-medium text-ink">
        Client follow-ups ({items.length}) — still waiting on the client
      </p>
      <ul className="divide-y divide-line">
        {items.map((f) => (
          <li key={f.id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm text-ink">
                {f.step === 'call' ? 'Call' : 'Send a WhatsApp reminder to'} {f.client}
              </p>
              <p className="text-xs text-ink-muted">{followUpWaiting(f)}</p>
            </div>
            {f.step === 'whatsapp' ? (
              <FollowUpWhatsapp
                instanceId={f.instanceId}
                hasNumber={whatsappNumber(f.phone) !== null}
              />
            ) : f.phone ? (
              <a
                href={`tel:${f.phone.replace(/[^\d+]/g, '')}`}
                className="inline-flex items-center gap-1.5 rounded-md border border-line-strong px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-surface-sunken"
              >
                <Phone className="h-4 w-4" />
                {f.contactName ? `${f.contactName} · ` : ''}
                {f.phone}
              </a>
            ) : (
              <span className="text-xs text-warning-700">No phone number on file</span>
            )}
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Mark done: ${f.client}`}
              disabled={done.isPending}
              onClick={() => done.mutate(f.id)}
            >
              <Check className="h-4 w-4" /> {f.step === 'call' ? 'Called' : 'Done'}
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
