'use client';

import { useEffect } from 'react';
import { Button } from '@/components/ui';

/**
 * A screen that broke. The app on a phone has no browser Reload button, and
 * one left open over a new version can ask for a file that is gone: reload
 * gets both going again.
 */
export default function PortalError({
  error,
  reset,
}: {
  error: Error;
  reset: () => void;
}): JSX.Element {
  useEffect(() => console.error(error), [error]);
  return (
    <div role="alert" className="mx-auto max-w-sm py-16 text-center">
      <h1 className="text-lg font-semibold text-ink">This screen stopped working</h1>
      <p className="mt-1.5 text-sm text-ink-muted">
        Nothing you saved is lost. Reload to carry on.
      </p>
      <div className="mt-5 flex justify-center gap-2">
        <Button onClick={() => window.location.reload()}>Reload</Button>
        <Button variant="secondary" onClick={reset}>
          Try again
        </Button>
      </div>
    </div>
  );
}
