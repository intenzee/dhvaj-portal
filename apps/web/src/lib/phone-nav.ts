import { Home, type LucideIcon } from 'lucide-react';
import { ROLE } from '@hsdg/contracts';
import {
  activeNavHref,
  landingPath,
  NAV_ITEMS,
  visibleNav,
  type NavItem,
  type NavOptions,
} from './nav';
import type { Principal } from './principal';
import { TEAM_WORK_ROLES } from './team-work';

/** The phone's bottom bar and its Back button. Pure — tested. */

export interface PhoneTab {
  label: string;
  href: string;
  icon: LucideIcon;
  badge?: NavItem['badge'];
}

/** Partners and managers run a team; everyone else works a list and a day. */
function leads(principal: Principal): boolean {
  const held = principal.effectiveRole ? [principal.effectiveRole] : principal.roles;
  return held.some((r) => TEAM_WORK_ROLES.includes(r));
}

/**
 * The tabs between nothing and Chat / More: Home, then two by role — Team Work
 * and Clients for partners and managers, My Work and Time sheet for the rest.
 * Someone who cannot open one of them (an accountant has no My Work) gets the
 * next screen they do use.
 */
export function phoneTabs(principal: Principal, opts: NavOptions): PhoneTab[] {
  const home = landingPath(principal, opts);
  const seen = visibleNav(principal, opts);
  const wanted: [href: string, label: string][] = leads(principal)
    ? [
        ['/team-work', 'Team Work'],
        ['/entities', 'Clients'],
      ]
    : [
        ['/my-work', 'My Work'],
        ['/attendance', 'Time sheet'],
      ];
  const held = principal.roles;
  const spare: [href: string, label: string][] = held.includes(ROLE.accountant)
    ? [['/billing', 'Billing']]
    : held.includes(ROLE.hr)
      ? [['/people/employees', 'Employees']]
      : [];
  const two = [...wanted, ...spare, ['/attendance', 'Time sheet'] as [string, string]]
    .filter(([href], i, all) => all.findIndex(([h]) => h === href) === i && href !== home)
    .flatMap(([href, label]) => {
      const item = seen.find((i) => i.href === href);
      return item ? [{ label, href, icon: item.icon, badge: item.badge }] : [];
    })
    .slice(0, 2);
  const homeIcon = seen.find((i) => i.href === home)?.icon ?? Home;
  return [{ label: 'Home', href: home, icon: homeIcon }, ...two];
}

/** The tab a screen belongs to, or null (then it is More's). */
export function activeTab(tabs: readonly PhoneTab[], pathname: string): string | null {
  const nav = activeNavHref(NAV_ITEMS, pathname);
  return tabs.find((t) => t.href === pathname || t.href === nav)?.href ?? null;
}

/**
 * Where Back goes when the app was opened straight onto a screen (an alert, a
 * link) and there is nothing to go back to: the list the screen belongs to,
 * or More for a list itself.
 */
export function parentPath(pathname: string): string {
  const above = NAV_ITEMS.map((i) => i.href)
    .filter((h) => h !== '/' && pathname.startsWith(`${h}/`))
    .sort((a, b) => b.length - a.length)[0];
  return above ?? '/more';
}

/** The screens behind the current one. Going back to the last of them drops a step. Pure — tested. */
export function stepTrail(trail: readonly string[], pathname: string): string[] {
  if (trail[trail.length - 1] === pathname) return [...trail];
  if (trail[trail.length - 2] === pathname) return trail.slice(0, -1);
  return [...trail, pathname];
}

/** The name of the menu entry a screen sits under, for the top bar. */
export function screenName(pathname: string): string {
  const href = activeNavHref(NAV_ITEMS, pathname);
  return (
    NAV_ITEMS.find((i) => i.href === href && href !== '/')?.label ??
    (pathname.startsWith('/quick-tasks') ? 'Quick tasks' : '')
  );
}
