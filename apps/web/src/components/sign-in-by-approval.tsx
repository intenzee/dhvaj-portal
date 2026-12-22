'use client';

import { useEffect, useRef, useState } from 'react';
import type {
  SignInRequestCollected,
  SignInRequestStarted,
  SignInRequestStatus,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Button } from '@/components/ui';

export const COLLECT_EVERY_MS = 3000;

const ENDED: Partial<Record<SignInRequestStatus, string>> = {
  denied: 'An administrator did not approve this sign-in.',
  expired: 'Nobody approved it in time. Ask again.',
  used: 'This request was already used. Ask again.',
};

/**
 * Sign-in without a password: ask, read the code to an administrator, and this
 * screen signs in when they approve. The answer is the same for an email that
 * may not use it, so the screen never says who can.
 */
export function SignInByApproval({
  email,
  onSignedIn,
}: {
  email: string;
  onSignedIn: () => void;
}): JSX.Element {
  const { loginWithApproval } = useAuth();
  const [request, setRequest] = useState<SignInRequestStarted | null>(null);
  const [asking, setAsking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const signedIn = useRef(onSignedIn);
  signedIn.current = onSignedIn;

  const ask = async (): Promise<void> => {
    if (!/.+@.+/.test(email.trim())) {
      setMessage('Type your email above first.');
      return;
    }
    setAsking(true);
    setMessage(null);
    try {
      setRequest(
        await apiFetch<SignInRequestStarted>('/auth/sign-in-requests', {
          method: 'POST',
          body: { email: email.trim() },
          anonymous: true,
        }),
      );
    } catch (err) {
      setMessage(err instanceof ApiError ? err.message : 'Could not ask. Please try again.');
    } finally {
      setAsking(false);
    }
  };

  useEffect(() => {
    if (!request) return;
    let stopped = false;
    let busy = false;
    const end = (text: string): void => {
      stopped = true;
      setRequest(null);
      setMessage(text);
    };
    const collect = async (): Promise<void> => {
      if (stopped || busy) return;
      busy = true;
      try {
        const res = await apiFetch<SignInRequestCollected>(
          `/auth/sign-in-requests/${request.id}/collect`,
          { method: 'POST', body: { secret: request.secret }, anonymous: true },
        );
        if (stopped) return;
        if (res.session) {
          stopped = true;
          try {
            await loginWithApproval(res.session.accessToken);
            signedIn.current();
          } catch {
            end('Approved, but signing in failed. Ask again.');
          }
        } else if (ENDED[res.status]) {
          end(ENDED[res.status]!);
        }
      } catch (err) {
        // The API is out of reach: keep trying until the request runs out.
        if (!stopped && err instanceof ApiError && err.status === 404) end(ENDED.expired!);
      } finally {
        busy = false;
      }
    };
    const timer = window.setInterval(() => {
      if (Date.now() > new Date(request.expiresAt).getTime()) end(ENDED.expired!);
      else void collect();
    }, COLLECT_EVERY_MS);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [request, loginWithApproval]);

  if (request) {
    return (
      <div
        className="space-y-2 rounded-lg border border-line-strong p-4 text-center"
        role="status"
        aria-label="Waiting for approval"
      >
        <p className="text-sm text-ink">Give this code to an administrator:</p>
        <p className="font-mono text-3xl font-semibold tracking-[0.3em] text-ink">{request.code}</p>
        <p className="text-xs text-ink-muted">
          If this account can sign in by approval, the administrators have been told. This page
          signs in by itself once one of them approves. The code lasts 10 minutes.
        </p>
        <button
          type="button"
          onClick={() => setRequest(null)}
          className="text-xs text-ink-muted hover:text-ink"
        >
          Cancel
        </button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="secondary"
        className="w-full"
        disabled={asking}
        onClick={() => void ask()}
      >
        {asking ? 'Asking…' : 'Ask an administrator to sign me in'}
      </Button>
      {message && (
        <p role="alert" className="text-sm text-danger-600">
          {message}
        </p>
      )}
    </div>
  );
}
