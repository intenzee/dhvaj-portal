import type { PoolClient } from 'pg';

/**
 * Change list 12 — the caller has opened a task (or acted on it), so it is no
 * longer "New" for them. hsdg.task_opens holds only the caller's own rows
 * (RLS). Returns false, writing nothing, for a task the caller cannot see.
 */
export async function markTaskOpened(client: PoolClient, taskId: string): Promise<boolean> {
  const { rows } = await client.query<{ id: string }>(`SELECT id FROM hsdg.tasks WHERE id = $1`, [
    taskId,
  ]);
  if (!rows[0]) return false;
  await client.query(
    `INSERT INTO hsdg.task_opens (task_id, employee_id)
     SELECT $1, hsdg.ctx_employee_id() WHERE hsdg.ctx_employee_id() IS NOT NULL
     ON CONFLICT (task_id, employee_id) DO UPDATE SET opened_at = now()`,
    [taskId],
  );
  return true;
}
