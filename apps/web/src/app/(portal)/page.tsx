'use client';

import { Suspense, useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { DashboardSummary } from '@hsdg/contracts';
import { useAuth } from '@/lib/auth';
import { apiFetch } from '@/lib/api';
import { cardHref, stripCardsForRole, type FilingScope } from '@/lib/dashboard-cards';
import { cn } from '@/lib/cn';
import { StatCard } from '@/components/stat-card';
import { Spinner, EmptyState } from '@/components/ui';
import { GettingStarted } from '@/components/help/getting-started';
import { MyEngagementsPanel } from '@/components/dashboard/my-engagements';
import { UpcomingDeadlinesPanel } from '@/components/dashboard/upcoming-deadlines';
import { MyTasksPanel } from '@/components/dashboard/my-tasks';
import { ReviewQueuePanel } from '@/components/dashboard/review-queue';
import { ClientDependenciesPanel } from '@/components/dashboard/client-dependencies';
import { ComplianceMiniCalendar } from '@/components/dashboard/compliance-mini-calendar';
import { ProfileCard } from '@/components/dashboard/profile-card';
import { RiskSection } from '@/components/dashboard/risk-section';
import { LandingRedirect } from '@/components/landing-redirect';
import { useFoldedHref } from '@/components/work/folded-route';

/**
 * Home — the practice cockpit. A role-scoped stat strip over one RLS-scoped
 * summary, then working panels (engagements, deadlines, tasks, review queue,
 * client dependencies, compliance calendar, profile) each wired to live data.
 */
/** Remembers the MP / admin's Home filing scope between visits. */
const SCOPE_KEY = 'hsdg.home.filingScope';

export default function HomePage(): JSX.Element {
  const { principal } = useAuth();
  // Change list item 7: Overdue / Due in 7 days count the caller's own
  // engagements; the MP and admin may switch them to the whole firm.
  const [scope, setScope] = useState<FilingScope>('mine');
  useEffect(() => {
    if (typeof window !== 'undefined' && window.localStorage.getItem(SCOPE_KEY) === 'firm') {
      setScope('firm');
    }
  }, []);
  const pickScope = (next: FilingScope): void => {
    setScope(next);
    if (typeof window !== 'undefined') window.localStorage.setItem(SCOPE_KEY, next);
  };
  const summary = useQuery({
    queryKey: ['dashboard', 'summary', scope],
    queryFn: () => apiFetch<DashboardSummary>(`/dashboard/summary?scope=${scope}`),
  });
  // The server says which scope it counted (a non-MP asking for the firm gets their own).
  const counted: FilingScope = summary.data?.filingScope ?? 'mine';

  const folded = useFoldedHref();
  const strip = stripCardsForRole(principal?.effectiveRole).map((c) => ({
    ...c,
    href: folded(cardHref(c, counted)),
  }));
  const firstName = principal?.displayName.split(' ').slice(0, 2).join(' ') ?? '';

  return (
    <div className="space-y-5">
      <Suspense fallback={null}>
        <LandingRedirect />
      </Suspense>
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-ink">Welcome, {firstName}</h1>
        <p className="mt-1 text-sm text-ink-muted">
          Here&rsquo;s what needs your attention today. Click any number or panel to open it.
        </p>
      </div>

      <GettingStarted />

      <RiskSection />

      {/* Stat strip */}
      {summary.isLoading && <Spinner label="Loading your dashboard…" />}
      {summary.isError && (
        <EmptyState>Could not load the dashboard. Check that the API is reachable.</EmptyState>
      )}
      {summary.data?.canSeeFirm && (
        <div className="flex items-center justify-end gap-2" role="group" aria-label="Filing counts">
          <span className="text-xs text-ink-muted">Overdue and due soon:</span>
          {(
            [
              ['mine', 'My engagements'],
              ['firm', 'Whole firm'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={scope === key}
              onClick={() => pickScope(key)}
              className={cn(
                'rounded-full border px-3 py-1 text-xs font-medium transition',
                scope === key
                  ? 'border-primary-600 bg-primary-600 text-white'
                  : 'border-line-strong bg-surface text-ink-muted hover:bg-surface-raised',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {summary.data && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {strip.map((card) => (
            <StatCard key={card.key} card={card} value={summary.data[card.value] as number} />
          ))}
        </div>
      )}

      {/* Row A: engagements · deadlines · tasks */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <div className="xl:col-span-6">
          <MyEngagementsPanel />
        </div>
        <div className="xl:col-span-3">
          <UpcomingDeadlinesPanel />
        </div>
        <div className="xl:col-span-3">
          <MyTasksPanel />
        </div>
      </div>

      {/* Row B: review queue · client deps · calendar · profile */}
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-4">
        <ReviewQueuePanel />
        <ClientDependenciesPanel />
        <ComplianceMiniCalendar />
        <ProfileCard />
      </div>
    </div>
  );
}
