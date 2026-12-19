import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  FEATURE_FLAG,
  NOTIFICATION_TYPE,
  REMINDER_CHANNEL_SETTING,
  autoInvoiceReminderDue,
  invoiceOverdueNudge,
  invoiceReminderText,
  isNoticeOpen,
  type EngagementKind,
  type NoticeStatus,
  UDIN_DOCUMENT_KIND_LABEL,
  UDIN_WINDOW_NUDGE_DAYS,
  type UdinDocumentKind,
  DSC_EXPIRY_NUDGE_DAYS,
  EXPIRY_NUDGE_DAYS,
  dscExpiryBand,
} from '@hsdg/contracts';
import { FeatureFlagsService } from '../../common/feature-flags/feature-flags.service';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { AppConfigService } from '../../config/config.module';
import { NotificationsService } from './notifications.service';
import type { NotificationEvent } from './notifications.types';
import { UDIN_PENDING_SQL, udinWindowDays } from '../registers/udin-register.service';
import { workflowPolicy } from '../workflow-settings/workflow-policy';
import { inDays, noticeHearingDue, noticeReplyBand } from './notice-reminders';
import {
  WORK_LINK_COLUMNS,
  filingTitle,
  workFilingContextOf,
  workLinkJoin,
  type WorkLinkSqlRow,
} from '../../common/work-links';

/**
 * The firm's day is the India day: the database runs in UTC, so CURRENT_DATE
 * is still yesterday until 05:30 IST and a filing due today would read "tomorrow".
 */
const IST_TODAY_EXPR = `timezone('Asia/Kolkata', now())::date`;
const IST_TODAY = `(SELECT ${IST_TODAY_EXPR} AS d)`;

/** What one sweep produced, by event type. */
export interface ScanResult {
  internalSlaOverdue: number;
  internalSlaApproaching: number;
  statutoryDeadlineApproaching: number;
  statutoryDeadlineOverdue: number;
  complianceDueToday: number;
  clientCommitmentOverdue: number;
  deadlineLayerOverdue: number;
  clientDependencyOverdue: number;
  clientDependencyReminder: number;
  clientDeliveryEnqueued: number;
  noticeReplyDue: number;
  noticeHearingDue: number;
  invoiceOverdue: number;
  invoiceRemindersSent: number;
  udinWindowClosing: number;
  dscExpiring: number;
  dscOverdueReturn: number;
  kycExpiring: number;
  letterExpiring: number;
  total: number;
}

interface DueNoticeRow {
  id: string;
  engagement_id: string;
  engagement_code: string;
  entity_name: string;
  engagement_kind: EngagementKind;
  office_code: string;
  reference_no: string;
  form: string | null;
  type_title: string;
  status: NoticeStatus;
  internal_due_on: string | null;
  next_hearing_on: string | null;
  owner_employee_id: string;
  reviewer_employee_id: string | null;
  reply_days_left: number | null;
  hearing_days_left: number | null;
}

interface OverdueInvoiceRow {
  id: string;
  invoice_number: string | null;
  engagement_id: string;
  engagement_code: string;
  client_entity_id: string;
  entity_name: string;
  office_code: string;
  engagement_partner_id: string | null;
  issued_by_employee_id: string | null;
  issue_date: string | null;
  due_date: string | null;
  balance: string;
  days_past_due: number;
  client_email: string | null;
  auto_sent: number[];
}

interface DueComplianceRow extends WorkLinkSqlRow {
  id: string;
  engagement_id: string;
  engagement_code: string;
  entity_name: string;
  engagement_partner_id: string | null;
  engagement_manager_id: string | null;
  /** Frozen category (§2), joined from the obligation's rule — drives routing. */
  due_date_category: string;
  effective_sla: string;
  effective_statutory: string;
  sla_overdue: boolean;
  sla_approaching: boolean;
  statutory_approaching: boolean;
  statutory_due_today: boolean;
  statutory_overdue: boolean;
  statutory_critical: boolean;
}

interface DueLayerRow {
  id: string;
  compliance_instance_id: string;
  engagement_id: string;
  engagement_code: string;
  entity_name: string;
  layer_type: string;
  label: string;
  due_date: string;
  owner_employee_id: string | null;
  engagement_partner_id: string | null;
  engagement_manager_id: string | null;
}

interface DueDependencyRow {
  id: string;
  engagement_id: string;
  engagement_code: string;
  entity_name: string;
  requested_info: string;
  responsible_employee_id: string | null;
  engagement_partner_id: string | null;
  /** The lead of the service (stream) the request was raised for (WF-302). */
  stream_lead_id: string | null;
  client_email: string | null;
  escalation_overdue: boolean;
}

/**
 * The date-driven notification sweep (Phase 11). Turns the two clocks recorded
 * by Phases 8–9 into notifications: internal SLA overdue/approaching, statutory
 * deadline approaching, and client-dependency reminders. Idempotent — every
 * emission carries an object-scoped `dedupKey`, so re-running the scan never
 * duplicates a nudge.
 *
 * Reads run under the caller's RLS context, so what is scanned is exactly what
 * the caller can see; the firm-wide operator (Managing Partner) — the identity a
 * scheduled worker authenticates as — sweeps the whole firm. Recipients (the
 * engagement leads / responsible staff) are resolved and written by the
 * SECURITY DEFINER emit path regardless of the caller.
 */
