'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ServiceLineLeadResult, SetServiceLineLeadInput } from '@hsdg/contracts';
import { apiFetch } from '@/lib/api';
import { leadOptionLabel, leadsFor } from '@/lib/lead-people';
import type { EngagementLeadRow } from '@/lib/types';
import { Select } from '@/components/form';
import { Button } from '@/components/ui';
import { ExpandToggle } from '@/components/inline-panel';

/** The path that changes a stream line's lead. Pure — tested. */
export function serviceLineLeadPath(engagementId: string, lineId: string): string {
  return `/engagements/${engagementId}/service-lines/${lineId}/lead`;
}

/**
 * "Change" under a stream's lead: pick a person, save. Shown only to an
 * administrator or the Managing Partner (the caller decides); opens in place.
 * Change list 3: only people holding Manager, Partner or Managing Partner are
 * offered, labelled by role; a current lead who no longer qualifies stays
 * shown, marked "(current)", but cannot be picked again.
 */
export function StreamLeadEditor({
  engagementId,
  lineId,
  streamLabel,
  currentLeadId,
  currentLeadName,
}: {
  engagementId: string;
  lineId: string;
  streamLabel: string;
  currentLeadId: string | null;
  currentLeadName?: string | null;
}): JSX.Element {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(currentLeadId ?? '');
  const [error, setError] = useState<string | null>(null);
  const people = useQuery({
    queryKey: ['employees', 'leads'],
    queryFn: () => apiFetch<EngagementLeadRow[]>('/employees/leads'),
    enabled: open,
  });
  const options = leadsFor(people.data, 'stream');
  const currentQualifies = !currentLeadId || options.some((p) => p.id === currentLeadId);
  const save = useMutation({
    mutationFn: () =>
      apiFetch<ServiceLineLeadResult>(serviceLineLeadPath(engagementId, lineId), {
        method: 'PUT',
        body: { employeeId: pick || null } satisfies SetServiceLineLeadInput,
      }),
    onSuccess: () => {
      setOpen(false);
      setError(null);
      void qc.invalidateQueries({ queryKey: ['engagement', engagementId] });
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'The lead did not change.'),
  });

  return (
    <div className="w-full">
      <button
        type="button"
        className="group inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted hover:text-primary-600"
        aria-expanded={open}
        aria-label={`Change the ${streamLabel} lead`}
        onClick={() => {
          setPick(currentLeadId ?? '');
          setError(null);
          setOpen((o) => !o);
        }}
      >
        <ExpandToggle open={open} className="h-4 w-4" /> Change
      </button>
      {open && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Select
            value={pick}
            onChange={(e) => setPick(e.target.value)}
            aria-label={`${streamLabel} lead`}
            className="min-w-0 flex-1"
          >
            <option value="">No lead</option>
            {!currentQualifies && currentLeadId && (
              <option value={currentLeadId} disabled>
                {currentLeadName ?? 'Current lead'} (current)
              </option>
            )}
            {options.map((p) => (
              <option key={p.id} value={p.id}>
                {leadOptionLabel(p)}
                {p.id === currentLeadId ? ' (current)' : ''}
              </option>
            ))}
          </Select>
          <Button
            disabled={save.isPending || pick === (currentLeadId ?? '')}
            onClick={() => save.mutate()}
          >
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
          {error && (
            <p role="alert" className="w-full text-xs text-danger-700">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
