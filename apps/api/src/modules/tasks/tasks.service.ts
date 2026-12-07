import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  FIRM_CHECK,
  NOTIFICATION_TYPE,
  ROLE,
  type EngagementKind,
  type FirmChecks,
  type TaskPriority,
  type TaskStatus,
  type WorkSection,
  type WorkType,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import {
  type WorkLinkSqlRow,
  withWorkLinks,
  workFilingContextOf,
  workLinkFilingOf,
  workLinkOf,
} from '../../common/work-links';
import type { RlsContext } from '../../database/rls-context';
import type { PageParams, PageResult } from '../../common/pagination/pagination.dto';
import { translatePgError as mapPgError } from '../../common/errors/pg-error.util';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { firmChecks, isStrict } from '../workflow-settings/firm-checks';
import { ensureOnEngagement } from './task-people';
import type {
  ApproveOutOfScopeInput,
  CreateTaskInput,
  MyTaskRecord,
  TaskDetail,
  TaskDependencyRef,
  TaskListFilter,
  TaskRecord,
  UpdateTaskInput,
} from './tasks.types';
import { TAKE_OVER_CALENDAR_TASK_SQL } from './calendar-tasks';
import { markTaskOpened } from './task-opens';

export interface TaskRow {
  id: string;
  engagement_id: string;
  title: string;
  description: string | null;
  assigned_to_employee_id: string | null;
  assigned_to_name: string | null;
  created_by_employee_id: string | null;
  created_by_name: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  is_overdue: boolean;
  blocked_by_open_count: number;
  completed_at: Date | null;
  completed_by_employee_id: string | null;
  completed_by_name: string | null;
  is_out_of_scope: boolean;
  is_billable: boolean;
  out_of_scope_approved_at: Date | null;
  out_of_scope_approved_by_employee_id: string | null;
  out_of_scope_approved_by_name: string | null;
  engagement_service_id: string | null;
  stream: string | null;
  reviewer_employee_id: string | null;
  reviewer_name: string | null;
  work_type: WorkType | null;
  source_compliance_instance_id: string | null;
  audit_work_area_id: string | null;
  sent_for_review_at: Date | null;
  review_started_at: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  assigned_by_employee_id: string | null;
  assigned_by_name: string | null;
  started_at: Date | null;
}

const NOT_ON_TEAM =
  'A task can only be assigned to an employee on the engagement (EP, manager, or team).';

export interface TaskEditOptions {
  /**
   * The caller has already decided who may (Filing runs: a lead, or the
   * stream lead where the firm allows it), so the role pre-check is skipped;
   * RLS still applies.
   */
  callerAuthorised?: boolean;
}

/** Who held engagement.manage when adding and editing tasks needed it. */
const TASK_EDITOR_ROLES: string[] = [ROLE.managingPartner, ROLE.admin, ROLE.partner, ROLE.manager];

export const TASK_BASE = `
  SELECT t.id, t.engagement_id, t.title, t.description,
         t.assigned_to_employee_id, ae.full_name AS assigned_to_name,
         t.created_by_employee_id, ce.full_name AS created_by_name,
         t.status, t.priority, t.due_date::text,
         (t.status NOT IN ('done', 'cancelled') AND t.due_date IS NOT NULL AND t.due_date < CURRENT_DATE)
           AS is_overdue,
         (SELECT count(*) FROM hsdg.task_dependencies d
            JOIN hsdg.tasks bt ON bt.id = d.depends_on_task_id
            WHERE d.task_id = t.id AND bt.status NOT IN ('done', 'cancelled'))::int
           AS blocked_by_open_count,
         t.completed_at, t.completed_by_employee_id, cbe.full_name AS completed_by_name,
         t.is_out_of_scope, t.is_billable,
         t.out_of_scope_approved_at, t.out_of_scope_approved_by_employee_id,
         obe.full_name AS out_of_scope_approved_by_name,
         t.engagement_service_id, tsv.stream, t.reviewer_employee_id, re.full_name AS reviewer_name,
         t.work_type, t.source_compliance_instance_id, t.audit_work_area_id,
         t.sent_for_review_at, t.review_started_at,
         t.version, t.created_at, t.updated_at,
         t.assigned_by_employee_id, gbe.full_name AS assigned_by_name, t.started_at
  FROM hsdg.tasks t
  LEFT JOIN hsdg.employees ae ON ae.id = t.assigned_to_employee_id
  LEFT JOIN hsdg.employees ce ON ce.id = t.created_by_employee_id
  LEFT JOIN hsdg.employees cbe ON cbe.id = t.completed_by_employee_id
  LEFT JOIN hsdg.employees obe ON obe.id = t.out_of_scope_approved_by_employee_id
  LEFT JOIN hsdg.employees re ON re.id = t.reviewer_employee_id
  LEFT JOIN hsdg.employees gbe ON gbe.id = t.assigned_by_employee_id
  LEFT JOIN hsdg.engagement_services tes ON tes.id = t.engagement_service_id
  LEFT JOIN hsdg.services tsv ON tsv.id = tes.service_id`;

