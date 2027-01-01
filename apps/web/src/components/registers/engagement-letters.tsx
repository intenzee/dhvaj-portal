'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PERMISSION, type EngagementLetterRow, type ExpiryState } from '@hsdg/contracts';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDate } from '@/lib/format';
import { TableCards } from '@/components/phone';
import { Badge, Button, EmptyState, PageHeader, Spinner } from '@/components/ui';
import { Input, Select } from '@/components/form';

export const ENGAGEMENT_LETTERS_KEY = ['automations', 'engagement-letters'] as const;

const STATE_LABEL: Record<ExpiryState, string> = {
  missing: 'No date',
  expired: 'Expired',
  expiring: 'Expiring',
  ok: 'Valid',
};
const STATE_TONE: Record<ExpiryState, string> = {
  missing: 'neutral',
  expired: 'danger',
  expiring: 'warn',
  ok: 'success',
};

/** "in 20 days" / "today" / "3 days ago" for a letter's validity. Pure. */
export function letterDaysText(daysLeft: number | null): string {
  if (daysLeft === null) return '';
  if (daysLeft === 0) return 'today';
  if (daysLeft > 0) return `in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`;
  const n = -daysLeft;
  return `${n} day${n === 1 ? '' : 's'} ago`;
}

function LetterEditor({
  row,
  onDone,
}: {
  row: EngagementLetterRow;
  onDone: () => void;
}): JSX.Element {
  const qc = useQueryClient();
  const [reference, setReference] = useState(row.reference ?? '');
  const [letterDate, setLetterDate] = useState(row.letterDate ?? '');
  const [validUntil, setValidUntil] = useState(row.validUntil ?? '');
  const save = useMutation({
    mutationFn: () =>
      apiFetch(`/engagements/${row.engagementId}`, {
        method: 'PATCH',
        body: {
          mandateLetterReference: reference.trim() || null,
          mandateLetterDate: letterDate || null,
          mandateLetterValidUntil: validUntil || null,
          version: row.version,
        },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ENGAGEMENT_LETTERS_KEY });
      onDone();
    },
  });
  return (
    <form
      aria-label={`Engagement letter for ${row.engagementCode}`}
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <label className="text-xs text-ink-muted">
        Reference
        <Input value={reference} onChange={(e) => setReference(e.target.value)} />
      </label>
      <label className="text-xs text-ink-muted">
        Letter date
        <Input type="date" value={letterDate} onChange={(e) => setLetterDate(e.target.value)} />
      </label>
      <label className="text-xs text-ink-muted">
        Valid until
        <Input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
      </label>
      <Button type="submit" disabled={save.isPending}>
        Save
      </Button>
      <Button type="button" variant="secondary" onClick={onDone}>
        Cancel
      </Button>
      {save.isError && (
        <p role="alert" className="w-full text-xs text-danger-700">
          {(save.error as Error).message}
        </p>
      )}
    </form>
  );
}

/**
 * AU-07 — the engagement letter register: each running engagement's letter,
 * when it runs out, and which need a renewal (30 and 7 days ahead the partner
 * and manager are reminded). Missing dates are flagged so they can be filled.
 */
export function EngagementLetterRegister(): JSX.Element {
  const { principal } = useAuth();
  const canEdit = (principal?.permissions ?? []).includes(PERMISSION.engagementManage);
  const [show, setShow] = useState<'' | ExpiryState>('');
  const [editing, setEditing] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ENGAGEMENT_LETTERS_KEY,
    queryFn: () => apiFetch<EngagementLetterRow[]>('/automations/engagement-letters'),
  });
  const rows = (list.data ?? []).filter((r) => !show || r.state === show);
  const counts = (s: ExpiryState): number => (list.data ?? []).filter((r) => r.state === s).length;

  return (
    <div>
      <PageHeader
        title="Engagement letter register"
        subtitle="Every running engagement's letter and how long it is valid. The partner and manager are reminded 30 and 7 days before it runs out."
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select
          className="w-auto"
          aria-label="Show"
          value={show}
          onChange={(e) => setShow(e.target.value as '' | ExpiryState)}
        >
          <option value="">Every engagement</option>
          <option value="expiring">Expiring in 30 days ({counts('expiring')})</option>
          <option value="expired">Expired ({counts('expired')})</option>
          <option value="missing">No valid-until date ({counts('missing')})</option>
          <option value="ok">Valid ({counts('ok')})</option>
        </Select>
      </div>
      {list.isLoading && <Spinner />}
      {list.isError && (
        <EmptyState>Could not load the register. Check that the API is reachable.</EmptyState>
      )}
      {list.data &&
        (rows.length === 0 ? (
          <EmptyState>No engagements match.</EmptyState>
        ) : (
          <TableCards className="rounded-lg border border-line bg-surface max-md:border-0 max-md:bg-transparent">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-surface-sunken/60 text-left text-xs uppercase tracking-wide text-ink-muted">
                <tr>
                  <th className="px-3 py-2">Engagement</th>
                  <th className="px-3 py-2">Client</th>
                  <th className="px-3 py-2">Partner</th>
                  <th className="px-3 py-2">Letter</th>
                  <th className="px-3 py-2">Valid until</th>
                  <th className="px-3 py-2">Status</th>
                  {canEdit && <th className="px-3 py-2" />}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) =>
                  editing === r.engagementId ? (
                    <tr key={r.engagementId} className="border-b border-line last:border-0">
                      <td className="px-3 py-2" colSpan={canEdit ? 7 : 6}>
                        <p className="mb-1 font-medium">
                          {r.engagementCode} · {r.client}
                        </p>
                        <LetterEditor row={r} onDone={() => setEditing(null)} />
                      </td>
                    </tr>
                  ) : (
                    <tr key={r.engagementId} className="border-b border-line last:border-0">
                      <td className="px-3 py-2">
                        <Link
                          href={`/engagements/${r.engagementId}`}
                          className="font-mono text-xs text-primary-600 hover:underline"
                        >
                          {r.engagementCode}
                        </Link>
                      </td>
                      <td className="px-3 py-2">{r.client}</td>
                      <td className="px-3 py-2">{r.partnerName ?? '—'}</td>
                      <td className="px-3 py-2">
                        {r.reference ?? '—'}
                        {r.letterDate && (
                          <span className="text-ink-muted"> · {formatDate(r.letterDate)}</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {r.validUntil ? (
                          <>
                            {formatDate(r.validUntil)}{' '}
                            <span className="text-xs text-ink-muted">
                              {letterDaysText(r.daysLeft)}
                            </span>
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <Badge tone={STATE_TONE[r.state]}>{STATE_LABEL[r.state]}</Badge>
                      </td>
                      {canEdit && (
                        <td className="px-3 py-2 text-right">
                          <Button
                            variant="secondary"
                            aria-label={`Update the letter for ${r.engagementCode}`}
                            onClick={() => setEditing(r.engagementId)}
                          >
                            {r.state === 'expired' || r.state === 'expiring' ? 'Renew' : 'Update'}
                          </Button>
                        </td>
                      )}
                    </tr>
                  ),
                )}
              </tbody>
            </table>
          </TableCards>
        ))}
    </div>
  );
}