@Injectable()
export class NotificationsScanService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: AppConfigService,
    private readonly notifications: NotificationsService,
    private readonly flags: FeatureFlagsService,
  ) {}

  /** A date-driven sweep has no actor: whoever ran it is notified like anyone else. */
  private emit(client: PoolClient, ctx: RlsContext, event: NotificationEvent): Promise<number> {
    return this.notifications.emitWith(client, ctx, { ...event, sweep: true });
  }

  async run(ctx: RlsContext): Promise<ScanResult> {
    const slaLead = this.config.get('NOTIFICATION_SLA_LEAD_DAYS');
    const deadlineLead = this.config.get('NOTIFICATION_DEADLINE_LEAD_DAYS');
    const criticalDays = this.config.get('COMPLIANCE_CRITICAL_OVERDUE_DAYS');

    return this.db.withRlsContext(ctx, async (client) => {
      const result: ScanResult = {
        internalSlaOverdue: 0,
        internalSlaApproaching: 0,
        statutoryDeadlineApproaching: 0,
        statutoryDeadlineOverdue: 0,
        complianceDueToday: 0,
        clientCommitmentOverdue: 0,
        deadlineLayerOverdue: 0,
        clientDependencyOverdue: 0,
        clientDependencyReminder: 0,
        clientDeliveryEnqueued: 0,
        noticeReplyDue: 0,
        noticeHearingDue: 0,
        invoiceOverdue: 0,
        invoiceRemindersSent: 0,
        udinWindowClosing: 0,
        dscExpiring: 0,
        dscOverdueReturn: 0,
        kycExpiring: 0,
        letterExpiring: 0,
        total: 0,
      };

      // The firm (managing partner) — the top of the §24 escalation ladder for a
      // critically overdue statutory deadline. Loaded once, RLS-scoped.
      const { rows: mps } = await client.query<{ id: string }>(
        `SELECT DISTINCT emp.id FROM hsdg.employees emp
         JOIN hsdg.users u ON u.id = emp.user_id
         JOIN hsdg.user_roles ur ON ur.user_id = u.id
         JOIN hsdg.roles r ON r.id = ur.role_id
         WHERE r.slug = 'managing_partner' AND emp.employment_status = 'active'`,
      );
      const managingPartnerIds = mps.map((m) => m.id);

      // ── Compliance clocks (open instances only) ──────────────────────────
      // Effective statutory = manual override ▸ government extension ▸ snapshot
      // (§20 ▸ §19 ▸ §10 — matches EFFECTIVE_STATUTORY in the calendar service).
      const { rows: compliance } = await client.query<DueComplianceRow>(
        `SELECT ci.id, ci.engagement_id, e.engagement_code, ent.legal_name AS entity_name,
                e.engagement_partner_id, e.engagement_manager_id,
                cr.due_date_category, ${WORK_LINK_COLUMNS},
                COALESCE(ci.internal_sla_override, ci.internal_sla_date)::text AS effective_sla,
                COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline)::text
                  AS effective_statutory,
                COALESCE(ci.internal_sla_override, ci.internal_sla_date) < today.d AS sla_overdue,
                COALESCE(ci.internal_sla_override, ci.internal_sla_date)
                  BETWEEN today.d AND today.d + $1::int AS sla_approaching,
                COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline)
                  BETWEEN today.d + 1 AND today.d + $2::int AS statutory_approaching,
                COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline)
                  = today.d AS statutory_due_today,
                COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline)
                  < today.d AS statutory_overdue,
                COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline)
                  < today.d - $3::int AS statutory_critical
         FROM hsdg.compliance_instances ci
         JOIN hsdg.engagements e ON e.id = ci.engagement_id
         JOIN hsdg.entities ent ON ent.id = e.entity_id
         JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
         LEFT JOIN hsdg.government_extensions ge ON ge.id = ci.government_extension_id
         CROSS JOIN ${IST_TODAY} today
         ${workLinkJoin('ci.id')}
         WHERE ci.status = 'open'`,
        [slaLead, deadlineLead, criticalDays],
      );

      for (const row of compliance) {
        const leads = [row.engagement_partner_id, row.engagement_manager_id];
        // The filing first ("Form 140 · Q2 2026-27 — CR/00063 · Jayant Gupta"):
        // a client has many filings, and the alert should say which one.
        const filing = filingTitle(workFilingContextOf(row), '');
        const context = `${filing ? `${filing} — ` : ''}${row.engagement_code} · ${row.entity_name}`;
        if (row.sla_overdue) {
          result.internalSlaOverdue += await this.emit(client, ctx, {
            type: NOTIFICATION_TYPE.internalSlaOverdue,
            recipientEmployeeIds: leads,
            title: `Internal SLA overdue — ${context}`,
            body: `The internal SLA date (${row.effective_sla}) has passed for ${context}.`,
            engagementId: row.engagement_id,
            objectType: 'compliance_instance',
            objectId: row.id,
            dedupKey: `sla_overdue:${row.id}`,
          });
        } else if (row.sla_approaching) {
          result.internalSlaApproaching += await this.emit(client, ctx, {
            type: NOTIFICATION_TYPE.internalSlaApproaching,
            recipientEmployeeIds: leads,
            title: `Internal SLA approaching — ${context}`,
            body: `The internal SLA date (${row.effective_sla}) is near for ${context}.`,
            engagementId: row.engagement_id,
            objectType: 'compliance_instance',
            objectId: row.id,
            dedupKey: `sla_approaching:${row.id}`,
          });
        }
        // A CLIENT_COMMITTED obligation is a contractual commitment, not a
        // statutory breach — the operative date lives in the same column, but
        // §24 routes and labels it distinctly ("Client commitment overdue").
        const isClientCommitment = row.due_date_category === 'CLIENT_COMMITTED';
        if (row.statutory_approaching) {
          result.statutoryDeadlineApproaching += await this.emit(client, ctx, {
            type: NOTIFICATION_TYPE.statutoryDeadlineApproaching,
            recipientEmployeeIds: leads,
            title: `Statutory deadline approaching — ${context}`,
            body: `The statutory deadline (${row.effective_statutory}) is near for ${context}.`,
            engagementId: row.engagement_id,
            objectType: 'compliance_instance',
            objectId: row.id,
            dedupKey: `stat_approaching:${row.id}`,
          });
        } else if (row.statutory_due_today) {
          // §24 Due Today → owner/reviewer emphasis (distinct from "approaching").
          result.complianceDueToday += await this.emit(client, ctx, {
            type: NOTIFICATION_TYPE.complianceDueToday,
            recipientEmployeeIds: leads,
            title: `Due today — ${context}`,
            body: `${isClientCommitment ? 'The committed deadline' : 'The statutory deadline'} (${row.effective_statutory}) is due TODAY for ${context}.`,
            engagementId: row.engagement_id,
            objectType: 'compliance_instance',
            objectId: row.id,
            dedupKey: `due_today:${row.id}`,
          });
        } else if (row.statutory_overdue && isClientCommitment) {
          // §24 Client commitment overdue → owner / manager (the engagement leads).
          result.clientCommitmentOverdue += await this.emit(client, ctx, {
            type: NOTIFICATION_TYPE.clientCommitmentOverdue,
            recipientEmployeeIds: leads,
            title: `Client commitment overdue — ${context}`,
            body: `The client-committed deadline (${row.effective_statutory}) has passed for ${context}.`,
            engagementId: row.engagement_id,
            objectType: 'compliance_instance',
            objectId: row.id,
            dedupKey: `client_commitment_overdue:${row.id}`,
          });
        } else if (row.statutory_overdue) {
          // §24 escalation ladder: overdue → engagement leads; when CRITICAL
          // (past the threshold) escalate up to the firm (managing partner).
          const recipients = row.statutory_critical ? [...leads, ...managingPartnerIds] : leads;
          const severity = row.statutory_critical ? 'CRITICAL — ' : '';
          result.statutoryDeadlineOverdue += await this.emit(client, ctx, {
            type: NOTIFICATION_TYPE.statutoryDeadlineOverdue,
            recipientEmployeeIds: recipients,
            title: `${severity}Statutory deadline overdue — ${context}`,
            body: `The statutory deadline (${row.effective_statutory}) has passed for ${context}. If it is filed, record the filed date and ARN — late fees go by the filed date.`,
            engagementId: row.engagement_id,
            objectType: 'compliance_instance',
            objectId: row.id,
            // Distinct dedup per severity, so escalating to critical emits once more.
            dedupKey: `stat_overdue${row.statutory_critical ? '_critical' : ''}:${row.id}`,
          });
        }
      }

      // ── Deadline layers (§16/§24 Review overdue → reviewer + escalation) ──
      // Each added layer (preparation, manager/EP review, PBC/fieldwork gates)
      // carries its OWN owner and due date. When one is overdue, the layer owner
      // (the reviewer/preparer) is notified first, with the engagement leads as
      // the escalation — a review milestone slipping is exactly what §24 wants
      // routed to "reviewer + escalation".
      const { rows: layers } = await client.query<DueLayerRow>(
        `SELECT d.id, d.compliance_instance_id, d.engagement_id,
                e.engagement_code, ent.legal_name AS entity_name,
                d.layer_type, d.label, d.due_date::text AS due_date, d.owner_employee_id,
                e.engagement_partner_id, e.engagement_manager_id
         FROM hsdg.compliance_instance_deadlines d
         JOIN hsdg.engagements e ON e.id = d.engagement_id
         JOIN hsdg.entities ent ON ent.id = e.entity_id
         WHERE d.status = 'open' AND d.due_date < ${IST_TODAY_EXPR}`,
      );

      for (const row of layers) {
        const context = `${row.engagement_code} · ${row.entity_name}`;
        const isReview = row.layer_type === 'manager_review' || row.layer_type === 'ep_review';
        // Owner (reviewer/preparer) first; leads are the escalation. De-duped so
        // an unassigned layer still escalates to the leads.
        const recipients = [
          row.owner_employee_id,
          row.engagement_partner_id,
          row.engagement_manager_id,
        ];
        result.deadlineLayerOverdue += await this.emit(client, ctx, {
          type: NOTIFICATION_TYPE.deadlineLayerOverdue,
          recipientEmployeeIds: recipients,
          title: `${isReview ? 'Review' : 'Deadline layer'} overdue — ${row.label} · ${context}`,
          body: `The ${row.label} deadline (${row.due_date}) has passed for ${context}.`,
          engagementId: row.engagement_id,
          objectType: 'compliance_instance_deadline',
          objectId: row.id,
          dedupKey: `layer_overdue:${row.id}`,
        });
      }

      // ── Client-dependency reminders + PBC overdue escalation ──────────────
      // reminder_date reached → gentle reminder to the responsible staff/EP.
      // escalation_date passed → §24 "PBC overdue → client + owner": escalate to
      // the responsible owner, the stream lead (WF-302) AND the engagement
      // partner. (Client-facing delivery
      // rides the same row via the portal's client surface.)
      const { rows: deps } = await client.query<DueDependencyRow>(
        `SELECT cd.id, cd.engagement_id, e.engagement_code, ent.legal_name AS entity_name,
                cd.requested_info, cd.responsible_employee_id, e.engagement_partner_id,
                es.lead_employee_id AS stream_lead_id, pc.email::text AS client_email,
                (cd.escalation_date IS NOT NULL AND cd.escalation_date <= ${IST_TODAY_EXPR}) AS escalation_overdue
         FROM hsdg.client_dependencies cd
         JOIN hsdg.engagements e ON e.id = cd.engagement_id
         JOIN hsdg.entities ent ON ent.id = e.entity_id
         LEFT JOIN hsdg.engagement_services es ON es.id = cd.engagement_service_id
         LEFT JOIN LATERAL (
           SELECT email FROM hsdg.entity_contacts
           WHERE entity_id = ent.id AND email IS NOT NULL
           ORDER BY is_primary DESC, created_at
           LIMIT 1
         ) pc ON true
         WHERE cd.status IN ('pending','partially_received')
           AND (
             (cd.reminder_date IS NOT NULL AND cd.reminder_date <= ${IST_TODAY_EXPR})
             OR (cd.escalation_date IS NOT NULL AND cd.escalation_date <= ${IST_TODAY_EXPR})
           )`,
      );

      // The client is e-mailed only when the firm reminds clients by e-mail;
      // under WhatsApp or copy the team, escalated below, reaches them instead.
      const emailClients =
        (await workflowPolicy(client)).clientReminderChannel === REMINDER_CHANNEL_SETTING.email;
      for (const row of deps) {
        const context = `${row.engagement_code} · ${row.entity_name}`;
        if (row.escalation_overdue) {
          result.clientDependencyOverdue += await this.emit(client, ctx, {
            type: NOTIFICATION_TYPE.clientDependencyOverdue,
            recipientEmployeeIds: [
              row.responsible_employee_id,
              row.stream_lead_id,
              row.engagement_partner_id,
            ],
            title: `PBC overdue — ${context}`,
            body: `Client information is overdue and has been escalated: ${row.requested_info}.`,
            engagementId: row.engagement_id,
            objectType: 'client_dependency',
            objectId: row.id,
            dedupKey: `dep_overdue:${row.id}`,
          });
          // §24 "PBC overdue → client + owner": also reach the CLIENT directly,
          // via the delivery outbox to their contact email (no portal row).
          if (emailClients)
            result.clientDeliveryEnqueued += await this.notifications.enqueueClientDeliveryWith(
              client,
              {
                recipientEmail: row.client_email,
                type: NOTIFICATION_TYPE.clientDependencyOverdue,
                title: `Information overdue — ${row.engagement_code}`,
                body: `The following is overdue; please provide it at the earliest: ${row.requested_info}.`,
                engagementId: row.engagement_id,
              },
            );
        } else {
          result.clientDependencyReminder += await this.emit(client, ctx, {
            type: NOTIFICATION_TYPE.clientDependencyReminder,
            // Prefer the responsible staff member; fall back to the EP.
            recipientEmployeeIds: [row.responsible_employee_id ?? row.engagement_partner_id],
            title: `Client information reminder — ${context}`,
            body: `Still awaiting from the client: ${row.requested_info}.`,
            engagementId: row.engagement_id,
            objectType: 'client_dependency',
            objectId: row.id,
            dedupKey: `dep_reminder:${row.id}`,
          });
        }
      }

      await this.scanNotices(client, ctx, result);
      await this.scanOverdueInvoices(client, ctx, result);
      await this.scanUdinWindows(client, ctx, result);
      await this.scanDsc(client, ctx, result);
      await this.scanExpiries(client, ctx, result);

      result.total =
        result.kycExpiring +
        result.letterExpiring +
        result.udinWindowClosing +
        result.dscExpiring +
        result.dscOverdueReturn +
        result.invoiceOverdue +
        result.noticeReplyDue +
        result.noticeHearingDue +
        result.internalSlaOverdue +
        result.internalSlaApproaching +
        result.statutoryDeadlineApproaching +
        result.statutoryDeadlineOverdue +
        result.complianceDueToday +
        result.clientCommitmentOverdue +
        result.deadlineLayerOverdue +
        result.clientDependencyOverdue +
        result.clientDependencyReminder;
      return result;
    });
  }

  /**
   * PS-102 — notices: the owner and reviewer are nudged 7, 3 and 1 days before
   * the internal reply date while the reply is still to file, and 2 days before
   * a hearing. One dedup key per notice, date and band, so a moved date nudges
   * afresh (the trigger clears the old ones) and a re-run never repeats. Only
   * where ff_notices is on for the engagement's office.
   */
  private async scanNotices(
    client: PoolClient,
    ctx: RlsContext,
    result: ScanResult,
  ): Promise<void> {
    const { rows } = await client.query<DueNoticeRow>(
      `WITH today AS (SELECT timezone('Asia/Kolkata', now())::date AS d)
       SELECT n.id, n.engagement_id, e.engagement_code, e.kind AS engagement_kind,
              ent.legal_name AS entity_name,
              o.code AS office_code, n.reference_no, nt.form, nt.title AS type_title, n.status,
              n.internal_due_on::text, n.next_hearing_on::text,
              n.owner_employee_id, n.reviewer_employee_id,
              CASE WHEN n.status IN ('received', 'in_progress')
                   THEN n.internal_due_on - today.d END AS reply_days_left,
              n.next_hearing_on - today.d AS hearing_days_left
         FROM hsdg.notices n
         CROSS JOIN today
         JOIN hsdg.notice_types nt ON nt.id = n.notice_type_id
         JOIN hsdg.engagements e ON e.id = n.engagement_id
         JOIN hsdg.entities ent ON ent.id = n.entity_id
         JOIN hsdg.offices o ON o.id = e.office_id
        WHERE n.status NOT IN ('closed', 'withdrawn', 'appealed', 'order_received')
          AND ((n.status IN ('received', 'in_progress') AND n.internal_due_on <= today.d + 7)
               OR n.next_hearing_on BETWEEN today.d AND today.d + 2)`,
    );
    for (const row of rows) {
      if (!isNoticeOpen(row.status)) continue;
      if (!this.flags.isOnFor(FEATURE_FLAG.notices, row.office_code)) continue;
      const what = `${row.form ?? row.type_title} ${row.reference_no} · ${row.entity_name}`;
      const base = {
        recipientEmployeeIds: [row.owner_employee_id, row.reviewer_employee_id],
        engagementId: row.engagement_id,
        objectType: 'notice',
        objectId: row.id,
        link: {
          engagementId: row.engagement_id,
          engagementKind: row.engagement_kind,
          noticeId: row.id,
        },
      };
      const band = row.reply_days_left === null ? null : noticeReplyBand(row.reply_days_left);
      if (band !== null && row.internal_due_on) {
        result.noticeReplyDue += await this.emit(client, ctx, {
          ...base,
          type: NOTIFICATION_TYPE.noticeReplyDue,
          title: `Reply due ${inDays(row.reply_days_left!)} — ${what}`,
          body: `The firm's reply date for ${what} is ${row.internal_due_on}.`,
          dedupKey: `notice_reply_due:${row.id}:${row.internal_due_on}:${band}`,
        });
      }
      if (
        row.next_hearing_on &&
        row.hearing_days_left !== null &&
        noticeHearingDue(row.hearing_days_left)
      ) {
        result.noticeHearingDue += await this.emit(client, ctx, {
          ...base,
          type: NOTIFICATION_TYPE.noticeHearingDue,
          title: `Hearing ${inDays(row.hearing_days_left)} — ${what}`,
          body: `The hearing on ${what} is on ${row.next_hearing_on}.`,
          dedupKey: `notice_hearing_due:${row.id}:${row.next_hearing_on}`,
        });
      }
    }
  }

  /**
   * PS-203 — an issued invoice still unpaid 15, 30 and 60 days past its due
   * date nudges the engagement partner and whoever issued it, once per band;
   * full payment (or a void) resolves the nudge (invoices_overdue_resolved).
   * With firm_settings.auto_invoice_reminders on and the firm reminding clients
   * by e-mail, the client is e-mailed at the firm's reminder days — the latest
   * one reached, never a backlog — and the reminder is logged on the invoice.
   * Only where ff_billing_v2 is on for the engagement's office.
   */
  private async scanOverdueInvoices(
    client: PoolClient,
    ctx: RlsContext,
    result: ScanResult,
  ): Promise<void> {
    const { rows } = await client.query<OverdueInvoiceRow>(
      `WITH today AS (SELECT timezone('Asia/Kolkata', now())::date AS d)
       SELECT i.id, i.invoice_number, i.engagement_id, e.engagement_code, i.client_entity_id,
              ent.legal_name AS entity_name, o.code AS office_code, e.engagement_partner_id,
              i.issued_by_employee_id, i.issue_date::text, i.due_date::text,
              (i.total - i.amount_settled)::text AS balance,
              today.d - COALESCE(i.due_date, i.issue_date) AS days_past_due,
              (SELECT c.email::text FROM hsdg.entity_contacts c
                WHERE c.entity_id = i.client_entity_id AND c.email IS NOT NULL
                ORDER BY c.is_primary DESC, c.created_at LIMIT 1) AS client_email,
              ARRAY(SELECT r.auto_at_days FROM hsdg.invoice_reminders r
                     WHERE r.invoice_id = i.id AND r.auto_at_days IS NOT NULL) AS auto_sent
         FROM hsdg.invoices i
         CROSS JOIN today
         JOIN hsdg.engagements e ON e.id = i.engagement_id
         JOIN hsdg.entities ent ON ent.id = i.client_entity_id
         JOIN hsdg.offices o ON o.id = e.office_id
        WHERE i.status IN ('issued', 'partially_paid') AND i.total > i.amount_settled
          AND COALESCE(i.due_date, i.issue_date) <= today.d`,
    );
    if (rows.length === 0) return;
    const { rows: firm } = await client.query<{
      firm_name: string;
      invoice_reminder_days: number[];
      auto_invoice_reminders: boolean;
    }>(
      `SELECT firm_name, invoice_reminder_days, auto_invoice_reminders
         FROM hsdg.firm_settings LIMIT 1`,
    );
    const settings = firm[0];
    // The db02e19 gate: clients are e-mailed only when the firm reminds by e-mail.
    const autoEmail =
      !!settings?.auto_invoice_reminders &&
      (await workflowPolicy(client)).clientReminderChannel === REMINDER_CHANNEL_SETTING.email;
    for (const row of rows) {
      if (!this.flags.isOnFor(FEATURE_FLAG.billing, row.office_code)) continue;
      const days = Number(row.days_past_due);
      const what = `${row.invoice_number ?? 'Invoice'} · ${row.entity_name}`;
      const band = invoiceOverdueNudge(days);
      if (band !== null) {
        result.invoiceOverdue += await this.emit(client, ctx, {
          type: NOTIFICATION_TYPE.invoiceOverdue,
          recipientEmployeeIds: [row.engagement_partner_id, row.issued_by_employee_id],
          title: `${band}+ days overdue — ${what}`,
          body: `₹${row.balance} is outstanding on ${what} (${row.engagement_code}), ${days} days past due.`,
          engagementId: row.engagement_id,
          objectType: 'invoice',
          objectId: row.id,
          dedupKey: `invoice_overdue:${row.id}:${band}`,
        });
      }
      if (!autoEmail || !settings || !row.client_email) continue;
      if (!this.notifications.hasExternalChannels) continue;
      const at = autoInvoiceReminderDue(days, settings.invoice_reminder_days, row.auto_sent);
      if (at === null) continue;
      // Log first: the unique (invoice, auto_at_days) index makes a concurrent
      // sweep a no-op instead of a second e-mail.
      const { rowCount } = await client.query(
        `INSERT INTO hsdg.invoice_reminders
           (invoice_id, client_entity_id, engagement_id, channel, auto_at_days, days_past_due)
         VALUES ($1, $2, $3, 'email', $4, $5)
         ON CONFLICT (invoice_id, auto_at_days) WHERE auto_at_days IS NOT NULL DO NOTHING`,
        [row.id, row.client_entity_id, row.engagement_id, at, days],
      );
      if (!rowCount) continue;
      result.invoiceRemindersSent += 1;
      const sent = await this.notifications.enqueueClientDeliveryWith(client, {
        recipientEmail: row.client_email,
        type: NOTIFICATION_TYPE.invoiceOverdue,
        title: `Payment reminder — ${row.invoice_number ?? 'invoice'}`,
        body: invoiceReminderText({
          clientName: row.entity_name,
          invoiceNumber: row.invoice_number,
          issueDate: row.issue_date,
          dueDate: row.due_date,
          balance: row.balance,
          daysPastDue: days,
          firmName: settings.firm_name,
        }),
        engagementId: row.engagement_id,
      });
      result.clientDeliveryEnqueued += sent;
    }
  }

  /**
   * PS-304 — a report signed without a UDIN: the signing partner is nudged once
   * when the firm's window (udin_window_days) has a week or less to run. One
   * dedup key per report and window end; registering the UDIN resolves it.
   * Only where ff_registers is on for the engagement's office.
   */
  private async scanUdinWindows(
    client: PoolClient,
    ctx: RlsContext,
    result: ScanResult,
  ): Promise<void> {
    const windowDays = await udinWindowDays(client);
    const { rows } = await client.query<{
      source_kind: 'archive' | 'tax_audit';
      source_id: string;
      document_kind: UdinDocumentKind;
      entity_name: string;
      engagement_id: string;
      engagement_code: string;
      engagement_kind: EngagementKind;
      financial_year: string | null;
      partner_id: string | null;
      signed_on: string;
      window_ends_on: string;
      days_left: number;
      office_code: string;
    }>(
      `SELECT x.*, x.signed_on::text AS signed_on, o.code AS office_code
         FROM (${UDIN_PENDING_SQL}) x
         JOIN hsdg.engagements e ON e.id = x.engagement_id
         JOIN hsdg.offices o ON o.id = e.office_id
        WHERE x.days_left BETWEEN 0 AND $3 AND x.partner_id IS NOT NULL`,
      [await this.istToday(client), windowDays, UDIN_WINDOW_NUDGE_DAYS],
    );
    for (const row of rows) {
      if (!this.flags.isOnFor(FEATURE_FLAG.registers, row.office_code)) continue;
      const doc = `${UDIN_DOCUMENT_KIND_LABEL[row.document_kind]}${row.financial_year ? ` FY ${row.financial_year}` : ''}`;
      const what = `${doc} · ${row.entity_name}`;
      result.udinWindowClosing += await this.emit(client, ctx, {
        type: NOTIFICATION_TYPE.udinWindowClosing,
        recipientEmployeeIds: [row.partner_id],
        title: `UDIN still to generate ${inDays(Number(row.days_left))} — ${what}`,
        body: `${what} (${row.engagement_code}) was signed on ${row.signed_on} without a UDIN. The firm's ${windowDays}-day window ends on ${row.window_ends_on}.`,
        engagementId: row.engagement_id,
        objectType: row.source_kind === 'tax_audit' ? 'tax_audit' : 'service_workflow_instance',
        objectId: row.source_id,
        link:
          row.source_kind === 'tax_audit'
            ? {
                engagementId: row.engagement_id,
                engagementKind: row.engagement_kind,
                stream: 'tax_audit',
                financialYear: row.financial_year,
              }
            : { engagementId: row.engagement_id, engagementKind: row.engagement_kind },
        dedupKey: `udin_window_closing:${row.source_id}:${row.window_ends_on}`,
      });
    }
  }

  /**
   * AU-07 — renewals like a DSC: a client's KYC review (next_review_on) and an
   * engagement letter (mandate_letter_valid_until), once at 30 and once at 7
   * days before. KYC goes to the client's partner and manager and whoever
   * reviewed it last (where ff_client_kyc is on); a letter to the engagement's
   * partner and manager. A new date is a new reminder.
   */
  private async scanExpiries(
    client: PoolClient,
    ctx: RlsContext,
    result: ScanResult,
  ): Promise<void> {
    const today = await this.istToday(client);
    const horizon = Math.max(...EXPIRY_NUDGE_DAYS);
    const { rows: kyc } = await client.query<{
      entity_id: string;
      client: string;
      next_review_on: string;
      days_left: number;
      recipients: (string | null)[];
      office_code: string | null;
    }>(
      `SELECT k.entity_id, ent.legal_name AS client, k.next_review_on::text,
              (k.next_review_on - $1::date) AS days_left,
              ARRAY[ent.client_partner_id, ent.client_manager_id, k.reviewed_by_employee_id]::uuid[]
                AS recipients,
              o.code AS office_code
         FROM hsdg.client_kyc k
         JOIN hsdg.entities ent ON ent.id = k.entity_id
         LEFT JOIN hsdg.offices o ON o.id = ent.home_office_id
        WHERE ent.status = 'active'
          AND k.next_review_on - $1::date BETWEEN 0 AND $2`,
      [today, horizon],
    );
    for (const r of kyc) {
      if (r.office_code && !this.flags.isOnFor(FEATURE_FLAG.clientKyc, r.office_code)) continue;
      const band = dscExpiryBand(Number(r.days_left));
      if (band === null) continue;
      result.kycExpiring += await this.emit(client, ctx, {
        type: NOTIFICATION_TYPE.kycExpiring,
        recipientEmployeeIds: r.recipients,
        title: `KYC review due ${inDays(Number(r.days_left))} — ${r.client}`,
        body: `The KYC of ${r.client} is due for review on ${r.next_review_on}. Review it and mark it complete in the KYC register.`,
        objectType: 'entity',
        objectId: r.entity_id,
        dedupKey: `kyc_expiring:${r.entity_id}:${r.next_review_on}:${band}`,
      });
    }

    const { rows: letters } = await client.query<{
      id: string;
      engagement_code: string;
      engagement_kind: EngagementKind;
      client: string;
      valid_until: string;
      days_left: number;
      reference: string | null;
      recipients: (string | null)[];
    }>(
      `SELECT g.id, g.engagement_code, g.kind AS engagement_kind, ent.legal_name AS client,
              g.mandate_letter_valid_until::text AS valid_until,
              (g.mandate_letter_valid_until - $1::date) AS days_left,
              g.mandate_letter_reference AS reference,
              ARRAY[g.engagement_partner_id, g.engagement_manager_id]::uuid[] AS recipients
         FROM hsdg.engagements g
         JOIN hsdg.entities ent ON ent.id = g.entity_id
        WHERE g.status IN ('accepted', 'active', 'on_hold', 'completed')
          AND g.mandate_letter_valid_until - $1::date BETWEEN 0 AND $2`,
      [today, horizon],
    );
    for (const r of letters) {
      const band = dscExpiryBand(Number(r.days_left));
      if (band === null) continue;
      result.letterExpiring += await this.emit(client, ctx, {
        type: NOTIFICATION_TYPE.letterExpiring,
        recipientEmployeeIds: r.recipients,
        title: `Engagement letter expires ${inDays(Number(r.days_left))} — ${r.client}`,
        body: `The engagement letter${r.reference ? ` ${r.reference}` : ''} for ${r.engagement_code} (${r.client}) is valid until ${r.valid_until}. Renew it and update the date in the engagement letter register.`,
        objectType: 'engagement',
        objectId: r.id,
        engagementId: r.id,
        link: { engagementId: r.id, engagementKind: r.engagement_kind },
        dedupKey: `engagement_letter_expiring:${r.id}:${r.valid_until}:${band}`,
      });
    }
  }

  /**
   * PS-305 — DSC tokens: whoever registered the token (and whoever has it out)
   * is nudged once at 30 and once at 7 days before it expires, and once when a
   * token is out past the day it was due back. Renewing (a new expiry) or
   * bringing it back resolves the nudge. Only where ff_registers is on for the
   * token's office.
   */
  private async scanDsc(client: PoolClient, ctx: RlsContext, result: ScanResult): Promise<void> {
    const { rows } = await client.query<{
      id: string;
      holder_name: string;
      entity_name: string | null;
      valid_to: string;
      days_left: number;
      overdue_return: boolean;
      expected_back_at: Date | null;
      expected_back_on: string | null;
      out_with: string | null;
      recipients: (string | null)[];
      office_code: string;
    }>(
      `SELECT t.id, t.holder_name, ent.legal_name AS entity_name, t.valid_to::text,
              (t.valid_to - $1::date) AS days_left,
              (NOT t.in_office AND t.expected_back_at < now()) AS overdue_return,
              t.expected_back_at,
              (t.expected_back_at AT TIME ZONE 'Asia/Kolkata')::date::text AS expected_back_on,
              COALESCE(ow.full_name, t.out_with_name) AS out_with,
              ARRAY[t.created_by_employee_id, t.out_with_employee_id,
                    (SELECT m.by_employee_id FROM hsdg.dsc_movements m
                      WHERE m.token_id = t.id AND m.kind = 'out'
                      ORDER BY m.at DESC LIMIT 1)]::uuid[] AS recipients,
              o.code AS office_code
         FROM hsdg.dsc_tokens t
         JOIN hsdg.offices o ON o.id = t.office_id
         LEFT JOIN hsdg.entities ent ON ent.id = t.entity_id
         LEFT JOIN hsdg.employees ow ON ow.id = t.out_with_employee_id
        WHERE t.status = 'active'
          AND (t.valid_to - $1::date BETWEEN 0 AND $2
               OR (NOT t.in_office AND t.expected_back_at < now()))`,
      [await this.istToday(client), Math.max(...DSC_EXPIRY_NUDGE_DAYS)],
    );
    for (const row of rows) {
      if (!this.flags.isOnFor(FEATURE_FLAG.registers, row.office_code)) continue;
      const who = `${row.holder_name}${row.entity_name ? ` (${row.entity_name})` : ''}`;
      const link = { engagementId: '', engagementKind: 'compliance' as const, dscId: row.id };
      const band = dscExpiryBand(Number(row.days_left));
      if (band !== null) {
        result.dscExpiring += await this.emit(client, ctx, {
          type: NOTIFICATION_TYPE.dscExpiring,
          recipientEmployeeIds: row.recipients,
          title: `DSC expires ${inDays(Number(row.days_left))} — ${who}`,
          body: `The DSC of ${who} is valid until ${row.valid_to}. Renew it and update the register.`,
          objectType: 'dsc_token',
          objectId: row.id,
          link,
          dedupKey: `dsc_expiring:${row.id}:${row.valid_to}:${band}`,
        });
      }
      if (row.overdue_return && row.expected_back_at) {
        result.dscOverdueReturn += await this.emit(client, ctx, {
          type: NOTIFICATION_TYPE.dscOverdueReturn,
          recipientEmployeeIds: row.recipients,
          title: `DSC not back — ${who}`,
          body: `The DSC of ${who} is out with ${row.out_with ?? 'someone'} and was due back on ${row.expected_back_on}. Check it in, or record where it is.`,
          objectType: 'dsc_token',
          objectId: row.id,
          link,
          dedupKey: `dsc_overdue_return:${row.id}:${row.expected_back_at.toISOString()}`,
        });
      }
    }
  }

  private async istToday(client: PoolClient): Promise<string> {
    const { rows } = await client.query<{ d: string }>(`SELECT ${IST_TODAY_EXPR}::text AS d`);
    return rows[0]!.d;
  }
}
