import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  ENGAGEMENT_KIND,
  EP_OPTIONAL_STATUSES,
  FIRM_CHECK,
  KYC_RULE,
  NOTIFICATION_TYPE,
  OPEN_TASK_STATUSES,
  ROLE,
  STATUTORY_AUDIT_SERVICE_CODE,
  STREAM_LABEL,
  isBusinessFirmwide,
  type Stream,
  type BulkEngagementPeopleInput,
  type BulkEngagementPeopleResult,
  type EngagementKind,
  type EngagementStatus,
  type UpdateTeamMemberInput,
  type KycGate,
  type KycStatus,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import type { PageParams, PageResult } from '../../common/pagination/pagination.dto';
import { translatePgError } from './engagement-pg-error';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { StatutoryAuditWorkflowService } from '../statutory-audit/statutory-audit-workflow.service';
import { EngagementKindsService } from './engagement-kinds.service';
import {
  STREAM_LEAD_ONLY,
  STREAM_LEAD_ROLE_RULE,
  canChangeStreamLead,
  setStreamLeadWith,
} from './stream-lead/stream-lead.service';
import { firmChecks, isStrict } from '../workflow-settings/firm-checks';
import { kycStatusFor } from '../client-kyc/kyc-gate';
import { istToday } from './time/auto-time';
import { engagementInSectionsSql } from '../../common/sections';
import { ENGAGEMENT_BASE, mapEngagement, selectEngagementDetail } from './engagement-detail.query';
import type { EngagementRow } from './engagement-detail.query';
export { translatePgError } from './engagement-pg-error';

import type {
  AddCoveredEntityInput,
  AddServiceInput,
  AssignTeamMemberInput,
  CreateEngagementInput,
  EngagementDetail,
  EngagementFilter,
  EngagementSummary,
  UpdateEngagementInput,
} from './engagements.types';

/** An engagement past doing: its people change only with engagement.assign. */
const FINISHED_STATUSES: readonly EngagementStatus[] = [
  'completed',
  'closed',
  'declined',
  'withdrawn',
  'cancelled',
  'merged',
];

/** Initial status of a service line, faithful to the parent engagement's stage
 *  (mirrors the SQL hsdg.engagement_service_status_from used at backfill). */
export function serviceStatusFromEngagement(status: EngagementStatus): string {
  switch (status) {
    case 'completed':
    case 'closed':
      return 'completed';
    case 'on_hold':
      return 'on_hold';
    case 'declined':
    case 'withdrawn':
    case 'cancelled':
      return 'cancelled';
    case 'prospect':
    case 'pending_acceptance':
      return 'prospect';
    default:
      return 'active';
  }
}

export interface CreateEngagementOptions {
  /** PS-404: apply the firm's KYC gate (the caller's office has ff_client_kyc on). */
  kycGate?: boolean;
}

@Injectable()
export class EngagementsService {
  private readonly logger = new Logger(EngagementsService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly statutoryAudit: StatutoryAuditWorkflowService,
    private readonly kinds: EngagementKindsService,
  ) {}

