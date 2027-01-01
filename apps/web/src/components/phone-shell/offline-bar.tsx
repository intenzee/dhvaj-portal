'use client';

import { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';

/** Says so while there is no connection. Nothing is kept on the phone to show instead. */
export function OfflineBar(): JSX.Element | null {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const read = (): void => setOffline(!navigator.onLine);
    read();
    window.addEventListener('online', read);
    window.addEventListener('offline', read);
    return () => {
      window.removeEventListener('online', read);
      window.removeEventListener('offline', read);
    };
  }, []);
  if (!offline) return null;
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 bg-slate-800 px-4 py-2 text-center text-sm text-white"
    >
      <WifiOff className="h-4 w-4 shrink-0" aria-hidden />
      You are offline. Nothing can be saved until the connection is back.
    </div>
  );
}
