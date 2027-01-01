'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SCORE_BAND_LABEL, type Scorecard, type ScoreBand } from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useToast } from '@/lib/toast';
import { monthLabel, thisMonth } from '@/lib/attendance';
import { MonthPicker } from '@/components/attendance/month-view';
import { Field, Input, Select } from '@/components/form';
import { TableCards } from '@/components/phone';
import { Badge, Button, Card, EmptyState, Spinner } from '@/components/ui';

export const BAND_TONE: Record<ScoreBand, string> = {
  outstanding: 'success',
  meets: 'info',
  needs_improvement: 'warn',
  review: 'danger',
};

/** How a KPI's actual reads. */
function actualText(v: number | null): string {
  if (v === null) return 'Nothing to measure';
  return `${Math.round(v * 1000) / 10}%`;
}

function RateForm({
  card,
  onDone,
}: {
  card: Scorecard;
  onDone: (c: Scorecard) => void;
}): JSX.Element {
  const toast = useToast();
  const [rating, setRating] = useState(String(card.rating?.rating ?? 3));
  const [note, setNote] = useState(card.rating?.note ?? '');
  const rate = useMutation({
    mutationFn: () =>
      apiFetch<Scorecard>(`/timesheet/scorecard/${card.employeeId}/rating`, {
        method: 'PUT',
        body: { month: card.month, rating: Number(rating), note: note.trim() || null },
      }),
    onSuccess: (c) => {
      toast('Rating saved.', 'success');
      onDone(c);
    },
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not save the rating.', 'error'),
  });
  return (
    <div className="grid gap-3 border-t border-line px-4 py-3 md:grid-cols-[10rem_1fr_auto] md:items-end">
      <Field label="Your rating">
        <Select value={rating} onChange={(e) => setRating(e.target.value)}>
          {[5, 4, 3, 2, 1].map((n) => (
            <option key={n} value={n}>
              {n} — {['', 'Poor', 'Below par', 'Good', 'Very good', 'Excellent'][n]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Note" hint="Optional; they see it.">
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </Field>
      <Button size="sm" disabled={rate.isPending} onClick={() => rate.mutate()}>
        Save rating
      </Button>
    </div>
  );
}

/** The month's KPIs, weighted, the band, the six-month trend — and the rating. */
export function ScorecardView({ employeeId }: { employeeId?: string }): JSX.Element {
  const qc = useQueryClient();
  const [month, setMonth] = useState(thisMonth());
  const key = ['timesheet', 'scorecard', employeeId ?? 'me', month];
  const q = useQuery({
    queryKey: key,
    queryFn: () =>
      apiFetch<Scorecard>(
        `/timesheet/scorecard?month=${month}${employeeId ? `&employeeId=${employeeId}` : ''}`,
      ),
  });
  const c = q.data;
  return (
    <div className="space-y-4">
      <MonthPicker month={month} onChange={setMonth} />
      {q.isLoading && <Spinner label="Working out the scorecard…" />}
      {q.isError && (
        <EmptyState>
          {q.error instanceof ApiError ? q.error.message : 'Could not load the scorecard.'}
        </EmptyState>
      )}
      {c && (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
            <div>
              <h2 className="text-base font-semibold text-ink">{c.employeeName}</h2>
              <p className="text-sm text-ink-muted">
                {c.gradeName ?? 'No grade'} · {monthLabel(c.month)}
              </p>
            </div>
            <div className="text-right">
              <p className="text-2xl font-bold text-ink">{c.total}</p>
              <Badge tone={BAND_TONE[c.band]}>{SCORE_BAND_LABEL[c.band]}</Badge>
            </div>
          </div>
          <TableCards className="max-md:p-3">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-line bg-surface-raised text-xs text-ink-muted">
                  <th className="px-4 py-2 text-left font-medium">KPI</th>
                  <th className="px-3 py-2 text-right font-medium">Actual</th>
                  <th className="px-3 py-2 text-right font-medium">Target</th>
                  <th className="px-3 py-2 text-right font-medium">Weight</th>
                  <th className="px-4 py-2 text-right font-medium">Score</th>
                </tr>
              </thead>
              <tbody>
                {c.kpis.map((k) => (
                  <tr key={k.key} className="border-b border-line">
                    <td className="px-4 py-2 text-ink">{k.label}</td>
                    <td className="px-3 py-2 text-right">{actualText(k.actual)}</td>
                    <td className="px-3 py-2 text-right text-ink-muted">
                      {k.key === 'return_rate' ? '≤ ' : ''}
                      {Math.round(k.target * 1000) / 10}%
                    </td>
                    <td className="px-3 py-2 text-right text-ink-muted">{k.weight}</td>
                    <td className="px-4 py-2 text-right font-medium">{k.score ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableCards>
          <div className="border-t border-line px-4 py-3">
            <p className="mb-2 text-xs font-medium text-ink-muted">The last six months</p>
            <div className="flex flex-wrap gap-2">
              {c.trend.map((t) => (
                <div
                  key={t.month}
                  className="min-w-[5.5rem] rounded-lg border border-line px-2 py-1.5 text-center"
                >
                  <p className="text-xs text-ink-muted">
                    {monthLabel(t.month).replace(/ \d{4}$/, '')}
                  </p>
                  <p className="text-sm font-semibold text-ink">{t.total}</p>
                  <Badge tone={BAND_TONE[t.band]} className="mt-0.5">
                    {SCORE_BAND_LABEL[t.band]}
                  </Badge>
                </div>
              ))}
            </div>
          </div>
          {c.rating && (
            <p className="border-t border-line px-4 py-3 text-sm text-ink">
              Rated {c.rating.rating}/5{c.rating.ratedByName ? ` by ${c.rating.ratedByName}` : ''}
              {c.rating.note ? ` — “${c.rating.note}”` : ''}
            </p>
          )}
          {c.canRate && <RateForm card={c} onDone={(n) => qc.setQueryData(key, n)} />}
          <p className="border-t border-line px-4 py-2 text-xs text-ink-muted">
            A KPI with nothing to measure in the month is left out and the others carry the score.
            Out of 100; 90+ Outstanding, 75+ Meets, 60+ Needs improvement.
          </p>
        </Card>
      )}
    </div>
  );
}