/**
 * Engagement tasks (Phase 9). Members read; leads create/assign/remove; the
 * assignee (who may be a senior/article) may progress their own task. A task
 * cannot be marked done while it still has an unfinished blocker, and a
 * dependency cannot be added if it would create a cycle.
 */
@Injectable()
export class TasksService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async create(
    ctx: RlsContext,
    engagementId: string,
    input: CreateTaskInput,
    opts: TaskEditOptions = {},
  ): Promise<TaskRecord> {
    return this.db.withRlsContext(ctx, async (client) => {
      // The role comes first: a lead-only firm refuses a senior with 403
      // whether or not they can see the engagement.
      const checks = await this.requireTaskEditor(client, ctx, opts);
      await this.requireEngagement(client, engagementId);
      if (input.assignedToEmployeeId) {
        await ensureOnEngagement(
          client,
          engagementId,
          input.assignedToEmployeeId,
          checks,
          NOT_ON_TEAM,
        );
      }
      if (input.reviewerEmployeeId) {
        await ensureOnEngagement(
          client,
          engagementId,
          input.reviewerEmployeeId,
          checks,
          NOT_ON_TEAM,
        );
      }
      const links = await this.resolveWorkLinks(client, engagementId, input);
      if (input.auditAreaId) await this.requireAuditArea(client, engagementId, input.auditAreaId);
      let id: string;
      try {
        const params = [
          engagementId,
          input.title,
          input.description ?? null,
          input.assignedToEmployeeId ?? null,
          ctx.employeeId ?? null,
          input.priority ?? null,
          input.dueDate ?? null,
          input.isOutOfScope ?? null,
          input.isBillable ?? null,
          links.engagementServiceId,
          input.reviewerEmployeeId ?? null,
          input.workType ?? (input.complianceInstanceId ? 'filing' : null),
          input.complianceInstanceId ?? null,
          input.auditAreaId ?? null,
        ];
        // A filing's untouched calendar task is taken over, not doubled (C-1).
        const taken = input.complianceInstanceId
          ? await client.query<{ id: string }>(TAKE_OVER_CALENDAR_TASK_SQL, params)
          : null;
        const { rows } = taken?.rows.length
          ? taken
          : await client.query<{ id: string }>(
              `INSERT INTO hsdg.tasks
               (engagement_id, title, description, assigned_to_employee_id, created_by_employee_id,
                priority, due_date, is_out_of_scope, is_billable,
                engagement_service_id, reviewer_employee_id, work_type, source_compliance_instance_id,
                audit_work_area_id)
             VALUES ($1,$2,$3,$4,$5,COALESCE($6,'normal'),$7,COALESCE($8,false),COALESCE($9,false),
                     $10,$11,$12,$13,$14)
             RETURNING id`,
              params,
            );
        id = rows[0]!.id;
      } catch (err) {
        throw mapTaskError(err);
      }
      const task = await this.selectTask(client, id, engagementId);
      await this.audit.recordWith(client, ctx, {
        action: 'task.created',
        objectType: 'task',
        objectId: id,
        after: { engagementId, title: input.title, assignedTo: input.assignedToEmployeeId ?? null },
      });
      await this.notifyAssignee(
        client,
        ctx,
        engagementId,
        id,
        input.assignedToEmployeeId,
        input.title,
      );
      return task!;
    });
  }

  async list(
    ctx: RlsContext,
    engagementId: string,
    page: PageParams,
    filter: TaskListFilter,
  ): Promise<PageResult<TaskRecord>> {
    return this.db.withRlsContext(ctx, async (client) => {
      await this.requireEngagement(client, engagementId);
      const params: unknown[] = [engagementId];
      const conds: string[] = ['t.engagement_id = $1'];
      if (filter.status) {
        params.push(filter.status);
        conds.push(`t.status = $${params.length}`);
      }
      if (filter.assignedToEmployeeId) {
        params.push(filter.assignedToEmployeeId);
        conds.push(`t.assigned_to_employee_id = $${params.length}`);
      }
      if (filter.engagementServiceId) {
        params.push(filter.engagementServiceId);
        conds.push(`t.engagement_service_id = $${params.length}`);
      }
      if (filter.stream) {
        params.push(filter.stream);
        conds.push(`tsv.stream = $${params.length}`);
      }
      if (filter.workType) {
        params.push(filter.workType);
        conds.push(`t.work_type = $${params.length}`);
      }
      if (filter.complianceInstanceId) {
        params.push(filter.complianceInstanceId);
        conds.push(`t.source_compliance_instance_id = $${params.length}`);
      }
      if (filter.openOnly) conds.push(`t.status NOT IN ('done', 'cancelled')`);
      const where = `WHERE ${conds.join(' AND ')}`;
      params.push(page.limit, page.offset);
      const { rows } = await client.query<TaskRow>(
        `${TASK_BASE} ${where}
         ORDER BY t.due_date NULLS LAST, t.created_at
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      );
      const totalRes = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM hsdg.tasks t
           LEFT JOIN hsdg.engagement_services tes ON tes.id = t.engagement_service_id
           LEFT JOIN hsdg.services tsv ON tsv.id = tes.service_id
         ${where}`,
        params.slice(0, params.length - 2),
      );
      return { items: rows.map(mapTask), total: Number(totalRes.rows[0]?.total ?? 0) };
    });
  }

  async getOne(ctx: RlsContext, engagementId: string, taskId: string): Promise<TaskDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const detail = await this.selectTaskDetail(client, taskId, engagementId);
      if (!detail) throw new NotFoundException('Task not found.');
      return detail;
    });
  }

  /** Full detail (task + its blockers) on the given client — same transaction. */
  private async selectTaskDetail(
    client: PoolClient,
    taskId: string,
    engagementId: string,
  ): Promise<TaskDetail | null> {
    const task = await this.selectTask(client, taskId, engagementId);
    if (!task) return null;
    const { rows } = await client.query<{
      id: string;
      depends_on_task_id: string;
      title: string;
      status: TaskStatus;
    }>(
      `SELECT d.id, d.depends_on_task_id, bt.title, bt.status
       FROM hsdg.task_dependencies d JOIN hsdg.tasks bt ON bt.id = d.depends_on_task_id
       WHERE d.task_id = $1 ORDER BY d.created_at`,
      [taskId],
    );
    const dependsOn: TaskDependencyRef[] = rows.map((r) => ({
      id: r.id,
      dependsOnTaskId: r.depends_on_task_id,
      dependsOnTitle: r.title,
      dependsOnStatus: r.status,
    }));
    return { ...task, dependsOn };
  }

  /** Update task fields (title/description/assignee/priority/due) — leads only via RLS. */
  async update(
    ctx: RlsContext,
    engagementId: string,
    taskId: string,
    input: UpdateTaskInput,
    opts: TaskEditOptions = {},
  ): Promise<TaskRecord> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await this.selectTask(client, taskId, engagementId);
      if (!before) throw new NotFoundException('Task not found.');
      const checks = await this.requireTaskEditor(client, ctx, opts);
      if (input.assignedToEmployeeId) {
        await ensureOnEngagement(
          client,
          engagementId,
          input.assignedToEmployeeId,
          checks,
          NOT_ON_TEAM,
        );
      }
      if (input.reviewerEmployeeId) {
        await ensureOnEngagement(
          client,
          engagementId,
          input.reviewerEmployeeId,
          checks,
          NOT_ON_TEAM,
        );
      }
      if (input.engagementServiceId) {
        await this.resolveWorkLinks(client, engagementId, {
          engagementServiceId: input.engagementServiceId,
        });
      }
      if (input.auditAreaId) await this.requireAuditArea(client, engagementId, input.auditAreaId);
      const sets: string[] = [];
      const params: unknown[] = [];
      const set = (col: string, val: unknown): void => {
        params.push(val);
        sets.push(`${col} = $${params.length}`);
      };
      if (input.title !== undefined) set('title', input.title);
      if (input.description !== undefined) set('description', input.description);
      if (input.assignedToEmployeeId !== undefined)
        set('assigned_to_employee_id', input.assignedToEmployeeId);
      // Handed to someone new: record who gave it and when (change list 12 — "New").
      if (
        input.assignedToEmployeeId !== undefined &&
        input.assignedToEmployeeId !== before.assignedToId
      ) {
        set('assigned_by_employee_id', ctx.employeeId ?? null);
        sets.push('assigned_at = now()');
      }
      if (input.priority !== undefined) set('priority', input.priority);
      if (input.dueDate !== undefined) set('due_date', input.dueDate);
      if (input.engagementServiceId !== undefined)
        set('engagement_service_id', input.engagementServiceId);
      if (input.reviewerEmployeeId !== undefined)
        set('reviewer_employee_id', input.reviewerEmployeeId);
      if (input.workType !== undefined) set('work_type', input.workType);
      if (input.auditAreaId !== undefined) set('audit_work_area_id', input.auditAreaId);
      if (sets.length === 0) return before;

      await this.versionedUpdate(client, taskId, engagementId, sets, params, input.version, false);
      const after = await this.selectTask(client, taskId, engagementId);
      await this.audit.recordWith(client, ctx, {
        action: 'task.updated',
        objectType: 'task',
        objectId: taskId,
        after: { engagementId },
      });
      // Notify a newly-assigned member (assignment changed to someone else).
      if (input.assignedToEmployeeId && input.assignedToEmployeeId !== before.assignedToId) {
        await this.notifyAssignee(
          client,
          ctx,
          engagementId,
          taskId,
          input.assignedToEmployeeId,
          after!.title,
        );
      }
      return after!;
    });
  }

  /**
   * §31 — a lead approves an out-of-scope request: it becomes approved work
   * (optionally billable) WITHOUT touching the engagement's historical scope.
   * Lead-only (a plain assignee may progress the task but not approve billing).
   */
  async approveOutOfScope(
    ctx: RlsContext,
    engagementId: string,
    taskId: string,
    input: ApproveOutOfScopeInput,
  ): Promise<TaskRecord> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await this.selectTask(client, taskId, engagementId);
      if (!before) throw new NotFoundException('Task not found.');
      if (!before.isOutOfScope) {
        throw new BadRequestException('This task is not flagged as out-of-scope.');
      }
      const { rows: leadRows } = await client.query<{ lead: boolean }>(
        `SELECT hsdg.is_engagement_lead($1) AS lead`,
        [engagementId],
      );
      if (!leadRows[0]?.lead) {
        throw new ForbiddenException('Only an engagement lead may approve out-of-scope work.');
      }
      const sets: string[] = ['out_of_scope_approved_at = now()'];
      const params: unknown[] = [];
      params.push(ctx.employeeId ?? null);
      sets.push(`out_of_scope_approved_by_employee_id = $${params.length}`);
      if (input.isBillable !== undefined) {
        params.push(input.isBillable);
        sets.push(`is_billable = $${params.length}`);
      }
      await this.versionedUpdate(client, taskId, engagementId, sets, params, input.version, false);
      const after = await this.selectTask(client, taskId, engagementId);
      await this.audit.recordWith(client, ctx, {
        action: 'task.out_of_scope_approved',
        objectType: 'task',
        objectId: taskId,
        before: { isBillable: before.isBillable },
        after: { isBillable: after!.isBillable, approvedAt: after!.outOfScopeApprovedAt },
      });
      return after!;
    });
  }

  /** Add a blocker (this task depends on another). Leads only; rejects cycles. */
  async addDependency(
    ctx: RlsContext,
    engagementId: string,
    taskId: string,
    dependsOnTaskId: string,
  ): Promise<TaskDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const task = await this.selectTask(client, taskId, engagementId);
      if (!task) throw new NotFoundException('Task not found.');
      if (taskId === dependsOnTaskId) {
        throw new BadRequestException('A task cannot depend on itself.');
      }
      // Cycle check: would `taskId` already be reachable by following the
      // blocker's own dependency chain? If so, adding this edge closes a loop.
      const cycle = await client.query(
        `WITH RECURSIVE reach AS (
           SELECT depends_on_task_id AS t FROM hsdg.task_dependencies WHERE task_id = $1
           UNION
           SELECT d.depends_on_task_id FROM hsdg.task_dependencies d JOIN reach r ON d.task_id = r.t
         )
         SELECT 1 FROM reach WHERE t = $2 LIMIT 1`,
        [dependsOnTaskId, taskId],
      );
      if (cycle.rows[0]) {
        throw new BadRequestException('That dependency would create a cycle.');
      }
      try {
        await client.query(
          `INSERT INTO hsdg.task_dependencies (task_id, depends_on_task_id, engagement_id)
           VALUES ($1,$2,$3)`,
          [taskId, dependsOnTaskId, engagementId],
        );
      } catch (err) {
        throw mapTaskError(err);
      }
      await this.bumpVersion(client, taskId, engagementId);
      await this.audit.recordWith(client, ctx, {
        action: 'task.dependency_added',
        objectType: 'task',
        objectId: taskId,
        after: { dependsOnTaskId },
      });
      return (await this.selectTaskDetail(client, taskId, engagementId))!;
    });
  }

  async removeDependency(
    ctx: RlsContext,
    engagementId: string,
    taskId: string,
    dependencyId: string,
  ): Promise<TaskDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const result = await client.query(
        `DELETE FROM hsdg.task_dependencies
         WHERE id = $1 AND task_id = $2 AND engagement_id = $3`,
        [dependencyId, taskId, engagementId],
      );
      if ((result.rowCount ?? 0) === 0) {
        throw new NotFoundException('Task dependency not found.');
      }
      await this.bumpVersion(client, taskId, engagementId);
      await this.audit.recordWith(client, ctx, {
        action: 'task.dependency_removed',
        objectType: 'task',
        objectId: taskId,
        after: { dependencyId },
      });
      return (await this.selectTaskDetail(client, taskId, engagementId))!;
    });
  }

  /**
   * Tasks assigned to the caller across every engagement they can see ("My
   * Work"). `scope: 'team'` (WF-106, engagement.manage — checked by the
   * controller) lists every task, whoever holds it, on engagements the caller
   * manages or is the partner on. Each row carries its filing's context and a
   * `link` (WF-102).
   */
  async myTasks(
    ctx: RlsContext,
    page: PageParams,
    filter: {
      status?: TaskStatus;
      overdueOnly?: boolean;
      sections?: WorkSection[];
      scope?: 'mine' | 'team';
    },
  ): Promise<PageResult<MyTaskRecord>> {
    return this.db.withRlsContext(ctx, async (client) => {
      if (!ctx.employeeId) return { items: [], total: 0 };
      const params: unknown[] = [ctx.employeeId];
      const conds =
        filter.scope === 'team'
          ? [
              // An ARRAY() sub-select runs once (an InitPlan) and probes tasks by
              // engagement; an EXISTS here became a semi-join rescanning tasks.
              `t.engagement_id = ANY(ARRAY(SELECT teng.id FROM hsdg.engagements teng
                                            WHERE teng.engagement_manager_id = $1
                                               OR teng.engagement_partner_id = $1))`,
            ]
          : ['t.assigned_to_employee_id = $1'];
      if (filter.status) {
        params.push(filter.status);
        conds.push(`t.status = $${params.length}`);
      }
      if (filter.overdueOnly) {
        conds.push(
          `t.status NOT IN ('done','cancelled') AND t.due_date IS NOT NULL AND t.due_date < CURRENT_DATE`,
        );
      }
      if (filter.sections?.length) {
        // A task's stream is its engagement service's; Statutory Audit and
        // Assignments are the engagement's kind ('compliance' is no section).
        params.push(filter.sections);
        const p = `$${params.length}::text[]`;
        conds.push(`(EXISTS (SELECT 1 FROM hsdg.engagement_services ses
                              JOIN hsdg.services ss ON ss.id = ses.service_id
                             WHERE ses.id = t.engagement_service_id AND ss.stream = ANY(${p}))
                     OR EXISTS (SELECT 1 FROM hsdg.engagements seng
                                 WHERE seng.id = t.engagement_id AND seng.kind = ANY(${p})))`);
      }
      const where = `WHERE ${conds.join(' AND ')}`;
      params.push(page.limit, page.offset);
      const { rows } = await client.query<MyTaskRow>(
        withWorkLinks(
          `${myTaskSelect()} ${where}
           ORDER BY t.due_date NULLS LAST, t.created_at
           LIMIT $${params.length - 1} OFFSET $${params.length}`,
          'source_compliance_instance_id',
          'p.due_date NULLS LAST, p.created_at',
        ),
        params,
      );
      const totalRes = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM hsdg.tasks t ${where}`,
        params.slice(0, params.length - 2),
      );
      return {
        items: rows.map(myTaskOf),
        total: Number(totalRes.rows[0]?.total ?? 0),
      };
    });
  }

  /**
   * Change list 12 — single tasks (not in a set) one person gave another, on
   * engagements the caller can see: given to the caller (`to_me`) or by them
   * (`by_me`). Open ones, and those closed in the last 30 days; newest first.
   */
  async givenTasks(ctx: RlsContext, side: 'to_me' | 'by_me'): Promise<MyTaskRecord[]> {
    return this.db.withRlsContext(ctx, async (client) => {
      if (!ctx.employeeId) return [];
      const mine = side === 'to_me' ? 't.assigned_to_employee_id = $1' : `${TASK_GIVER_SQL} = $1`;
      const { rows } = await client.query<MyTaskRow>(
        withWorkLinks(
          `${myTaskSelect()}
            WHERE ${mine} AND t.work_set_id IS NULL
              AND t.assigned_to_employee_id IS NOT NULL
              AND ${TASK_GIVER_SQL} IS NOT NULL
              AND ${TASK_GIVER_SQL} <> t.assigned_to_employee_id
              AND (t.status NOT IN ('done', 'cancelled')
                   OR t.updated_at > now() - interval '30 days')
            ORDER BY COALESCE(t.assigned_at, t.created_at) DESC, t.id
            LIMIT ${GIVEN_TASKS_MAX}`,
          'source_compliance_instance_id',
          'p.given_at DESC, p.id',
        ),
        [ctx.employeeId],
      );
      return rows.map(myTaskOf);
    });
  }

  /** How many tasks are "New" for the caller (given, not yet opened). */
  async newTaskCount(ctx: RlsContext): Promise<number> {
    return this.db.withRlsContext(ctx, async (client) => {
      if (!ctx.employeeId) return 0;
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM hsdg.tasks t
          WHERE t.assigned_to_employee_id = $1 AND ${TASK_IS_NEW_SQL}`,
        [ctx.employeeId],
      );
      return rows[0]?.n ?? 0;
    });
  }

  /** The caller opened a task: it is no longer "New" for them. 404 when not visible. */
  async markOpened(ctx: RlsContext, taskId: string): Promise<void> {
    await this.db.withRlsContext(ctx, async (client) => {
      if (!(await markTaskOpened(client, taskId))) throw new NotFoundException('Task not found.');
    });
  }

  // ── internals ──────────────────────────────────────────────────────────

  /**
   * Validate a task's stream / filing links against its engagement. A task linked
   * to a filing inherits the filing's stream when none is given.
   */
  private async resolveWorkLinks(
    client: PoolClient,
    engagementId: string,
    input: { engagementServiceId?: string | null; complianceInstanceId?: string | null },
  ): Promise<{ engagementServiceId: string | null }> {
    let engagementServiceId = input.engagementServiceId ?? null;
    if (engagementServiceId) {
      const { rows } = await client.query(
        `SELECT 1 FROM hsdg.engagement_services WHERE id = $1 AND engagement_id = $2`,
        [engagementServiceId, engagementId],
      );
      if (!rows[0]) throw new BadRequestException('That stream is not on this engagement.');
    }
    if (input.complianceInstanceId) {
      const { rows } = await client.query<{ engagement_service_id: string | null }>(
        `SELECT engagement_service_id FROM hsdg.compliance_instances
          WHERE id = $1 AND engagement_id = $2`,
        [input.complianceInstanceId, engagementId],
      );
      if (!rows[0]) throw new BadRequestException('That filing is not on this engagement.');
      engagementServiceId ??= rows[0].engagement_service_id;
    }
    return { engagementServiceId };
  }

  /** A task's audit area must be an area of its own engagement's audit file. */
  private async requireAuditArea(
    client: PoolClient,
    engagementId: string,
    auditAreaId: string,
  ): Promise<void> {
    const { rows } = await client.query(
      `SELECT 1 FROM hsdg.audit_work_areas WHERE id = $1 AND engagement_id = $2`,
      [auditAreaId, engagementId],
    );
    if (!rows[0])
      throw new BadRequestException('That area is not in this engagement’s audit file.');
  }

  private async requireEngagement(client: PoolClient, engagementId: string): Promise<void> {
    const eng = await client.query(`SELECT 1 FROM hsdg.engagements WHERE id = $1`, [engagementId]);
    if (!eng.rows[0]) throw new NotFoundException('Engagement not found.');
  }

  /** Notify a task's assignee (skipping self-assignment), atomically with the change. */
  private async notifyAssignee(
    client: PoolClient,
    ctx: RlsContext,
    engagementId: string,
    taskId: string,
    assigneeId: string | null | undefined,
    title: string,
  ): Promise<void> {
    if (!assigneeId || assigneeId === ctx.employeeId) return;
    await this.notifications.emitWith(client, ctx, {
      type: NOTIFICATION_TYPE.taskAssigned,
      recipientEmployeeIds: [assigneeId],
      title: `Task assigned: ${title}`,
      engagementId,
      objectType: 'task',
      objectId: taskId,
    });
  }

  /** The assignee must be on the engagement (EP, manager, or team) so RLS lets them see it. */
  /**
   * Adding and editing tasks is for those who manage engagements while
   * task_assignee_only is on (RLS then keeps it to the engagement's leads);
   * with it off any member may (tasks_insert_member / tasks_update_member).
   */
  private async requireTaskEditor(
    client: PoolClient,
    ctx: RlsContext,
    opts: TaskEditOptions = {},
  ): Promise<FirmChecks> {
    const checks = await firmChecks(client);
    if (isStrict(checks, FIRM_CHECK.taskAssigneeOnly) && !opts.callerAuthorised) {
      const mine = new Set([ctx.role, ...(ctx.roles ?? [])]);
      if (!TASK_EDITOR_ROLES.some((r) => mine.has(r))) {
        throw new ForbiddenException('Only an engagement lead may add or edit tasks.');
      }
    }
    return checks;
  }

  private async versionedUpdate(
    client: PoolClient,
    taskId: string,
    engagementId: string,
    sets: string[],
    setParams: unknown[],
    expectedVersion: number | undefined,
    assigneeMayWrite: boolean,
  ): Promise<void> {
    const params = [...setParams, taskId, engagementId];
    const idParam = `$${params.length - 1}`;
    const engParam = `$${params.length}`;
    let versionClause = '';
    if (expectedVersion !== undefined) {
      params.push(expectedVersion);
      versionClause = ` AND version = $${params.length}`;
    }
    let updated: number;
    try {
      const result = await client.query(
        `UPDATE hsdg.tasks SET ${[...sets, 'version = version + 1'].join(', ')}
         WHERE id = ${idParam} AND engagement_id = ${engParam}${versionClause}`,
        params,
      );
      updated = result.rowCount ?? 0;
    } catch (err) {
      throw mapTaskError(err);
    }
    if (updated === 0) {
      // The row is visible (we loaded it), so 0 rows is a stale version or an
      // RLS write-denial (a non-assignee non-lead on a status update).
      const current = await this.selectTask(client, taskId, engagementId);
      if (current && expectedVersion !== undefined && current.version !== expectedVersion) {
        throw new ConflictException(
          'Task was modified by someone else. Refresh and retry (stale version).',
        );
      }
      throw new ForbiddenException(
        assigneeMayWrite
          ? 'Only the assignee or an engagement lead may update this task.'
          : 'Only an engagement lead may update this task.',
      );
    }
  }

  private async bumpVersion(
    client: PoolClient,
    taskId: string,
    engagementId: string,
  ): Promise<void> {
    await client.query(
      `UPDATE hsdg.tasks SET version = version + 1 WHERE id = $1 AND engagement_id = $2`,
      [taskId, engagementId],
    );
  }

  /** One task on the given client (same transaction). Used by the workflow service. */
  async selectTask(
    client: PoolClient,
    taskId: string,
    engagementId: string,
  ): Promise<TaskRecord | null> {
    const { rows } = await client.query<TaskRow>(
      `${TASK_BASE} WHERE t.id = $1 AND t.engagement_id = $2`,
      [taskId, engagementId],
    );
    return rows[0] ? mapTask(rows[0]) : null;
  }
}