  async listEngagements(
    ctx: RlsContext,
    filter: EngagementFilter,
    page: PageParams,
  ): Promise<PageResult<EngagementSummary>> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`eng.status = $${params.length}`);
    } else {
      // A merged engagement lives on inside the client's Compliance engagement
      // (which answers to its code in search), so it is not listed again
      // beside it. Asking for status=merged still shows them.
      conditions.push(`eng.status <> 'merged'`);
    }
    if (filter.kind) {
      params.push(filter.kind);
      conditions.push(`eng.kind = $${params.length}`);
    }
    if (filter.entityId) {
      params.push(filter.entityId);
      conditions.push(`eng.entity_id = $${params.length}`);
    }
    if (filter.serviceCode) {
      params.push(filter.serviceCode);
      conditions.push(`s.code = $${params.length}`);
    }
    if (filter.officeCode) {
      params.push(filter.officeCode);
      conditions.push(`o.code = $${params.length}`);
    }
    if (filter.mine) {
      // null (not '') so a user with no employee link yields no matches rather
      // than an invalid-uuid error.
      params.push(ctx.employeeId ?? null);
      const p = `$${params.length}`;
      conditions.push(
        `(eng.engagement_partner_id = ${p}::uuid OR eng.engagement_manager_id = ${p}::uuid
          OR EXISTS (SELECT 1 FROM hsdg.engagement_team t WHERE t.engagement_id = eng.id AND t.employee_id = ${p}::uuid))`,
      );
    }
    if (filter.search) {
      params.push(`%${filter.search}%`);
      // A Compliance engagement also answers to the codes merged into it, so an
      // old per-year code still finds the standing engagement.
      conditions.push(
        `(eng.engagement_code ILIKE $${params.length} OR ent.legal_name ILIKE $${params.length}
          OR EXISTS (SELECT 1 FROM hsdg.engagements m
                      WHERE m.merged_into_id = eng.id
                        AND m.engagement_code ILIKE $${params.length}))`,
      );
    }
    if (filter.section?.length) {
      params.push(filter.section);
      conditions.push(engagementInSectionsSql('eng', `$${params.length}`));
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limitParam = `$${params.length + 1}`;
    const offsetParam = `$${params.length + 2}`;
    params.push(page.limit, page.offset);

    return this.db.withRlsContext(ctx, async (client) => {
      const { rows } = await client.query<
        EngagementRow & { team_count: string; total_count: string; service_names: string[] | null }
      >(
        `SELECT sub.*,
                (SELECT count(*) FROM hsdg.engagement_team t WHERE t.engagement_id = sub.id) AS team_count,
                (SELECT array_agg(s2.name ORDER BY es.is_primary DESC, s2.name)
                   FROM hsdg.engagement_services es
                   JOIN hsdg.services s2 ON s2.id = es.service_id
                  WHERE es.engagement_id = sub.id AND es.status <> 'cancelled') AS service_names
         FROM (${ENGAGEMENT_BASE} ${where}
               ORDER BY eng.created_at DESC
               LIMIT ${limitParam} OFFSET ${offsetParam}) sub`,
        params,
      );
      // count(*) OVER() cannot ride inside the ORDER BY/LIMIT subquery cleanly
      // with the outer subquery here, so total is a separate cheap count.
      const totalResult = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM hsdg.engagements eng
         JOIN hsdg.services s ON s.id = eng.service_id
         JOIN hsdg.offices o ON o.id = eng.office_id
         JOIN hsdg.entities ent ON ent.id = eng.entity_id ${where}`,
        params.slice(0, params.length - 2),
      );
      return {
        items: rows.map(mapEngagement),
        total: Number(totalResult.rows[0]?.total ?? 0),
      };
    });
  }

  async getEngagementById(ctx: RlsContext, id: string): Promise<EngagementDetail | null> {
    return this.db.withRlsContext(ctx, (client) => selectEngagementDetail(client, id));
  }

  async createEngagement(
    ctx: RlsContext,
    input: CreateEngagementInput,
    opts: CreateEngagementOptions = {},
  ): Promise<EngagementDetail> {
    return this.db.withRlsContext(ctx, (client) =>
      this.createEngagementWith(client, ctx, input, opts),
    );
  }

  /** createEngagement on the caller's transaction (a notice's appeal opens one, PS-103). */
  async createEngagementWith(
    client: PoolClient,
    ctx: RlsContext,
    input: CreateEngagementInput,
    opts: CreateEngagementOptions = {},
  ): Promise<EngagementDetail> {
    // The client must be one the caller can see (office or via engagement).
    const entity = await client.query<{
      id: string;
      home_office_id: string;
      client_partner_id: string | null;
      client_manager_id: string | null;
      sees_all: boolean;
    }>(
      `SELECT id, home_office_id, client_partner_id, client_manager_id,
              hsdg.ctx_sees_all_clients() AS sees_all
         FROM hsdg.entities WHERE id = $1`,
      [input.entityId],
    );
    if (!entity.rows[0]) {
      throw new BadRequestException('Entity not found or not accessible.');
    }
    // RBAC-1 · strict access: engagements are opened by the Managing Partner,
    // an administrator, the client's own partner or manager, or someone given
    // every client (RLS agrees).
    const checks = await firmChecks(client);
    if (
      isStrict(checks, FIRM_CHECK.assignedClientsOnly) &&
      !isBusinessFirmwide(ctx.role, ctx.roles)
    ) {
      const me = ctx.employeeId;
      const row = entity.rows[0];
      if (!me || (!row.sees_all && row.client_partner_id !== me && row.client_manager_id !== me)) {
        throw new ForbiddenException(
          "Only the client's partner or manager, the Managing Partner or an administrator can open an engagement for this client.",
        );
      }
    }
    const officeId = input.officeCode
      ? await this.resolveOfficeId(client, input.officeCode)
      : entity.rows[0].home_office_id;

    // Default accountability to the creator, but only into a role their grade
    // allows: a partner becomes the EP, a manager becomes the manager. RLS
    // then requires the EP/manager to be the caller unless they are firm-wide,
    // and the grade trigger rejects a non-partner EP / non-manager manager.
    let epId = input.engagementPartnerEmployeeId ?? null;
    let managerId = input.engagementManagerEmployeeId ?? null;
    if (ctx.employeeId && (epId === null || managerId === null)) {
      const grade = await this.callerGradeClass(client, ctx.employeeId);
      if (epId === null && grade === 'partner') epId = ctx.employeeId;
      if (managerId === null && grade === 'manager') managerId = ctx.employeeId;
    }
    // A non-partner creating an accepted engagement has no EP to default to;
    // say so plainly rather than letting the EP trigger fire. With the
    // engagement_partner_required check off it is accepted without one.
    if (
      epId === null &&
      isAccepted(input.status) &&
      isStrict(checks, FIRM_CHECK.engagementPartnerRequired)
    ) {
      throw new BadRequestException(
        'An accepted engagement needs an Engagement Partner — pick one, or create it as Pending Acceptance.',
      );
    }

    // Kind, service, streams and years in scope; independence rules (Change 1).
    const plan = await this.kinds.planCreate(client, input);
    const status = input.status ?? 'prospect';
    const kyc = opts.kycGate ? await this.kycGate(client, ctx, input, plan.kind) : null;

    // The id is minted first and the INSERT has no RETURNING: RETURNING is
    // checked against the SELECT policies before the AFTER INSERT trigger
    // records the creator, so a creator who is neither the EP nor the manager
    // could not read the row back yet.
    const {
      rows: [minted],
    } = await client.query<{ id: string }>(`SELECT gen_random_uuid() AS id`);
    const id = minted!.id;
    try {
      await client.query(
        `INSERT INTO hsdg.engagements
           (entity_id, service_id, financial_year, period_label, office_id,
            engagement_partner_id, engagement_manager_id, status,
            predecessor_engagement_id, planned_start_date, planned_end_date, accepted_at,
            engagement_type, priority, confidentiality, currency, billing_model,
            mandate_letter_reference, mandate_letter_date, kind, id, mandate_letter_valid_until)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
            COALESCE($13,'recurring_compliance'),COALESCE($14,'normal'),
            COALESCE($15,'normal'),COALESCE($16,'INR'),$17,$18,$19,$20,$21,$22)`,
        [
          input.entityId,
          plan.serviceId,
          plan.financialYear,
          input.periodLabel ?? 'FY',
          officeId,
          epId,
          managerId,
          status,
          input.predecessorEngagementId ?? null,
          input.plannedStartDate ?? null,
          input.plannedEndDate ?? null,
          isAccepted(input.status) ? new Date() : null,
          input.engagementType ?? null,
          input.priority ?? null,
          input.confidentiality ?? null,
          input.currency ?? null,
          input.billingModel ?? null,
          input.mandateLetterReference ?? null,
          input.mandateLetterDate ?? null,
          plan.kind,
          id,
          input.mandateLetterValidUntil ?? null,
        ],
      );
    } catch (err) {
      throw translatePgError(err);
    }
    await this.addCreatorToTeam(client, ctx, id, epId, managerId);
    await this.addMembersOnCreate(client, id, epId, managerId, input.teamMemberEmployeeIds);
    await this.kinds.completeCreate(
      client,
      ctx,
      id,
      officeId,
      serviceStatusFromEngagement(status),
      plan,
      input.streamLeads,
      input.acknowledgedIndependenceRules,
    );

    // When the primary service is Statutory Audit, provision its versioned
    // workflow shell now (§5, §36) — the AFTER-INSERT trigger has already
    // created the primary engagement_services row. Without this, an engagement
    // created with Statutory Audit as its primary service would have no audit
    // file in the Work tab (provisioning previously fired only in addService).
    // Idempotent and atomic with this transaction.
    const { rows: primary } = await client.query<{ id: string; code: string }>(
      `SELECT es.id, s.code
         FROM hsdg.engagement_services es
         JOIN hsdg.services s ON s.id = es.service_id
        WHERE es.engagement_id = $1 AND es.is_primary
        LIMIT 1`,
      [id],
    );
    if (primary[0]?.code === STATUTORY_AUDIT_SERVICE_CODE) {
      await this.statutoryAudit.provision(client, ctx, {
        engagementServiceId: primary[0].id,
        engagementId: id,
      });
    }

    const detail = await selectEngagementDetail(client, id);
    await this.audit.recordWith(client, ctx, {
      action: 'engagement.created',
      objectType: 'engagement',
      objectId: id,
      after: detail,
    });
    if (kyc) {
      await this.audit.recordWith(client, ctx, {
        action: kyc.override ? 'engagement.kyc_override' : 'engagement.kyc_pending',
        objectType: 'engagement',
        objectId: id,
        after: { entityId: input.entityId, kycStatus: kyc.status, gate: kyc.gate },
        reason: kyc.override ? input.kycOverrideReason!.trim() : null,
      });
    }
    return detail!;
  }

  /**
   * PS-404 · a compliance or assignment engagement for a client whose KYC is
   * not complete: warned (audited), or — when the firm requires KYC — refused
   * unless a partner gives a reason. Statutory audit has its own acceptance.
   */
  private async kycGate(
    client: PoolClient,
    ctx: RlsContext,
    input: CreateEngagementInput,
    kind: EngagementKind,
  ): Promise<{ status: KycStatus; gate: KycGate; override: boolean } | null> {
    if (kind !== ENGAGEMENT_KIND.compliance && kind !== ENGAGEMENT_KIND.assignment) return null;
    const { status, gate } = await kycStatusFor(client, input.entityId, istToday());
    if (status === 'complete' || gate === 'off') return null;
    if (gate === 'warn') return { status, gate, override: false };
    const partner = ctx.role === ROLE.partner || ctx.role === ROLE.managingPartner;
    if (partner && input.kycOverrideReason?.trim()) return { status, gate, override: true };
    throw new ConflictException({
      statusCode: 409,
      rule: KYC_RULE,
      kycStatus: status,
      message: partner
        ? `This client’s KYC is ${status === 'expired' ? 'due for review' : 'not complete'}. Complete it, or give a reason to go ahead.`
        : `This client’s KYC is ${status === 'expired' ? 'due for review' : 'not complete'}. Complete it first, or ask a partner to open the engagement.`,
    });
  }

  async updateEngagement(
    ctx: RlsContext,
    id: string,
    input: UpdateEngagementInput,
  ): Promise<EngagementDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await selectEngagementDetail(client, id);
      if (!before) throw new NotFoundException('Engagement not found.');

      const sets: string[] = [];
      const params: unknown[] = [];
      const set = (col: string, val: unknown): void => {
        params.push(val);
        sets.push(`${col} = $${params.length}`);
      };
      if (input.engagementManagerEmployeeId !== undefined) {
        set('engagement_manager_id', input.engagementManagerEmployeeId);
      }
      if (input.officeCode !== undefined) {
        set('office_id', await this.resolveOfficeId(client, input.officeCode));
      }
      if (input.plannedStartDate !== undefined) set('planned_start_date', input.plannedStartDate);
      if (input.plannedEndDate !== undefined) set('planned_end_date', input.plannedEndDate);
      if (input.mandateLetterReference !== undefined)
        set('mandate_letter_reference', input.mandateLetterReference?.trim() || null);
      if (input.mandateLetterDate !== undefined)
        set('mandate_letter_date', input.mandateLetterDate);
      if (input.mandateLetterValidUntil !== undefined)
        set('mandate_letter_valid_until', input.mandateLetterValidUntil);
      if (sets.length === 0) return before;

      await this.versionedUpdate(client, id, sets, params, input.version);
      const after = await selectEngagementDetail(client, id);
      await this.audit.recordWith(client, ctx, {
        action: 'engagement.updated',
        objectType: 'engagement',
        objectId: id,
        before,
        after,
      });
      return after!;
    });
  }

  /** Run in the caller's transaction (a bulk change), or in a new one. */
  private inTx<T>(
    ctx: RlsContext,
    tx: PoolClient | undefined,
    fn: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    return tx ? fn(tx) : this.db.withRlsContext(ctx, fn);
  }

  /**
   * RBAC-2 · Change a team member's role in place (Team tab). Who may: as for
   * adding and removing. Audited as `engagement.team_role_changed`.
   */
  async updateTeamMemberRole(
    ctx: RlsContext,
    id: string,
    employeeId: string,
    input: UpdateTeamMemberInput,
    canAssign: boolean,
  ): Promise<EngagementDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await selectEngagementDetail(client, id);
      if (!before) throw new NotFoundException('Engagement not found.');
      const member = before.team.find((m) => m.employeeId === employeeId);
      if (!member) throw new NotFoundException('Team member not found on this engagement.');
      await this.assertMayChange(client, ctx, before, canAssign, 'team');
      if (member.roleOnEngagement === input.roleOnEngagement) return before;
      await this.allowPeopleChange(client);
      let updated: number;
      try {
        const res = await client.query(
          `UPDATE hsdg.engagement_team SET role_on_engagement = $3
            WHERE engagement_id = $1 AND employee_id = $2`,
          [id, employeeId, input.roleOnEngagement],
        );
        updated = res.rowCount ?? 0;
      } catch (err) {
        throw translatePgError(err);
      }
      if (updated === 0) {
        throw new ForbiddenException('Not permitted to change this engagement’s team.');
      }
      await this.bumpVersion(client, id);
      const after = await selectEngagementDetail(client, id);
      await this.audit.recordWith(client, ctx, {
        action: 'engagement.team_role_changed',
        objectType: 'engagement',
        objectId: id,
        before: { employeeId, role: member.roleOnEngagement },
        after: { employeeId, role: input.roleOnEngagement },
      });
      return after!;
    });
  }

  /**
   * RBAC-2 · POST /engagements/people/bulk — give the ticked engagements a
   * partner, a manager and/or team members. Each engagement is one transaction
   * checked on its own (the same rules as one at a time); the rest still go
   * through. Changing the partner needs engagement.assign.
   */
  async bulkPeople(
    ctx: RlsContext,
    input: BulkEngagementPeopleInput,
    canAssign: boolean,
  ): Promise<BulkEngagementPeopleResult> {
    const members = input.addMembers ?? [];
    const streamLeads = input.streamLeads ?? [];
    if (
      !input.engagementPartnerId &&
      !input.engagementManagerId &&
      members.length === 0 &&
      streamLeads.length === 0
    ) {
      throw new BadRequestException(
        'Pick a partner, a manager, team members or stream leads to assign.',
      );
    }
    if (input.engagementPartnerId && !canAssign) {
      throw new ForbiddenException(
        'Only the Managing Partner or an administrator can change the Engagement Partner.',
      );
    }
    if (streamLeads.length) {
      if (!canChangeStreamLead(ctx)) throw new ForbiddenException(STREAM_LEAD_ONLY);
      if (new Set(streamLeads.map((l) => l.stream)).size !== streamLeads.length) {
        throw new BadRequestException('Each stream may be given one lead.');
      }
    }
    await this.checkBulkPeople(ctx, input);
    const result: BulkEngagementPeopleResult = { updated: 0, unchanged: 0, skipped: [] };
    for (const id of [...new Set(input.engagementIds)]) {
      let code: string | null = null;
      const streamSkips: BulkEngagementPeopleResult['skipped'] = [];
      try {
        const changed = await this.db.withRlsContext(ctx, async (client) => {
          const e = await selectEngagementDetail(client, id);
          if (!e) throw new NotFoundException('Not found, or you cannot see it.');
          code = e.engagementCode;
          let did = false;
          if (input.engagementPartnerId && input.engagementPartnerId !== e.engagementPartnerId) {
            await this.reassignPartner(
              ctx,
              id,
              input.engagementPartnerId,
              input.reason,
              undefined,
              client,
            );
            did = true;
          }
          if (input.engagementManagerId && input.engagementManagerId !== e.engagementManagerId) {
            await this.reassignManager(
              ctx,
              id,
              input.engagementManagerId,
              input.reason,
              undefined,
              canAssign,
              client,
            );
            did = true;
          }
          const now = (await selectEngagementDetail(client, id))!;
          const there = new Set(
            [
              now.engagementPartnerId,
              now.engagementManagerId,
              ...now.team.map((m) => m.employeeId),
            ].filter((x): x is string => !!x),
          );
          for (const m of members) {
            if (there.has(m.employeeId)) continue;
            await this.assignTeamMember(ctx, id, m, canAssign, client);
            there.add(m.employeeId);
            did = true;
          }
          for (const lead of streamLeads) {
            const line = await this.streamLine(client, id, lead.stream);
            if (!line) {
              streamSkips.push({
                engagementId: id,
                engagementCode: code,
                reason: `Has no ${STREAM_LABEL[lead.stream]} stream.`,
              });
              continue;
            }
            if (line.lead_employee_id === lead.employeeId) continue;
            await setStreamLeadWith(client, ctx, this.audit, id, line.id, lead.employeeId);
            did = true;
          }
          return did;
        });
        if (changed) result.updated += 1;
        else result.unchanged += 1;
        result.skipped.push(...streamSkips);
      } catch (err) {
        const reason =
          err instanceof HttpException ? err.message : 'Could not change this engagement.';
        if (!(err instanceof HttpException)) {
          this.logger.warn(`bulk people on ${id}: ${(err as Error).message}`);
        }
        result.skipped.push({ engagementId: id, engagementCode: code, reason });
      }
    }
    return result;
  }

  /** The people named must be with the firm and able to hold the place (RBAC-2: any role held). */
  private async checkBulkPeople(ctx: RlsContext, input: BulkEngagementPeopleInput): Promise<void> {
    await this.db.withRlsContext(ctx, async (client) => {
      const { rows } = await client.query<{
        id: string;
        full_name: string;
        can_stream_lead: boolean;
      }>(`SELECT id, full_name, can_stream_lead FROM hsdg.engagement_lead_candidates()`);
      const leads = new Map(rows.map((r) => [r.id, r.full_name]));
      for (const lead of input.streamLeads ?? []) {
        if (lead.employeeId && !rows.some((r) => r.id === lead.employeeId && r.can_stream_lead)) {
          throw new BadRequestException(
            `${STREAM_LABEL[lead.stream]}: ${STREAM_LEAD_ROLE_RULE} They must also be with the firm.`,
          );
        }
      }
      const { rows: caps } = await client.query<{
        partner: boolean | null;
        manager: boolean | null;
      }>(
        `SELECT hsdg.can_be_engagement_partner($1::uuid) AS partner,
                hsdg.can_be_engagement_manager($2::uuid) AS manager`,
        [input.engagementPartnerId ?? null, input.engagementManagerId ?? null],
      );
      if (
        input.engagementPartnerId &&
        (!leads.has(input.engagementPartnerId) || !caps[0]?.partner)
      ) {
        throw new BadRequestException(
          'That person cannot be an Engagement Partner: they must be with the firm and hold the Partner or Managing Partner role.',
        );
      }
      if (
        input.engagementManagerId &&
        (!leads.has(input.engagementManagerId) || !caps[0]?.manager)
      ) {
        throw new BadRequestException(
          'That person cannot be the Manager: they must be with the firm and hold the Manager role.',
        );
      }
    });
  }

  /** The live line for a stream on an engagement (as ensureStreamLines finds it). */
  private async streamLine(
    client: PoolClient,
    engagementId: string,
    stream: Stream,
  ): Promise<{ id: string; lead_employee_id: string | null } | null> {
    const { rows } = await client.query<{ id: string; lead_employee_id: string | null }>(
      `SELECT es.id, es.lead_employee_id
         FROM hsdg.engagement_services es
         JOIN hsdg.services s ON s.id = es.service_id
         LEFT JOIN hsdg.services live ON live.id = s.folded_into_service_id
        WHERE es.engagement_id = $1 AND es.status <> 'cancelled'
          AND COALESCE(s.stream, live.stream) = $2
        ORDER BY es.is_primary DESC, es.created_at
        LIMIT 1`,
      [engagementId, stream],
    );
    return rows[0] ?? null;
  }

  /** engagement.assign held the door; this lets an administrator's write through
   *  RLS for the rest of this transaction. The Managing Partner does not need it. */
  private async allowPeopleChange(client: PoolClient): Promise<void> {
    await client.query(`SELECT set_config('hsdg.changing_people', 'on', true)`);
  }

  /** Change the accountable EP. The route requires engagement.assign. */
  async reassignPartner(
    ctx: RlsContext,
    id: string,
    newEpEmployeeId: string,
    reason: string | undefined,
    expectedVersion?: number,
    tx?: PoolClient,
  ): Promise<EngagementDetail> {
    return this.inTx(ctx, tx, async (client) => {
      const before = await selectEngagementDetail(client, id);
      if (!before) throw new NotFoundException('Engagement not found.');

      await this.setLead(client, id, 'engagement_partner_id', newEpEmployeeId, expectedVersion);
      const after = await selectEngagementDetail(client, id);
      await this.audit.recordWith(client, ctx, {
        action: 'engagement.ep_changed',
        objectType: 'engagement',
        objectId: id,
        before: { engagementPartnerId: before.engagementPartnerId },
        after: { engagementPartnerId: after!.engagementPartnerId },
        reason: reason ?? null,
      });
      // Notify the incoming EP (now accountable) and the outgoing EP.
      await this.notifications.emitWith(client, ctx, {
        type: NOTIFICATION_TYPE.epChanged,
        recipientEmployeeIds: [after!.engagementPartnerId, before.engagementPartnerId],
        phoneTo: [after!.engagementPartnerId],
        title: `Engagement Partner changed — ${after!.engagementCode}`,
        body: `You are now the accountable EP for ${after!.engagementCode} (${after!.entityName}).`,
        engagementId: id,
        objectType: 'engagement',
        objectId: id,
      });
      return after!;
    });
  }

  /**
   * Who changes an engagement's people. engagement.assign (the Managing
   * Partner, an administrator) changes anything, at any stage. While the
   * engagement is still open, its own Engagement Partner changes its manager
   * and team, and its Manager its team. RLS agrees: both are its leads.
   */
  private async assertMayChange(
    client: PoolClient,
    ctx: RlsContext,
    e: EngagementDetail,
    canAssign: boolean,
    what: 'team' | 'manager',
  ): Promise<void> {
    if (canAssign) return;
    const me = ctx.employeeId;
    const lead = await this.clientLeadOn(client, e.entityId, me);
    // RBAC-1: the client's partner acts as the EP, its manager as the manager.
    const isEp = (!!me && e.engagementPartnerId === me) || lead.partner;
    const isManager = (!!me && e.engagementManagerId === me) || lead.manager;
    if (what === 'manager' ? !isEp : !(isEp || isManager)) {
      throw new ForbiddenException(
        what === 'manager'
          ? 'Only the Engagement Partner, the Managing Partner or an administrator can change the manager.'
          : 'Only the Engagement Partner, the Manager, the Managing Partner or an administrator can change the team.',
      );
    }
    if (FINISHED_STATUSES.includes(e.status)) {
      throw new ForbiddenException(
        'This engagement is finished. Ask the Managing Partner or an administrator to change its people.',
      );
    }
  }

  /** Change the Engagement Manager: engagement.assign, or the engagement's EP. */
  async reassignManager(
    ctx: RlsContext,
    id: string,
    newManagerEmployeeId: string,
    reason: string | undefined,
    expectedVersion: number | undefined,
    canAssign: boolean,
    tx?: PoolClient,
  ): Promise<EngagementDetail> {
    return this.inTx(ctx, tx, async (client) => {
      const before = await selectEngagementDetail(client, id);
      if (!before) throw new NotFoundException('Engagement not found.');
      await this.assertMayChange(client, ctx, before, canAssign, 'manager');

      await this.setLead(
        client,
        id,
        'engagement_manager_id',
        newManagerEmployeeId,
        expectedVersion,
      );
      const after = await selectEngagementDetail(client, id);
      await this.audit.recordWith(client, ctx, {
        action: 'engagement.manager_changed',
        objectType: 'engagement',
        objectId: id,
        before: { engagementManagerId: before.engagementManagerId },
        after: { engagementManagerId: after!.engagementManagerId },
        reason: reason ?? null,
      });
      await this.notifications.emitWith(client, ctx, {
        type: NOTIFICATION_TYPE.teamChanged,
        recipientEmployeeIds: [after!.engagementManagerId],
        title: `You are the Manager — ${after!.engagementCode} · ${after!.entityName}`,
        body: `You now manage ${after!.engagementCode} (${after!.entityName}).`,
        engagementId: id,
        objectType: 'engagement',
        objectId: id,
      });
      await this.notifications.emitWith(client, ctx, {
        type: NOTIFICATION_TYPE.teamChanged,
        recipientEmployeeIds: [before.engagementManagerId],
        phoneTo: [],
        title: `No longer the Manager — ${after!.engagementCode} · ${after!.entityName}`,
        body: `${after!.engagementManagerName ?? 'Someone else'} now manages ${after!.engagementCode} (${after!.entityName}).`,
        engagementId: id,
        objectType: 'engagement',
        objectId: id,
      });
      return after!;
    });
  }

  private async setLead(
    client: PoolClient,
    id: string,
    column: 'engagement_partner_id' | 'engagement_manager_id',
    employeeId: string,
    expectedVersion?: number,
  ): Promise<void> {
    await this.allowPeopleChange(client);
    // Optimistic concurrency is enforced atomically in the WHERE (not a
    // read-then-write compare), so a concurrent version bump between the read
    // and this UPDATE cannot be lost.
    const params: unknown[] = [employeeId, id];
    let versionClause = '';
    if (expectedVersion !== undefined) {
      params.push(expectedVersion);
      versionClause = ` AND version = $${params.length}`;
    }
    let updated: number;
    try {
      const result = await client.query(
        `UPDATE hsdg.engagements
         SET ${column} = $1, version = version + 1
         WHERE id = $2${versionClause}`,
        params,
      );
      updated = result.rowCount ?? 0;
    } catch (err) {
      throw translatePgError(err);
    }
    if (updated === 0) {
      // Distinguish a stale version (the row moved on) from an RLS denial.
      const current = await selectEngagementDetail(client, id);
      if (current && expectedVersion !== undefined && current.version !== expectedVersion) {
        throw new ConflictException(
          'Engagement was modified by someone else. Refresh and retry (stale version).',
        );
      }
      throw new ForbiddenException('Not permitted to change this engagement’s leads.');
    }
  }

  /** Add someone to the team: engagement.assign, or the engagement's EP or Manager. */
  async assignTeamMember(
    ctx: RlsContext,
    id: string,
    input: AssignTeamMemberInput,
    canAssign: boolean,
    tx?: PoolClient,
  ): Promise<EngagementDetail> {
    return this.inTx(ctx, tx, async (client) => {
      const before = await selectEngagementDetail(client, id);
      if (!before) throw new NotFoundException('Engagement not found.');
      await this.assertMayChange(client, ctx, before, canAssign, 'team');
      await this.allowPeopleChange(client);
      try {
        await client.query(
          `INSERT INTO hsdg.engagement_team (engagement_id, employee_id, role_on_engagement)
           VALUES ($1, $2, $3)`,
          [id, input.employeeId, input.roleOnEngagement ?? 'member'],
        );
      } catch (err) {
        throw translatePgError(err);
      }
      await this.bumpVersion(client, id);
      const after = await selectEngagementDetail(client, id);
      await this.audit.recordWith(client, ctx, {
        action: 'engagement.team_assigned',
        objectType: 'engagement',
        objectId: id,
        after: { employeeId: input.employeeId, role: input.roleOnEngagement ?? 'member' },
      });
      await this.notifications.emitWith(client, ctx, {
        type: NOTIFICATION_TYPE.teamChanged,
        recipientEmployeeIds: [input.employeeId],
        title: `Added to the team — ${after!.engagementCode} · ${after!.entityName}`,
        body: `You are on the team for ${after!.engagementCode} (${after!.entityName}).`,
        engagementId: id,
        objectType: 'engagement',
        objectId: id,
      });
      return after!;
    });
  }

  /**
   * Take someone off the team: engagement.assign, or the engagement's EP or
   * Manager. The Partner and Manager are changed, not removed. Their open
   * tasks (to do or to review) go to `handoverTo`, someone still on the
   * engagement; with open tasks and no one named, nothing changes.
   */
  async removeTeamMember(
    ctx: RlsContext,
    id: string,
    employeeId: string,
    handoverTo: string | undefined,
    canAssign: boolean,
  ): Promise<EngagementDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await selectEngagementDetail(client, id);
      if (!before) throw new NotFoundException('Engagement not found.');
      await this.assertMayChange(client, ctx, before, canAssign, 'team');
      if (employeeId === before.engagementPartnerId) {
        throw new ConflictException(
          `${before.engagementPartnerName ?? 'They'} is the Engagement Partner. Change the Engagement Partner first.`,
        );
      }
      if (employeeId === before.engagementManagerId) {
        throw new ConflictException(
          `${before.engagementManagerName ?? 'They'} is the Manager. Change the Manager first.`,
        );
      }
      const member = before.team.find((m) => m.employeeId === employeeId);
      if (!member) throw new NotFoundException('Team member not found on this engagement.');

      const { rows: open } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM hsdg.tasks
          WHERE engagement_id = $1 AND status = ANY($3::text[])
            AND (assigned_to_employee_id = $2 OR reviewer_employee_id = $2)`,
        [id, employeeId, OPEN_TASK_STATUSES],
      );
      const openTasks = open[0]!.n;
      let handedOver = 0;
      if (openTasks > 0) {
        if (!handoverTo) {
          throw new ConflictException(
            `${member.employeeName} has ${openTasks} open task${openTasks === 1 ? '' : 's'} on this engagement. Choose who takes ${openTasks === 1 ? 'it' : 'them'} over.`,
          );
        }
        const onEngagement =
          handoverTo !== employeeId &&
          (handoverTo === before.engagementPartnerId ||
            handoverTo === before.engagementManagerId ||
            before.team.some((m) => m.employeeId === handoverTo));
        if (!onEngagement) {
          throw new BadRequestException(
            'Hand the open tasks to someone else on this engagement: its Partner, Manager or team.',
          );
        }
        const moved = await client.query(
          `UPDATE hsdg.tasks
              SET assigned_to_employee_id = CASE WHEN assigned_to_employee_id = $2 THEN $3
                                                 ELSE assigned_to_employee_id END,
                  assigned_by_employee_id = CASE WHEN assigned_to_employee_id = $2 THEN $5::uuid
                                                 ELSE assigned_by_employee_id END,
                  assigned_at = CASE WHEN assigned_to_employee_id = $2 THEN now()
                                     ELSE assigned_at END,
                  reviewer_employee_id = CASE WHEN reviewer_employee_id = $2 THEN $3
                                              ELSE reviewer_employee_id END,
                  version = version + 1
            WHERE engagement_id = $1 AND status = ANY($4::text[])
              AND (assigned_to_employee_id = $2 OR reviewer_employee_id = $2)`,
          [id, employeeId, handoverTo, OPEN_TASK_STATUSES, ctx.employeeId ?? null],
        );
        handedOver = moved.rowCount ?? 0;
        if (handedOver !== openTasks) {
          throw new ForbiddenException('Not permitted to hand over these tasks.');
        }
      }

      await this.allowPeopleChange(client);
      const result = await client.query(
        `DELETE FROM hsdg.engagement_team WHERE engagement_id = $1 AND employee_id = $2`,
        [id, employeeId],
      );
      if ((result.rowCount ?? 0) === 0) {
        throw new ForbiddenException('Not permitted to change this engagement’s team.');
      }
      await this.bumpVersion(client, id);
      const after = await selectEngagementDetail(client, id);
      await this.audit.recordWith(client, ctx, {
        action: 'engagement.team_removed',
        objectType: 'engagement',
        objectId: id,
        after: { employeeId, ...(handedOver ? { handoverTo, tasksHandedOver: handedOver } : {}) },
      });
      const where = `${after!.engagementCode} (${after!.entityName})`;
      await this.notifications.emitWith(client, ctx, {
        type: NOTIFICATION_TYPE.teamChanged,
        recipientEmployeeIds: [employeeId],
        phoneTo: [],
        title: `Off the team — ${after!.engagementCode} · ${after!.entityName}`,
        body: handedOver
          ? `You are no longer on ${where}. Your ${handedOver} open task${handedOver === 1 ? '' : 's'} there went to a colleague.`
          : `You are no longer on ${where}.`,
        engagementId: id,
        objectType: 'engagement',
        objectId: id,
      });
      if (handedOver) {
        await this.notifications.emitWith(client, ctx, {
          type: NOTIFICATION_TYPE.taskAssigned,
          recipientEmployeeIds: [handoverTo!],
          title: `${handedOver} task${handedOver === 1 ? '' : 's'} handed to you — ${after!.engagementCode} · ${after!.entityName}`,
          body: `${member.employeeName} left the team for ${where}; their open tasks are yours now.`,
          engagementId: id,
          objectType: 'engagement',
          objectId: id,
        });
      }
      return after!;
    });
  }

  /** Add a service line to an engagement (multi-service, §9–§10). The primary
   *  service is created automatically by a DB trigger; this adds ADDITIONAL,
   *  non-primary services. A duplicate (same client + service + FY + period) is
   *  rejected by the service-grain unique index (clean 409). */
  async addService(ctx: RlsContext, id: string, input: AddServiceInput): Promise<EngagementDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await selectEngagementDetail(client, id);
      if (!before) throw new NotFoundException('Engagement not found.');
      const officeId = input.officeCode
        ? await this.resolveOfficeId(client, input.officeCode)
        : before.officeId;
      let serviceLineId: string;
      try {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO hsdg.engagement_services
             (engagement_id, service_id, office_id, lead_employee_id, is_primary, status)
           VALUES ($1, $2, $3, $4, false, $5)
           RETURNING id`,
          [
            id,
            input.serviceId,
            officeId,
            input.leadEmployeeId ?? null,
            serviceStatusFromEngagement(before.status),
          ],
        );
        serviceLineId = rows[0]!.id;
      } catch (err) {
        throw translatePgError(err);
      }
      await this.bumpVersion(client, id);
      await this.audit.recordWith(client, ctx, {
        action: 'engagement.service_added',
        objectType: 'engagement',
        objectId: id,
        after: { engagementServiceId: serviceLineId, serviceId: input.serviceId },
      });
      // Statutory Audit provisions its versioned workflow shell on add (§5, §36).
      // Idempotent and atomic with this transaction; other services are untouched.
      const { rows: svc } = await client.query<{ code: string }>(
        `SELECT code FROM hsdg.services WHERE id = $1`,
        [input.serviceId],
      );
      if (svc[0]?.code === STATUTORY_AUDIT_SERVICE_CODE) {
        await this.statutoryAudit.provision(client, ctx, {
          engagementServiceId: serviceLineId,
          engagementId: id,
        });
      }
      const after = await selectEngagementDetail(client, id);
      return after!;
    });
  }

  /** Remove a service line — a SOFT cancel that preserves history (§24/§25);
   *  the primary service cannot be removed (delete the engagement instead). Any
   *  live component configurations under the line are cancelled with it;
   *  completed/superseded ones are preserved. */
  async removeService(
    ctx: RlsContext,
    id: string,
    serviceLineId: string,
  ): Promise<EngagementDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await selectEngagementDetail(client, id);
      if (!before) throw new NotFoundException('Engagement not found.');
      const line = before.services.find((s) => s.id === serviceLineId);
      if (!line) throw new NotFoundException('Service not found on this engagement.');
      if (line.isPrimary) {
        throw new BadRequestException(
          'The primary service cannot be removed; cancel or delete the engagement instead.',
        );
      }
      if (line.status === 'cancelled') {
        throw new ConflictException('That service is already removed.');
      }
      // A Statutory Audit line takes its audit file with it (kept, but cancelled
      // and hidden); refused when that file is already signed off / archived.
      await this.statutoryAudit.cancelForService(client, ctx, serviceLineId);
      // Cancel live component configurations under this service line first
      // (completed/superseded ones stay as history).
      await client.query(
        `UPDATE hsdg.engagement_components
            SET status = 'cancelled'
          WHERE engagement_service_id = $1
            AND status NOT IN ('completed', 'cancelled', 'superseded')`,
        [serviceLineId],
      );
      await client.query(`UPDATE hsdg.engagement_services SET status = 'cancelled' WHERE id = $1`, [
        serviceLineId,
      ]);
      await this.bumpVersion(client, id);
      const after = await selectEngagementDetail(client, id);
      await this.audit.recordWith(client, ctx, {
        action: 'engagement.service_removed',
        objectType: 'engagement',
        objectId: id,
        after: { engagementServiceId: serviceLineId, serviceId: line.serviceId },
      });
      return after!;
    });
  }

  /** Add an entity to a multi-entity / group engagement's coverage (§30). The
   *  primary entity is created automatically by a DB trigger; this adds further
   *  covered entities. A duplicate (same entity already covered) is rejected. */
  async addCoveredEntity(
    ctx: RlsContext,
    id: string,
    input: AddCoveredEntityInput,
  ): Promise<EngagementDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await selectEngagementDetail(client, id);
      if (!before) throw new NotFoundException('Engagement not found.');
      let coverageId: string;
      try {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO hsdg.engagement_entities (engagement_id, entity_id, is_primary, role, status)
           VALUES ($1, $2, false, $3, 'active')
           RETURNING id`,
          [id, input.entityId, input.role ?? 'covered'],
        );
        coverageId = rows[0]!.id;
      } catch (err) {
        throw translatePgError(err);
      }
      await this.bumpVersion(client, id);
      const after = await selectEngagementDetail(client, id);
      await this.audit.recordWith(client, ctx, {
        action: 'engagement.entity_added',
        objectType: 'engagement',
        objectId: id,
        after: { engagementEntityId: coverageId, entityId: input.entityId },
      });
      return after!;
    });
  }

  /** Remove a covered entity — a SOFT status change that preserves history; the
   *  primary entity cannot be removed (it is the engagement's identity anchor). */
  async removeCoveredEntity(
    ctx: RlsContext,
    id: string,
    coverageId: string,
  ): Promise<EngagementDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await selectEngagementDetail(client, id);
      if (!before) throw new NotFoundException('Engagement not found.');
      const cov = before.coveredEntities.find((c) => c.id === coverageId);
      if (!cov) throw new NotFoundException('Entity not found on this engagement.');
      if (cov.isPrimary) {
        throw new BadRequestException(
          'The primary entity cannot be removed; it anchors the engagement identity.',
        );
      }
      if (cov.status === 'removed') {
        throw new ConflictException('That entity is already removed from coverage.');
      }
      await client.query(`UPDATE hsdg.engagement_entities SET status = 'removed' WHERE id = $1`, [
        coverageId,
      ]);
      await this.bumpVersion(client, id);
      const after = await selectEngagementDetail(client, id);
      await this.audit.recordWith(client, ctx, {
        action: 'engagement.entity_removed',
        objectType: 'engagement',
        objectId: id,
        after: { engagementEntityId: coverageId, entityId: cov.entityId },
      });
      return after!;
    });
  }

  // ── internals ──────────────────────────────────────────────────────────

  private async versionedUpdate(
    client: PoolClient,
    id: string,
    sets: string[],
    params: unknown[],
    expectedVersion: number | undefined,
  ): Promise<void> {
    const withVersion = [...sets, 'version = version + 1'];
    const p = [...params, id];
    const idParam = `$${p.length}`;
    let versionClause = '';
    if (expectedVersion !== undefined) {
      p.push(expectedVersion);
      versionClause = ` AND version = $${p.length}`;
    }
    let updated: number;
    try {
      const result = await client.query(
        `UPDATE hsdg.engagements SET ${withVersion.join(', ')} WHERE id = ${idParam}${versionClause}`,
        p,
      );
      updated = result.rowCount ?? 0;
    } catch (err) {
      throw translatePgError(err);
    }
    if (updated === 0) {
      throw new ConflictException(
        'Engagement was modified by someone else. Refresh and retry (stale version).',
      );
    }
  }

  private async resolveOfficeId(client: PoolClient, code: string): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM hsdg.offices WHERE code = $1`,
      [code],
    );
    if (!rows[0]) throw new BadRequestException(`Unknown office "${code}".`);
    return rows[0].id;
  }

  /** Increment the aggregate version so roster changes are visible to optimistic
   *  concurrency (team writes touch a child table, not the engagement row). */
  private async bumpVersion(client: PoolClient, id: string): Promise<void> {
    await client.query(`UPDATE hsdg.engagements SET version = version + 1 WHERE id = $1`, [id]);
  }

  /** Anyone may create an engagement (engagement.create). A creator who is not
   *  its EP or manager joins the team as a member, so they can open what they
   *  made; the leads may remove them like any other member. Firm-wide roles see
   *  every engagement already and are not added. */
  private async addCreatorToTeam(
    client: PoolClient,
    ctx: RlsContext,
    engagementId: string,
    epId: string | null,
    managerId: string | null,
  ): Promise<void> {
    if (!ctx.employeeId || ctx.employeeId === epId || ctx.employeeId === managerId) return;
    await client.query(
      `INSERT INTO hsdg.engagement_team (engagement_id, employee_id, role_on_engagement)
       SELECT $1, $2, 'member' WHERE NOT hsdg.ctx_is_business_firmwide()
       ON CONFLICT (engagement_id, employee_id) DO NOTHING`,
      [engagementId, ctx.employeeId],
    );
  }

  /** CM-8: the people the wizard staffs from the client team, as members.
   *  The EP and manager already lead it; a leaver is skipped. Staffing is
   *  the lead's to do, so a creator RLS will not let staff it skips this
   *  step rather than lose the engagement. */
  private async addMembersOnCreate(
    client: PoolClient,
    engagementId: string,
    epId: string | null,
    managerId: string | null,
    employeeIds: string[] | undefined,
  ): Promise<void> {
    const ids = [...new Set(employeeIds ?? [])].filter((e) => e !== epId && e !== managerId);
    if (!ids.length) return;
    await client.query('SAVEPOINT create_team_members');
    try {
      await client.query(
        `INSERT INTO hsdg.engagement_team (engagement_id, employee_id, role_on_engagement)
         SELECT $1, p.id, 'member' FROM hsdg.team_people() p
          WHERE p.id = ANY($2::uuid[]) AND p.is_active
         ON CONFLICT (engagement_id, employee_id) DO NOTHING`,
        [engagementId, ids],
      );
      await client.query('RELEASE SAVEPOINT create_team_members');
    } catch {
      await client.query('ROLLBACK TO SAVEPOINT create_team_members');
    }
  }

  /** Classify the caller's grade for accountability defaulting (partner ⇒ EP,
   *  manager ⇒ manager). Reads only the caller's own visible employee row. */
  /**
   * RBAC-1: whether `me` is this client's partner and/or manager. Someone given
   * every client may hand its engagements to another manager, so counts as both.
   */
  private async clientLeadOn(
    client: PoolClient,
    entityId: string,
    me: string | undefined,
  ): Promise<{ partner: boolean; manager: boolean }> {
    if (!me) return { partner: false, manager: false };
    const { rows } = await client.query<{ partner: boolean; manager: boolean }>(
      `SELECT COALESCE(client_partner_id = $2, false) OR hsdg.ctx_sees_all_clients() AS partner,
              COALESCE(client_manager_id = $2, false) OR hsdg.ctx_sees_all_clients() AS manager
         FROM hsdg.entities WHERE id = $1`,
      [entityId, me],
    );
    return rows[0] ?? { partner: false, manager: false };
  }

  private async callerGradeClass(
    client: PoolClient,
    employeeId: string,
  ): Promise<'partner' | 'manager' | 'other'> {
    // RBAC-2: any role they hold counts, as the EP / EM trigger decides it.
    const { rows } = await client.query<{ is_partner: boolean; is_manager: boolean }>(
      `SELECT hsdg.can_be_engagement_partner(e.id) AS is_partner,
              hsdg.can_be_engagement_manager(e.id) AS is_manager
       FROM hsdg.employees e
       WHERE e.id = $1`,
      [employeeId],
    );
    if (!rows[0]) return 'other';
    if (rows[0].is_partner) return 'partner';
    if (rows[0].is_manager) return 'manager';
    return 'other';
  }
}

function isAccepted(status: EngagementStatus | undefined): boolean {
  return status !== undefined && !EP_OPTIONAL_STATUSES.includes(status);
}
