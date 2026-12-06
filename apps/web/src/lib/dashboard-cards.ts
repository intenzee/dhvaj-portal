import {
  Briefcase,
  CalendarX2,
  CalendarClock,
  ClipboardCheck,
  ShieldCheck,
  Users,
  AlertTriangle,
  ListTodo,
  TimerOff,
  type LucideIcon,
} from 'lucide-react';
import type { DashboardSummary, RoleSlug } from '@hsdg/contracts';

export type CardTone = 'neutral' | 'info' | 'warn' | 'danger' | 'success';

export interface CardDef {
  key: string;
  label: string;
  /** Which summary count this card shows. */
  value: keyof DashboardSummary;
  /** Where the card links to. */
  href: string;
  tone: CardTone;
  icon: LucideIcon;
  /**
   * The filing counts (Overdue, Due in 7 days) follow Home's scope — the caller's
   * own engagements, or the whole firm for the MP / admin — and so does the list
   * they open (change list item 7).
   */
  filingScoped?: boolean;
}

export type FilingScope = 'mine' | 'firm';

/** A card's link with Home's filing scope carried along, so the list matches the number. */
export function cardHref(card: CardDef, scope: FilingScope): string {
  if (!card.filingScoped) return card.href;
  return `${card.href}${card.href.includes('?') ? '&' : '?'}scope=${scope}`;
}

/** Every card the dashboard can render, defined once. */
const CARDS: Record<string, CardDef> = {
  activeEngagements: {
    key: 'activeEngagements',
    label: 'Active Engagements',
    value: 'activeEngagements',
    href: '/engagements?status=active',
    tone: 'info',
    icon: Briefcase,
  },
  overdue: {
    key: 'overdue',
    label: 'Overdue',
    value: 'overdueCompliance',
    href: '/compliance?filter=overdue',
    tone: 'danger',
    icon: CalendarX2,
    filingScoped: true,
  },
  dueSoon: {
    key: 'dueSoon',
    label: 'Due in 7 days',
    value: 'dueSoonCompliance',
    href: '/compliance?filter=due-soon',
    tone: 'warn',
    icon: CalendarClock,
    filingScoped: true,
  },
  myOverdueTasks: {
    key: 'myOverdueTasks',
    label: 'My overdue tasks',
    value: 'myOverdueTasks',
    href: '/tasks?filter=overdue',
    tone: 'danger',
    icon: TimerOff,
  },
  pendingReviews: {
    key: 'pendingReviews',
    label: 'Pending Reviews',
    value: 'pendingReviews',
    href: '/reviews',
    tone: 'info',
    icon: ClipboardCheck,
  },
  pendingSignoffs: {
    key: 'pendingSignoffs',
    label: 'Pending Sign-offs',
    value: 'pendingSignoffs',
    href: '/reviews?filter=signoff',
    tone: 'success',
    icon: ShieldCheck,
  },
  clientDependencies: {
    key: 'clientDependencies',
    label: 'Client Dependencies',
    value: 'openClientDependencies',
    href: '/client-dependencies',
    tone: 'info',
    icon: Users,
  },
  highRisk: {
    key: 'highRisk',
    label: 'High Risk',
    value: 'highRisk',
    href: '/reviews?filter=high-risk',
    tone: 'danger',
    icon: AlertTriangle,
  },
  myTasks: {
    key: 'myTasks',
    label: 'My Tasks',
    value: 'myOpenTasks',
    href: '/tasks',
    tone: 'neutral',
    icon: ListTodo,
  },
};

/**
 * Which cards each role sees on Home. One portal, permission-driven experiences
 * (§22): the numbers are already RLS-scoped, so this is purely about emphasis.
 */
const ROLE_CARD_KEYS: Record<RoleSlug, string[]> = {
  managing_partner: [
    'activeEngagements',
    'overdue',
    'dueSoon',
    'myOverdueTasks',
    'pendingReviews',
    'pendingSignoffs',
    'clientDependencies',
    'highRisk',
    'myTasks',
  ],
  partner: [
    'activeEngagements',
    'overdue',
    'dueSoon',
    'myOverdueTasks',
    'pendingReviews',
    'pendingSignoffs',
    'clientDependencies',
    'highRisk',
    'myTasks',
  ],
  manager: [
    'activeEngagements',
    'overdue',
    'dueSoon',
    'myOverdueTasks',
    'pendingReviews',
    'clientDependencies',
    'myTasks',
  ],
  senior: ['myTasks', 'myOverdueTasks', 'dueSoon', 'clientDependencies'],
  article: ['myTasks', 'myOverdueTasks', 'dueSoon'],
  admin: ['myTasks', 'myOverdueTasks', 'overdue', 'dueSoon'],
  // Desk roles land on their own desk (/accounts, /people), not Home.
  accountant: [],
  hr: [],
};

/** The ordered cards for a role (empty if the role is unknown). */
export function cardsForRole(role: RoleSlug | undefined): CardDef[] {
  if (!role) return [CARDS.myTasks!];
  const keys = ROLE_CARD_KEYS[role] ?? ['myTasks'];
  return keys.map((k) => CARDS[k]!).filter(Boolean);
}

/** The headline metrics for the top stat strip — the role's cards minus My Tasks (its own panel), capped at 8. */
export function stripCardsForRole(role: RoleSlug | undefined): CardDef[] {
  return cardsForRole(role)
    .filter((c) => c.key !== 'myTasks')
    .slice(0, 8);
}
