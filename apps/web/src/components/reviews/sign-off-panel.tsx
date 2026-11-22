'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, XCircle } from 'lucide-react';
import {
  ENGAGEMENT_SIGN_OFF_STATUS,
  type EngagementSignOffCheckStatus,
  type EngagementSignOffReadiness,
  type Paginated,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { engagementAbilities } from '@/lib/engagement-permissions';
import { checkTab, readinessSummary } from '@/lib/sign-off';
import { useToast } from '@/lib/toast';
import type { EngagementDetail } from '@/lib/types';
import { ReviewActions } from '@/components/actions/review-actions';
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Spinner } from '@/components/ui';
import { Input } from '@/components/form';

interface ReviewPoint {
  id: string;
  matter: string;
  isKeyMatter: boolean;
  status: 'open' | 'resolved';
  raisedByName: string | null;
  resolvedByName: string | null;
  resolution: string | null;
}

interface Review {
  id: string;
  reviewType: string;
  reviewerName: string | null;
  outcome: string;
  notes: string | null;
  supersededAt: string | null;
  createdAt: string;
  points: ReviewPoint[];
}

const REVIEW_TYPE_LABEL: Record<string, string> = {
  manager_review: 'Manager review',
  ep_review: 'EP review',
  sign_off: 'Sign-off',
};

const STATUS_ICON: Record<EngagementSignOffCheckStatus, JSX.Element> = {
  ok: <CheckCircle2 aria-hidden className="h-4 w-4 shrink-0 text-success-600" />,
  warn: <AlertTriangle aria-hidden className="h-4 w-4 shrink-0 text-warning-600" />,
  block: <XCircle aria-hidden className="h-4 w-4 shrink-0 text-danger-600" />,
};

const STATUS_LABEL: Record<EngagementSignOffCheckStatus, string> = {
  ok: 'Done',
  warn: 'Check',
  block: 'Must clear',
};

/**
 * The partner's Review & sign-off tab: the readiness checks (each opening the
 * tab where it is fixed), the review history with its points, and the review
 * and sign-off actions. The server decides readiness and still enforces.
 */
