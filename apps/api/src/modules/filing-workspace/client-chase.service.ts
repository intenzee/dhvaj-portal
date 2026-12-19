import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  CLIENT_REMINDER_CHANNEL,
  NOTIFICATION_TYPE,
  canRemindBy,
  reminderChannelFor,
  whatsappNumber,
  whatsappUrl,
  type ClientChase,
  type ClientChaseItem,
  type ClientFollowUpHistory,
  type ClientReminderChannel,
  type ClientReminderResult,
  type FilingRunRemindResult,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { AppConfigService } from '../../config/config.module';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ClientUploadService } from '../documents/client-upload/client-upload.service';
import { istToday } from '../engagements/time/auto-time';
import { workflowPolicy } from '../workflow-settings/workflow-policy';
import {
  CLIENT_DATA_SLOTS,
  chasingPolicy,
  clientPhoneSql,
  raiseSlotRequests,
  reminderText,
  slotItemLabel,
} from './client-chase';
import { periodLabel } from './filing-rules';

interface ChaseInstanceRow {
  id: string;
  engagement_id: string;
  entity_id: string;
  entity_name: string;
  form: string;
  period_key: string | null;
  internal_due: string | null;
  workflow_status: string;
  is_member: boolean;
  client_email: string | null;
  client_phone: string | null;
  firm_name: string | null;
}

interface OpenRequestRow {
  id: string;
  slot_code: string | null;
  label: string;
  request_date: string;
  reminder_date: string | null;
  escalation_date: string | null;
}

/** How many past reminders the chase panel lists. */
const CHASE_HISTORY_LIMIT = 5;

const CHASE_INSTANCE_SQL = `
  SELECT ci.id, ci.engagement_id, e.entity_id, ent.legal_name AS entity_name,
         COALESCE(ci.form_label, rv.form_label, cr.name) AS form,
         -- A filing added by hand has no period key; its reference month names the period.
         COALESCE(ci.period_key, to_char(ci.reference_date, 'YYYY-MM')) AS period_key,
         COALESCE(ci.internal_sla_override, ci.internal_sla_date)::text AS internal_due,
         ci.workflow_status,
         hsdg.is_engagement_member(ci.engagement_id) AS is_member,
         (SELECT c.email::text FROM hsdg.entity_contacts c
           WHERE c.entity_id = e.entity_id AND c.email IS NOT NULL
           ORDER BY c.is_primary DESC, c.created_at LIMIT 1) AS client_email,
         ${clientPhoneSql('e.entity_id')} AS client_phone,
         (SELECT f.firm_name FROM hsdg.firm_settings f LIMIT 1) AS firm_name
    FROM hsdg.compliance_instances ci
    JOIN hsdg.engagements e ON e.id = ci.engagement_id
    JOIN hsdg.entities ent ON ent.id = e.entity_id
    JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
    LEFT JOIN hsdg.compliance_rule_versions rv ON rv.id = ci.compliance_rule_version_id
   WHERE ci.id = $1`;

const DONE_STATUSES = ['filed', 'not_applicable'];

/**
 * Staff Workflow WF-302 — client chasing on a filing. Reads what the filing is
 * waiting on from the client; a reminder first raises a request for every
 * required client-data slot nobody has asked for yet, then follows the firm's
 * `client_reminder_channel`: e-mail (with fresh upload links when client upload
 * is on), a wa.me link with the text filled in, or text to copy — the fallback
 * when the client has no address or phone. Each one is recorded with its
 * channel (audit 'filing.client_reminded'). Any engagement member may chase; RLS scopes
 * every read and write.
 */
