'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { PERMISSION, type PendingSignInRequest } from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { can } from '@/lib/principal';
import { useToast } from '@/lib/toast';
import { Button } from '@/components/ui';
import { Input } from '@/components/form';

export const SIGN_IN_REQUESTS_KEY = ['sign-in-requests'];

/**
 * Someone is asking to sign in without a password. Every administrator sees
 * this card on whatever page they are on; typing the code from that person's
 * screen lets them in. The code is never shown here: it has to come from them.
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
    <div className="fixed bottom-4 right-4 z-50 w-[min(22rem,calc(100vw-2rem))] space-y-3">
      {waiting.map((r) => (
        <RequestCard key={r.id} request={r} />
      ))}
    </div>
  );
}

function RequestCard({ request: r }: { request: PendingSignInRequest }): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const [code, setCode] = useState('');
  const refresh = (): void => void qc.invalidateQueries({ queryKey: SIGN_IN_REQUESTS_KEY });
  const answer = useMutation({
    mutationFn: (what: 'approve' | 'deny') =>
      apiFetch(`/auth/sign-in-requests/${r.id}/${what}`, {
        method: 'POST',
        ...(what === 'approve' ? { body: { code } } : {}),
      }),
    onSuccess: (_res, what) =>
      toast(what === 'approve' ? `${r.displayName} is signed in.` : 'Sign-in refused.'),
    onError: (err) => {
      setCode('');
      toast(err instanceof ApiError ? err.message : 'Could not answer the request.', 'error');
    },
    onSettled: refresh,
  });
  return (
    <form
      aria-label={`Sign-in request from ${r.displayName}`}
      className="space-y-3 rounded-xl border border-line-strong bg-surface p-4 shadow-pop"
      onSubmit={(e) => {
        e.preventDefault();
        answer.mutate('approve');
      }}
    >
      <div className="flex gap-2">
        <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-primary-700" aria-hidden />
        <div className="text-sm">
          <p className="font-medium text-ink">{r.displayName} wants to sign in</p>
          <p className="text-xs text-ink-muted">
            {[r.email, r.device, r.ip].filter(Boolean).join(' · ')}
          </p>
        </div>
      </div>
      <label className="block text-xs text-ink-muted">
        Code on their screen
        <Input
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          placeholder="6 digits"
        />
      </label>
      <p className="text-xs text-ink-muted">
        Approve only if you know who is asking and they gave you the code.
      </p>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={code.length !== 6 || answer.isPending}>
          Approve
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={answer.isPending}
          onClick={() => answer.mutate('deny')}
        >
          Refuse
        </Button>
      </div>
    </form>
  );
}
