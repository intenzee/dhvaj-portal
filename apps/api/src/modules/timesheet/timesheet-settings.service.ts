import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  KPI_KEYS,
  type ActivityCode,
  type TimesheetSettings,
  type UpdateTimesheetSettingsInput,
  type UpsertActivityCodeInput,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { AuditService } from '../audit/audit.service';
import { translatePgError } from '../../common/errors/pg-error.util';
import { loadActivities, loadSettings } from './timesheet.repo';
import { requireTsDay } from './timesheet.service';

export interface TimesheetSettingsView {
  settings: TimesheetSettings;
  activities: ActivityCode[];
  canEdit: boolean;
}

const RANGE: Record<string, [number, number]> = {
  standardMinutes: [60, 720],
  maxDayMinutes: [240, 1440],
  longDayMinutes: [240, 1440],
  minNoteChars: [0, 200],
  backDateDays: [0, 60],
  lockWeekday: [1, 7],
  approvalSlaDays: [1, 30],
  budgetWarnPct: [10, 100],
};

/**
 * The firm's timesheet rules — what the design left open is a setting here
 * (Saturday working, the lock day, whether one-time work is approved, the
 * KPI weights and targets), kept by HR, the Managing Partner or an admin.
 */
@Injectable()
export class TimesheetSettingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async get(ctx: RlsContext): Promise<TimesheetSettingsView> {
    return this.db.withRlsContext(ctx, (client) => this.viewWith(client));
  }

  private async viewWith(client: PoolClient): Promise<TimesheetSettingsView> {
    const [settings, activities, can] = await Promise.all([
      loadSettings(client),
      loadActivities(client),
      client.query<{ ok: boolean }>(`SELECT hsdg.ctx_reads_people() AS ok`),
    ]);
    return { settings, activities: [...activities.values()], canEdit: !!can.rows[0]?.ok };
  }

  private async requireEditor(client: PoolClient): Promise<void> {
    const { rows } = await client.query<{ ok: boolean }>(`SELECT hsdg.ctx_reads_people() AS ok`);
    if (!rows[0]?.ok)
      throw new ForbiddenException('HR, the Managing Partner or an admin keeps these.');
  }

  async update(
    ctx: RlsContext,
    input: UpdateTimesheetSettingsInput,
  ): Promise<TimesheetSettingsView> {
    for (const [k, [lo, hi]] of Object.entries(RANGE)) {
      const v = (input as Record<string, unknown>)[k];
      if (v !== undefined && (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi)) {
        throw new BadRequestException(`${k} must be a whole number from ${lo} to ${hi}.`);
      }
    }
    if (input.goLiveOn !== undefined) requireTsDay(input.goLiveOn);
    for (const k of ['standardMinutes', 'maxDayMinutes', 'longDayMinutes'] as const) {
      const v = input[k];
      if (v !== undefined && v % 15 !== 0)
        throw new BadRequestException('Hours go in quarter hours.');
    }
    return this.db.withRlsContext(ctx, async (client) => {
      await this.requireEditor(client);
      const before = await loadSettings(client);
      const next = {
        ...before,
        ...stripUndefined(input),
        reminders: before.reminders,
        kpi: before.kpi,
      };
      if (next.longDayMinutes > next.maxDayMinutes) {
        throw new BadRequestException('A long day is less than the most a day holds.');
      }
      if (next.standardMinutes > next.longDayMinutes) {
        throw new BadRequestException('The standard day is less than a long day.');
      }
      const reminders = { ...before.reminders, ...stripUndefined(input.reminders ?? {}) };
      for (const [k, v] of Object.entries(reminders)) {
        if (k !== 'enabled' && (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v))) {
          throw new BadRequestException('Give reminder times as HH:MM (IST).');
        }
      }
      const kpi = {
        weights: { ...before.kpi.weights, ...stripUndefined(input.kpi?.weights ?? {}) },
        targets: { ...before.kpi.targets, ...stripUndefined(input.kpi?.targets ?? {}) },
        utilisationTargets: input.kpi?.utilisationTargets ?? before.kpi.utilisationTargets,
      };
      for (const key of KPI_KEYS) {
        const w = kpi.weights[key];
        if (typeof w !== 'number' || w < 0 || w > 100)
          throw new BadRequestException('A KPI weight is 0 to 100.');
      }
      if (Object.values(kpi.weights).reduce((s, w) => s + w, 0) <= 0) {
        throw new BadRequestException('At least one KPI needs a weight.');
      }
      for (const t of [...Object.values(kpi.targets), ...Object.values(kpi.utilisationTargets)]) {
        if (typeof t !== 'number' || t <= 0 || t > 1) {
          throw new BadRequestException('A target is a share above 0 and at most 1 (100%).');
        }
      }
      if (!kpi.utilisationTargets.default) kpi.utilisationTargets.default = 0.7;
      try {
        await client.query(
          `UPDATE hsdg.timesheet_settings
              SET standard_minutes = $1, max_day_minutes = $2, long_day_minutes = $3,
                  min_note_chars = $4, back_date_days = $5, saturday_working = $6, lock_weekday = $7,
                  one_time_needs_approval = $8, bill_approved_only = $9, approval_sla_days = $10,
                  budget_warn_pct = $11, go_live_on = $12::date, reminders = $13::jsonb,
                  kpi = $14::jsonb, updated_by_employee_id = $15, updated_at = now()`,
          [
            next.standardMinutes,
            next.maxDayMinutes,
            next.longDayMinutes,
            next.minNoteChars,
            next.backDateDays,
            next.saturdayWorking,
            next.lockWeekday,
            next.oneTimeNeedsApproval,
            next.billApprovedOnly,
            next.approvalSlaDays,
            next.budgetWarnPct,
            next.goLiveOn,
            JSON.stringify(reminders),
            JSON.stringify(kpi),
            ctx.employeeId ?? null,
          ],
        );
      } catch (err) {
        throw translatePgError(err, { check: 'One of those values is out of range.' });
      }
      // Billing follows the review: re-sync the billable flag when the rule changes.
      if (next.billApprovedOnly !== before.billApprovedOnly) {
        await client.query(
          `UPDATE hsdg.timesheet_lines SET billing_class = billing_class
            WHERE time_entry_id IS NOT NULL AND status IN ('draft', 'submitted')`,
        );
      }
      await this.audit.recordWith(client, ctx, {
        action: 'timesheet.settings_changed',
        objectType: 'timesheet_settings',
        objectId: null,
        before: { ...before, updatedAt: undefined, updatedByName: undefined },
        after: { ...next, reminders, kpi, updatedAt: undefined, updatedByName: undefined },
      });
      return this.viewWith(client);
    });
  }

  async upsertActivity(
    ctx: RlsContext,
    input: UpsertActivityCodeInput,
  ): Promise<TimesheetSettingsView> {
    const code = input.code.trim().toLowerCase();
    const name = input.name.trim();
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(code)) {
      throw new BadRequestException('A code is 2–40 lower-case letters, digits or _.');
    }
    if (name.length < 2 || name.length > 80)
      throw new BadRequestException('Give it a name of 2–80 letters.');
    return this.db.withRlsContext(ctx, async (client) => {
      await this.requireEditor(client);
      try {
        await client.query(
          `INSERT INTO hsdg.timesheet_activity_codes (code, name, billing_default, applies_to, sort_order, active)
           VALUES ($1, $2, $3, $4, COALESCE($5, 500), COALESCE($6, true))
           ON CONFLICT (code) DO UPDATE
             SET name = EXCLUDED.name, billing_default = EXCLUDED.billing_default,
                 applies_to = EXCLUDED.applies_to,
                 sort_order = COALESCE($5, hsdg.timesheet_activity_codes.sort_order),
                 active = COALESCE($6, hsdg.timesheet_activity_codes.active)`,
          [
            code,
            name,
            input.billingDefault,
            input.appliesTo,
            input.sortOrder ?? null,
            input.active ?? null,
          ],
        );
      } catch (err) {
        throw translatePgError(err, { check: 'That is not a valid activity.' });
      }
      await this.audit.recordWith(client, ctx, {
        action: 'timesheet.activity_saved',
        objectType: 'timesheet_activity_code',
        objectId: null,
        after: { ...input, code, name },
      });
      return this.viewWith(client);
    });
  }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