@Injectable()
export class ClientChaseService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly uploads: ClientUploadService,
  ) {}

  /** GET /compliance-instances/:id/client-chase */
  async get(ctx: RlsContext, id: string): Promise<ClientChase> {
    const today = istToday(new Date());
    return this.db.withRlsContext(ctx, async (client) => {
      const inst = await this.load(client, id);
      const setting = (await workflowPolicy(client)).clientReminderChannel;
      const open = await this.openRequests(client, id);
      const { rows: missing } = await client.query<{ slot_code: string; label: string }>(
        `SELECT DISTINCT ON (it.slot_code) it.slot_code, it.label
           FROM hsdg.instance_checklist_items it
          WHERE it.compliance_instance_id = $1 AND it.required AND it.status = 'open'
            AND it.auto_tick = 'document' AND it.document_id IS NULL
            AND it.slot_code = ANY($2::text[])
            AND NOT EXISTS (SELECT 1 FROM hsdg.client_dependencies d
                             WHERE d.compliance_instance_id = it.compliance_instance_id
                               AND d.slot_code = it.slot_code
                               AND d.status NOT IN ('cancelled', 'waived'))
          ORDER BY it.slot_code, it.sequence`,
        [id, CLIENT_DATA_SLOTS],
      );
      const waitingOn: ClientChaseItem[] = open.map((r) => ({
        dependencyId: r.id,
        slotCode: r.slot_code,
        label: r.label,
        requestDate: r.request_date,
        reminderDate: r.reminder_date,
        escalationDate: r.escalation_date,
        overdue: r.escalation_date !== null && r.escalation_date <= today,
      }));
      const notRequested = missing.map((m) => ({
        slotCode: m.slot_code,
        label: slotItemLabel(m.label),
      }));
      const items = [...waitingOn, ...notRequested].map((i) => ({ label: i.label }));
      const { rows: sent } = await client.query<{
        sent_at: Date;
        channel: ClientReminderChannel;
        sent_by_name: string | null;
      }>(
        `SELECT r.sent_at, r.channel, e.full_name AS sent_by_name
           FROM hsdg.client_reminders r
           LEFT JOIN hsdg.employees e ON e.id = r.sent_by_employee_id
          WHERE r.compliance_instance_id = $1
          ORDER BY r.sent_at DESC
          LIMIT ${CHASE_HISTORY_LIMIT}`,
        [id],
      );
      const { rows: steps } = await client.query<{
        step: ClientFollowUpHistory['step'];
        raised_at: Date;
        assignee_name: string | null;
        done_at: Date | null;
        done_reason: ClientFollowUpHistory['doneReason'];
      }>(
        `SELECT s.step, s.raised_at, e.full_name AS assignee_name, s.done_at, s.done_reason
           FROM hsdg.client_chase_steps s
           LEFT JOIN hsdg.employees e ON e.id = s.assignee_employee_id
          WHERE s.compliance_instance_id = $1
          ORDER BY s.raised_at DESC
          LIMIT ${CHASE_HISTORY_LIMIT}`,
        [id],
      );
      return {
        instanceId: id,
        waitingOn,
        notRequested,
        clientEmail: inst.client_email,
        canEmail: this.canEmail(inst),
        clientPhone: inst.client_phone,
        canWhatsapp: whatsappNumber(inst.client_phone) !== null,
        ...this.channelFor(setting, inst),
        reminderText: this.text(inst, items),
        reminders: sent.map((r) => ({
          sentAt: r.sent_at.toISOString(),
          channel: r.channel,
          sentByName: r.sent_by_name,
        })),
        followUps: steps.map((f) => ({
          step: f.step,
          raisedAt: f.raised_at.toISOString(),
          assigneeName: f.assignee_name,
          doneAt: f.done_at ? f.done_at.toISOString() : null,
          doneReason: f.done_reason,
        })),
      };
    });
  }

  /**
   * POST /compliance-instances/:id/client-chase/remind. `requested` sends by that
   * channel instead of the firm's (PS-001), refused when the client cannot be
   * reached on it — before any request is raised.
   */
  async remind(
    ctx: RlsContext,
    id: string,
    requested?: ClientReminderChannel,
  ): Promise<ClientReminderResult> {
    const today = istToday(new Date());
    const { inst, raised, open, setting } = await this.db.withRlsContext(ctx, async (client) => {
      const inst = await this.load(client, id);
      const setting = (await workflowPolicy(client)).clientReminderChannel;
      if (DONE_STATUSES.includes(inst.workflow_status))
        throw new BadRequestException('This filing is closed — there is nothing to chase.');
      if (requested && !canRemindBy(requested, this.reach(inst)))
        throw new BadRequestException(
          requested === CLIENT_REMINDER_CHANNEL.whatsapp
            ? 'The client has no phone number WhatsApp can use.'
            : 'The client cannot be e-mailed: no address, or e-mail is off.',
        );
      const policy = await chasingPolicy(client);
      const raised = await raiseSlotRequests(client, id, {
        today,
        createdBy: ctx.employeeId ?? null,
        policy,
      });
      const open = await this.openRequests(client, id);
      return { inst, raised, open, setting };
    });
    if (open.length === 0)
      throw new BadRequestException('Nothing on this filing is waiting on the client.');

    const { channel, fallback } = requested
      ? { channel: requested, fallback: null }
      : this.channelFor(setting, inst);
    // A fresh secure link per item, so the reminder is one tap from the upload.
    const base = this.config.get('WEB_PUBLIC_URL').replace(/\/$/, '');
    const items: { label: string; uploadUrl: string | null }[] = [];
    for (const r of open) {
      let uploadUrl: string | null = null;
      if (this.uploads.enabled && r.slot_code) {
        const link = await this.uploads.createLink(ctx, inst.engagement_id, r.id, {});
        uploadUrl = `${base}/client-upload/${link.token}`;
      }
      items.push({ label: r.label, uploadUrl });
    }
    const text = this.text(inst, items);

    await this.db.withRlsContext(ctx, async (client) => {
      if (channel === CLIENT_REMINDER_CHANNEL.email) {
        await this.notifications.enqueueClientDeliveryWith(client, {
          recipientEmail: inst.client_email,
          type: NOTIFICATION_TYPE.clientDependencyReminder,
          title: `Documents needed — ${[inst.form, periodLabel(inst.period_key)].filter(Boolean).join(' ')}`,
          body: text,
          engagementId: inst.engagement_id,
        });
      }
      // The chase history the team reads (the audit event is firm-wide only).
      await client.query(
        `INSERT INTO hsdg.client_reminders
           (compliance_instance_id, engagement_id, channel, sent_by_employee_id)
         VALUES ($1, $2, $3, $4)`,
        [id, inst.engagement_id, channel, ctx.employeeId ?? null],
      );
      await this.audit.recordWith(client, ctx, {
        action: 'filing.client_reminded',
        objectType: 'compliance_instance',
        objectId: id,
        after: {
          channel,
          fallback,
          requested: requested ?? null,
          dependencyIds: open.map((r) => r.id),
          raised: raised.map((r) => r.dependencyId),
        },
      });
    });
    const common = {
      instanceId: id,
      entityId: inst.entity_id,
      client: inst.entity_name,
      text,
      waitingOn: open.map((r) => r.label),
      raised: raised.length,
    };
    if (channel === CLIENT_REMINDER_CHANNEL.email)
      return { ...common, channel, to: inst.client_email as string };
    if (channel === CLIENT_REMINDER_CHANNEL.whatsapp)
      return { ...common, channel, waUrl: whatsappUrl(inst.client_phone, text) as string };
    return { ...common, channel: CLIENT_REMINDER_CHANNEL.copy, fallback };
  }

  /** Filing-run bulk remind: one transaction per filing, failures reported per row. */
  async remindMany(ctx: RlsContext, instanceIds: string[]): Promise<FilingRunRemindResult> {
    const result: FilingRunRemindResult = { succeeded: [], failed: [], reminders: [] };
    for (const instanceId of instanceIds) {
      try {
        result.reminders.push(await this.remind(ctx, instanceId));
        result.succeeded.push(instanceId);
      } catch (err) {
        result.failed.push({ instanceId, message: (err as Error).message });
      }
    }
    return result;
  }

  private canEmail(inst: ChaseInstanceRow): boolean {
    return Boolean(inst.client_email) && this.notifications.hasExternalChannels;
  }

  private reach(inst: ChaseInstanceRow) {
    return { canEmail: this.canEmail(inst), phone: inst.client_phone };
  }

  /** The firm's channel for this client, falling back to copy when they cannot be reached on it. */
  private channelFor(setting: ClientReminderChannel, inst: ChaseInstanceRow) {
    return reminderChannelFor(setting, this.reach(inst));
  }

  private text(inst: ChaseInstanceRow, items: { label: string; uploadUrl?: string | null }[]) {
    return reminderText({
      entityName: inst.entity_name,
      formLabel: inst.form,
      periodKey: inst.period_key,
      items,
      dueBy: inst.internal_due,
      firmName: inst.firm_name,
    });
  }

  private async load(client: PoolClient, id: string): Promise<ChaseInstanceRow> {
    const { rows } = await client.query<ChaseInstanceRow>(CHASE_INSTANCE_SQL, [id]);
    const row = rows[0];
    if (!row) throw new NotFoundException('Filing not found.');
    if (!row.is_member)
      throw new ForbiddenException('Only the engagement team can chase this client.');
    return row;
  }

  /** The filing's open client requests, labelled by their checklist step. */
  private async openRequests(client: PoolClient, id: string): Promise<OpenRequestRow[]> {
    const { rows } = await client.query<OpenRequestRow>(
      `SELECT d.id, d.slot_code,
              COALESCE((SELECT it.label FROM hsdg.instance_checklist_items it
                         WHERE it.compliance_instance_id = d.compliance_instance_id
                           AND it.slot_code = d.slot_code
                         ORDER BY it.sequence LIMIT 1),
                       d.requested_info) AS label,
              d.request_date::text, d.reminder_date::text, d.escalation_date::text
         FROM hsdg.client_dependencies d
        WHERE d.compliance_instance_id = $1 AND d.status IN ('pending', 'partially_received')
        ORDER BY d.created_at`,
      [id],
    );
    return rows.map((r) => ({ ...r, label: slotItemLabel(r.label) }));
  }
}
