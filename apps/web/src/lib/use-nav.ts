'use client';

import { useMemo } from 'react';
import { Building2, Layers, type LucideIcon } from 'lucide-react';
import { FEATURE_FLAG, PERMISSION, type PermissionSlug } from '@hsdg/contracts';
import { mayOpenEngagements } from './client-access';
import { useFeatureFlags } from './feature-flags';
import { useFirmChecks } from './firm-checks';
import type { NavOptions } from './nav';
import { can, type Principal } from './principal';

/** The rollout flags the menu depends on — the sidebar, the phone's bars and More alike. */
export function useNavOptions(): NavOptions {
  const { isOn } = useFeatureFlags();
  const workLinks = isOn(FEATURE_FLAG.workLinks);
  const todayView = isOn(FEATURE_FLAG.todayView);
  const filingRuns = isOn(FEATURE_FLAG.filingRuns);
  const notices = isOn(FEATURE_FLAG.notices);
  const registers = isOn(FEATURE_FLAG.registers);
  const certificates = isOn(FEATURE_FLAG.certificates);
  const clientKyc = isOn(FEATURE_FLAG.clientKyc);
  const itrDesk = isOn(FEATURE_FLAG.itrDesk);
  return useMemo(
    () => ({
      workLinks,
      todayView,
      filingRuns,
      notices,
      registers,
      certificates,
      clientKyc,
      itrDesk,
    }),
    [workLinks, todayView, filingRuns, notices, registers, certificates, clientKyc, itrDesk],
  );
}

/** "New …" quick-create actions, shown only to users who may create that thing. */
export interface CreateAction {
  label: string;
  href: string;
  icon: LucideIcon;
  permission: PermissionSlug;
}
const CREATE_ACTIONS: CreateAction[] = [
  {
    label: 'New engagement',
    href: '/engagements/new',
    icon: Layers,
    permission: PERMISSION.engagementCreate,
  },
  {
    label: 'New client',
    href: '/entities/new',
    icon: Building2,
    permission: PERMISSION.entityManage,
  },
];

export function useCreateActions(principal: Principal): {
  actions: CreateAction[];
  mayTask: boolean;
} {
  const checks = useFirmChecks();
  return {
    actions: CREATE_ACTIONS.filter((a) =>
      // Strict access: only a client's partner or manager opens engagements.
      a.permission === PERMISSION.engagementCreate
        ? mayOpenEngagements(principal, checks)
        : can(principal, a.permission),
    ),
    // A quick task needs only an employee record to give it.
    mayTask: !!principal.employeeId && can(principal, PERMISSION.notificationRead),
  };
}