export function SignOffPanel({
  engagement: e,
  tabKeys,
  onOpenTab,
}: {
  engagement: EngagementDetail;
  /** The tabs this engagement's layout has: a check links only to one of these. */
  tabKeys: readonly string[];
  onOpenTab: (tab: string) => void;
}): JSX.Element {
  const readiness = useQuery({
    queryKey: ['engagement', e.id, 'sign-off-readiness'],
    queryFn: () => apiFetch<EngagementSignOffReadiness>(`/engagements/${e.id}/sign-off-readiness`),
  });
  const reviews = useQuery({
    queryKey: ['engagement', e.id, 'reviews'],
    queryFn: () => apiFetch<Paginated<Review>>(`/engagements/${e.id}/reviews?limit=50`),
  });

  const r = readiness.data;
  const summary = r ? readinessSummary(r) : null;
  const firstBlock = r?.checks.find((c) => c.status === ENGAGEMENT_SIGN_OFF_STATUS.block);
  // Until readiness is known, hold sign-off back; then only a blocking check stops it.
  const signOffBlock = !r
    ? 'Checking the engagement…'
    : firstBlock
      ? `Clear first: ${firstBlock.detail}`
      : null;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle>Ready for sign-off?</CardTitle>
          <ReviewActions engagement={e} signOffBlock={signOffBlock} />
        </CardHeader>
        <CardBody>
          {readiness.isLoading && <Spinner label="Checking the engagement…" />}
          {readiness.isError && (
            <p className="text-sm text-danger-700">Could not check the engagement just now.</p>
          )}
          {r && summary && (
            <>
              <p className="mb-3" role="status">
                <Badge tone={summary.tone}>{summary.text}</Badge>
              </p>
              <ul className="divide-y divide-line" aria-label="Sign-off checks">
                {r.checks.map((c) => {
                  const tab = checkTab(c, tabKeys);
                  return (
                    <li
                      key={c.key}
                      className="flex items-center gap-3 py-2 text-sm"
                      data-status={c.status}
                    >
                      {STATUS_ICON[c.status]}
                      <span className="sr-only">{STATUS_LABEL[c.status]}:</span>
                      <span className="w-32 shrink-0 font-medium text-ink">{c.label}</span>
                      <span
                        className={
                          c.status === ENGAGEMENT_SIGN_OFF_STATUS.ok
                            ? 'flex-1 text-ink-muted'
                            : 'flex-1 text-ink'
                        }
                      >
                        {c.detail}
                      </span>
                      {tab && c.status !== ENGAGEMENT_SIGN_OFF_STATUS.ok && (
                        <button
                          type="button"
                          className="text-xs font-medium text-primary-700 hover:underline"
                          onClick={() => onOpenTab(tab)}
                        >
                          Open →
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Reviews and review points</CardTitle>
        </CardHeader>
        <CardBody>
          {reviews.isLoading && <Spinner />}
          {reviews.data && reviews.data.items.length === 0 && (
            <p className="text-sm text-ink-muted">No review recorded yet.</p>
          )}
          {reviews.data && reviews.data.items.length > 0 && (
            <ul className="space-y-3">
              {reviews.data.items.map((rv) => (
                <ReviewItem key={rv.id} engagement={e} review={rv} />
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

function ReviewItem({
  engagement,
  review,
}: {
  engagement: EngagementDetail;
  review: Review;
}): JSX.Element {
  return (
    <li className={review.supersededAt ? 'opacity-60' : undefined}>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium text-ink">
          {REVIEW_TYPE_LABEL[review.reviewType] ?? review.reviewType}
        </span>
        <Badge tone={review.outcome === 'returned' ? 'warn' : 'success'}>
          {review.outcome === 'returned' ? 'Returned' : 'Cleared'}
        </Badge>
        <span className="text-xs text-ink-muted">
          {review.reviewerName ?? 'Someone'} · {review.createdAt.slice(0, 10)}
          {review.supersededAt ? ' · superseded' : ''}
        </span>
      </div>
      {review.notes && <p className="mt-1 text-sm text-ink-muted">{review.notes}</p>}
      {review.points.length > 0 && (
        <ul className="mt-2 space-y-2 border-l-2 border-line pl-3">
          {review.points.map((p) => (
            <ReviewPointRow key={p.id} engagement={engagement} point={p} />
          ))}
        </ul>
      )}
    </li>
  );
}

function ReviewPointRow({
  engagement,
  point,
}: {
  engagement: EngagementDetail;
  point: ReviewPoint;
}): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const { principal } = useAuth();
  const canResolve =
    point.status === 'open' &&
    engagement.status === 'active' &&
    engagementAbilities(principal, engagement).canManage;
  const [open, setOpen] = useState(false);
  const [resolution, setResolution] = useState('');
  const resolve = useMutation({
    mutationFn: () =>
      apiFetch(`/engagements/${engagement.id}/review-points/${point.id}/resolve`, {
        method: 'POST',
        body: { resolution: resolution.trim() },
      }),
    onSuccess: () => {
      toast('Review point resolved.');
      qc.invalidateQueries({ queryKey: ['engagement', engagement.id] });
      setOpen(false);
    },
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not resolve the point.', 'error'),
  });
  return (
    <li className="text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={point.status === 'open' ? 'danger' : 'neutral'}>
          {point.status === 'open' ? 'Open' : 'Resolved'}
        </Badge>
        {point.isKeyMatter && <Badge tone="warn">Key matter</Badge>}
        <span className="text-ink">{point.matter}</span>
        {canResolve && !open && (
          <button
            type="button"
            className="text-xs font-medium text-primary-700 hover:underline"
            onClick={() => setOpen(true)}
          >
            + Resolve
          </button>
        )}
      </div>
      {point.status === 'resolved' && point.resolution && (
        <p className="mt-0.5 text-xs text-ink-muted">
          {point.resolvedByName ?? 'Resolved'}: {point.resolution}
        </p>
      )}
      {open && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Input
            aria-label="How it was resolved"
            placeholder="How it was resolved…"
            value={resolution}
            onChange={(ev) => setResolution(ev.target.value)}
            className="max-w-md flex-1"
          />
          <Button
            size="sm"
            disabled={!resolution.trim() || resolve.isPending}
            onClick={() => resolve.mutate()}
          >
            Resolve
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setOpen(false)}>
            − Cancel
          </Button>
        </div>
      )}
    </li>
  );
}
