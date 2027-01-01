'use client';

import { useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Download } from 'lucide-react';
import { useInstall } from '@/lib/install';
import { Button, Card } from '@/components/ui';

const IPHONE_STEPS = [
  'Open this page in Safari.',
  'Tap the Share button (the square with an arrow pointing up). If you do not see it, tap the three dots first.',
  'Scroll down and tap “Add to Home Screen”, then Add.',
  'Open Dhvaj from its new icon and sign in once more there. The app keeps its own sign-in.',
];
const ANDROID_STEPS = [
  'Open this page in Chrome.',
  'Tap the three dots at the top right.',
  'Tap “Add to home screen” (or “Install app”), then Install.',
  'Open Dhvaj from its new icon.',
];

function Steps({ items }: { items: string[] }): JSX.Element {
  return (
    <ol className="mt-4 space-y-3">
      {items.map((s, i) => (
        <li key={s} className="flex gap-3 text-[15px] leading-snug text-ink">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary-600 text-xs font-semibold text-white">
            {i + 1}
          </span>
          {s}
        </li>
      ))}
    </ol>
  );
}

/**
 * "Add mobile app": puts the portal on a phone's home screen. No app store and
 * nothing to host — it is this same site, opened as an app. Open to anyone, so
 * the code on a computer's screen works before the phone has signed in.
 */
export default function MobileAppPage(): JSX.Element {
  const { kind, installed, canPrompt, install } = useInstall();
  const [added, setAdded] = useState(false);

  return (
    <div className="flex min-h-dvh flex-col items-center bg-canvas px-4 py-8 text-ink">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center gap-3.5">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-primary-600 text-2xl font-black text-white">
            D
          </div>
          <div>
            <h1 className="text-xl font-bold">Dhvaj on your phone</h1>
            <p className="text-sm text-ink-muted">
              The same portal and the same data, one tap from your home screen.
            </p>
          </div>
        </div>

        <Card className="p-5">
          {installed || added ? (
            <p className="flex items-center gap-2.5 font-medium">
              <CheckCircle2 className="h-5 w-5 shrink-0 text-success-600" aria-hidden />
              {installed ? 'You are using the app.' : 'Added. Open Dhvaj from your home screen.'}
            </p>
          ) : kind === 'ios' ? (
            <>
              <h2 className="font-semibold">On this iPhone or iPad</h2>
              <Steps items={IPHONE_STEPS} />
            </>
          ) : kind === 'android' ? (
            canPrompt ? (
              <>
                <h2 className="font-semibold">On this phone</h2>
                <Button
                  className="mt-4 w-full"
                  onClick={() => void install().then((ok) => ok && setAdded(true))}
                >
                  <Download className="h-5 w-5" aria-hidden /> Add to home screen
                </Button>
              </>
            ) : (
              <>
                <h2 className="font-semibold">On this phone</h2>
                <Steps items={ANDROID_STEPS} />
              </>
            )
          ) : (
            kind === 'other' && (
              <>
                <h2 className="font-semibold">Scan this with your phone’s camera</h2>
                {/* A fixed picture of https://portal.dhvaj.in/mobile-app */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/icons/mobile-app-qr.svg"
                  alt="QR code for portal.dhvaj.in/mobile-app"
                  className="mx-auto mt-4 h-52 w-52 rounded-lg bg-white p-2"
                />
                <p className="mt-3 text-center text-sm text-ink-muted">
                  Or open <strong className="text-ink">portal.dhvaj.in/mobile-app</strong> on the
                  phone.
                </p>
              </>
            )
          )}
        </Card>

        <Link
          href="/?landing=1"
          className="mt-5 flex min-h-11 items-center justify-center text-sm font-medium text-primary-600"
        >
          Go to the portal
        </Link>
      </div>
    </div>
  );
}
