import type { EngagementDetail, TeamMember } from '@/lib/types';

/** Who can take work over on an engagement: its partner, its manager, then its team. */
export function engagementPeople(
  leads:
    | Pick<
        EngagementDetail,
        | 'engagementPartnerId'
        | 'engagementPartnerName'
        | 'engagementManagerId'
        | 'engagementManagerName'
      >
    | undefined,
  team: TeamMember[],
  exceptId?: string | null,
): Map<string, string> {
  const people = new Map<string, string>();
  if (leads?.engagementPartnerId)
    people.set(
      leads.engagementPartnerId,
      `${leads.engagementPartnerName ?? 'Partner'} — Engagement Partner`,
    );
  if (leads?.engagementManagerId)
    people.set(leads.engagementManagerId, `${leads.engagementManagerName ?? 'Manager'} — Manager`);
  for (const m of team) if (!people.has(m.employeeId)) people.set(m.employeeId, m.employeeName);
  if (exceptId) people.delete(exceptId);
  return people;
}