function mapTask(row: TaskRow): TaskRecord {
  return {
    id: row.id,
    engagementId: row.engagement_id,
    title: row.title,
    description: row.description,
    assignedToId: row.assigned_to_employee_id,
    assignedToName: row.assigned_to_name,
    createdById: row.created_by_employee_id,
    createdByName: row.created_by_name,
    status: row.status,
    priority: row.priority,
    dueDate: row.due_date,
    isOverdue: row.is_overdue,
    blockedByOpenCount: Number(row.blocked_by_open_count),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
    completedById: row.completed_by_employee_id,
    completedByName: row.completed_by_name,
    isOutOfScope: row.is_out_of_scope,
    isBillable: row.is_billable,
    outOfScopeApprovedAt: row.out_of_scope_approved_at
      ? row.out_of_scope_approved_at.toISOString()
      : null,
    outOfScopeApprovedById: row.out_of_scope_approved_by_employee_id,
    outOfScopeApprovedByName: row.out_of_scope_approved_by_name,
    engagementServiceId: row.engagement_service_id,
    stream: row.stream,
    reviewerId: row.reviewer_employee_id,
    reviewerName: row.reviewer_name,
    workType: row.work_type,
    complianceInstanceId: row.source_compliance_instance_id,
    auditAreaId: row.audit_work_area_id,
    sentForReviewAt: row.sent_for_review_at ? row.sent_for_review_at.toISOString() : null,
    reviewStartedAt: row.review_started_at ? row.review_started_at.toISOString() : null,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    assignedById: row.assigned_by_employee_id ?? null,
    assignedByName: row.assigned_by_name ?? null,
    startedAt: row.started_at ? row.started_at.toISOString() : null,
  };
}

