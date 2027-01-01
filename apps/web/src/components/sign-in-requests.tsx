'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { PERMISSION, type PendingSignInRequest } from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { can } from '@/lib/principal';
import { useToast } from '@/lib/toast';
import { Button } from '@/components/ui';

const timeOf = (iso: string): string =>
  new Date(iso).toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  });

export const SIGN_IN_REQUESTS_KEY = ['sign-in-requests'];

/**
 * Someone is asking to sign in without a password. Every administrator sees
 * this prompt on whatever page they are on; one click lets them in or refuses.
 */
export function SignInRequests(): JSX.Element | null {
  const { principal } = useAuth();
  const q = useQuery({
    queryKey: SIGN_IN_REQUESTS_KEY,
    queryFn: () => apiFetch<PendingSignInRequest[]>('/auth/sign-in-requests'),
    enabled: can(principal, PERMISSION.userManage),
    // An API without this feature answers 404: ask no more.
    refetchInterval: (query) => (query.state.status === 'error' ? false : 15_000),
    retry: false,
  });
  const waiting = Array.isArray(q.data) ? q.data.filter((r) => r.userId !== principal?.userId) : [];
  if (waiting.length === 0) return null;
  return (
    <div className="fixed bottom-[calc(1rem+var(--bottom-bar,0px))] right-4 z-50 w-[min(22rem,calc(100vw-2rem))] space-y-3">
      {waiting.map((r) => (
        <RequestCard key={r.id} request={r} />
      ))}
    </div>
  );
}

function RequestCard({ request: r }: { request: PendingSignInRequest }): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = (): void => void qc.invalidateQueries({ queryKey: SIGN_IN_REQUESTS_KEY });
  const answer = useMutation({
    mutationFn: (what: 'approve' | 'deny') =>
      apiFetch(`/auth/sign-in-requests/${r.id}/${what}`, { method: 'POST' }),
    onSuccess: (_res, what) =>
      toast(what === 'approve' ? `${r.displayName} is signed in.` : 'Sign-in refused.'),
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not answer the request.', 'error'),
    onSettled: refresh,
  });
  return (
    <div
      role="alertdialog"
      aria-label={`Sign-in request from ${r.displayName}`}
      className="space-y-3 rounded-xl border border-line-strong bg-surface p-4 shadow-pop"
    >
      <div className="flex gap-2">
        <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-primary-700" aria-hidden />
        <div className="text-sm">
          <p className="font-medium text-ink">{r.displayName} wants to sign in</p>
          <p className="text-xs text-ink-muted">
            {[r.email, r.device, r.ip, `asked ${timeOf(r.requestedAt)}`]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      </div>
      <p className="text-xs text-ink-muted">
        Approve only if you are expecting this. They get everything this account can do.
      </p>
      <div className="flex gap-2">
        <Button size="sm" disabled={answer.isPending} onClick={() => answer.mutate('approve')}>
          Approve
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={answer.isPending}
          onClick={() => answer.mutate('deny')}
        >
          Refuse
        </Button>
      </div>
    </div>
  );
}
