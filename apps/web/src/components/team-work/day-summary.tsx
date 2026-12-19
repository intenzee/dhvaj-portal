'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ROLE, type DaySummaryView } from '@hsdg/contracts';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { hasRole } from '@/lib/principal';
import { Card } from '@/components/ui';

/**
 * AU-03: "who did what today" — the summary the Managing Partner and partners
 * get with the 6:30 reminder, readable here any time of the day.
 */
export function DaySummaryCard(): JSX.Element | null {
  const { principal } = useAuth();
  const allowed = hasRole(principal, ROLE.managingPartner, ROLE.partner);
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['automations', 'day-summary'],
    queryFn: () => apiFetch<DaySummaryView>('/automations/day-summary'),
    enabled: allowed,
  });
  if (!allowed || typeof q.data?.body !== 'string') return null;
  const lines = q.data.body.split('\n');
  return (
    <Card className="mb-4 p-4" aria-label="Today’s summary">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-ink">{q.data.title}</p>
          <p className="text-xs text-ink-muted">
            The same summary reaches you with the 6:30 pm reminder.
          </p>
        </div>
        <button
          type="button"
          className="text-xs font-medium underline"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? 'Hide' : 'Who did what'}
        </button>
      </div>
      {open && (
        <ul className="mt-3 space-y-1 text-sm text-ink">
          {lines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}