/** The most single tasks a "Given to / by me" list shows. */
export const GIVEN_TASKS_MAX = 200;

/** A task row joined to its engagement and its filing's link fields. */
export type MyTaskRow = TaskRow &
  WorkLinkSqlRow & {
    engagement_code: string;
    entity_name: string;
    engagement_kind: EngagementKind;
    entity_id: string;
    given_by_id: string | null;
    given_by_name: string | null;
    given_at: Date;
    is_new: boolean;
  };

/**
 * Who gave a task (change list 12): whoever handed it on, else — for a task
 * made by hand — whoever made it. The calendar's own tasks have no giver.
 */
export const TASK_GIVER_SQL = `COALESCE(t.assigned_by_employee_id,
  CASE WHEN NOT t.auto_created THEN t.created_by_employee_id END)`;

/**
 * Given to its holder by someone else, still open, and the holder has not
 * opened it since it was given (hsdg.task_opens — the caller's own rows only,
 * so this is only ever true on the caller's own tasks).
 */
export const TASK_IS_NEW_SQL = `(t.status NOT IN ('done', 'cancelled')
  AND t.assigned_to_employee_id = hsdg.ctx_employee_id()
  AND ${TASK_GIVER_SQL} IS NOT NULL
  AND ${TASK_GIVER_SQL} <> t.assigned_to_employee_id
  AND NOT EXISTS (SELECT 1 FROM hsdg.task_opens op
                   WHERE op.task_id = t.id AND op.employee_id = t.assigned_to_employee_id
                     AND op.opened_at >= COALESCE(t.assigned_at, t.created_at)))`;

