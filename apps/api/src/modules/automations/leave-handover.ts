import type { PoolClient } from 'pg';
import type { LeaveHandoverItem } from '@hsdg/contracts';

/**
 * AU-08 — the open tasks and filings due during one approved leave, read
 * through hsdg.leave_handover_items (the person's manager line, the approver,
 * people ops / MP / admin, or the system). Empty when not the caller's to see.
 */
export async function leaveHandoverItems(
  client: PoolClient,
  leaveId: string,
): Promise<LeaveHandoverItem[]> {
  const { rows } = await client.query<{
    task_id: string;
    kind: 'task' | 'filing';
    title: string;
    client: string;
    due_on: string;
    engagement_id: string;
    instance_id: string | null;
    role: 'doer' | 'reviewer';
  }>(
    `SELECT task_id, kind, title, client, due_on::text, engagement_id, instance_id, role
       FROM hsdg.leave_handover_items($1::uuid)`,
    [leaveId],
  );
  return rows.map((r) => ({
    taskId: r.task_id,
    kind: r.kind,
    title: r.title,
    client: r.client,
    dueOn: r.due_on,
    engagementId: r.engagement_id,
    instanceId: r.instance_id,
    role: r.role,
  }));
}