/** TASK_BASE with the engagement, client and giver a "My Work" row needs. */
export function myTaskSelect(): string {
  return TASK_BASE.replace(
    'FROM hsdg.tasks t',
    `, eng.engagement_code, ent.legal_name AS entity_name, eng.kind AS engagement_kind,
       ent.id AS entity_id, gvn.id AS given_by_id, gvn.full_name AS given_by_name,
       COALESCE(t.assigned_at, t.created_at) AS given_at, ${TASK_IS_NEW_SQL} AS is_new
     FROM hsdg.tasks t
     JOIN hsdg.engagements eng ON eng.id = t.engagement_id
     JOIN hsdg.entities ent ON ent.id = eng.entity_id
     LEFT JOIN hsdg.employees gvn ON gvn.id = ${TASK_GIVER_SQL}`,
  );
}

/** A "My Work" row: the task, its engagement and its filing's link fields (WF-102). */
export function myTaskOf(r: MyTaskRow): MyTaskRecord {
  const filing = workLinkFilingOf(r);
  return {
    ...mapTask(r),
    engagementCode: r.engagement_code,
    entityName: r.entity_name,
    engagementKind: r.engagement_kind,
    entityId: r.entity_id,
    givenById: r.given_by_id ?? null,
    givenByName: r.given_by_name ?? null,
    givenAt: (r.given_at ?? r.created_at).toISOString(),
    isNew: r.is_new === true,
    section: filing.section,
    financialYear: filing.financialYear,
    periodKey: filing.periodKey,
    registrationNumber: filing.registrationNumber,
    filing: workFilingContextOf(r),
    link: workLinkOf(
      {
        engagementId: r.engagement_id,
        engagementKind: r.engagement_kind,
        taskId: r.id,
        auditAreaId: r.audit_work_area_id,
      },
      filing,
    ),
  };
}

/** Map PostgreSQL violations to clean HTTP errors (tasks domain). */
export function mapTaskError(err: unknown): Error {
  return mapPgError(err, {
    unique: [
      { match: 'task_dependencies_unique', message: 'That dependency already exists.' },
      { match: 'tasks_one_per_source_instance', message: 'That filing already has a task.' },
    ],
    uniqueDefault: 'A duplicate value violates a unique constraint.',
    foreignKey: 'A referenced record does not exist.',
    check: (message) =>
      message && message.length <= 200 ? message : 'A value violates a check constraint.',
    raise: (message) => (message && message.length <= 200 ? message : 'Invalid task operation.'),
    forbidden: 'Not permitted to write this task.',
  });
}
