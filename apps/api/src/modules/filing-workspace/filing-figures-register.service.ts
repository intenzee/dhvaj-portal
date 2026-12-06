import { BadRequestException, Injectable } from '@nestjs/common';
import {
  FILING_FIGURES_MAX_ROWS,
  FILING_FIGURE_FORM_LABEL,
  type FilingFiguresQuery,
  type FilingFiguresRegister,
  type FilingFiguresRow,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { AuditService } from '../audit/audit.service';
import { figureForm, type Figures } from '../compliance/filing-figures';
import {
  filingFiguresWorkbook,
  missingFigures,
  periodLabel,
  sheetsAndTotals,
} from './filing-figures-register';

interface RegisterRow {
  id: string;
  engagement_id: string;
  entity_id: string;
  client: string;
  registration: string | null;
  office_code: string | null;
  stream: string | null;
  section: string | null;
  rule_code: string;
  rule_name: string;
  form_label: string | null;
  period_key: string | null;
  reference_month: string | null;
  period_start: string | null;
  period_end: string | null;
  financial_year: string | null;
  due: string;
  filed_on: string | null;
  reference_no: string | null;
  preparer: string | null;
  late_fee_paid: string | null;
  interest_paid: string | null;
  filed_figures: Figures | null;
  figures: Figures | null;
}

const GST_FORMS = new Set(['gstr1', 'gstr3b', 'pmt06', 'cmp08', 'gst_inward', 'gst_annual']);
const STREAM_OF_FORM: Record<string, string> = {
  tds: 'tds',
  income_tax: 'income_tax',
  roc: 'roc',
};

const num = (v: string | null): number | null => (v === null ? null : Number(v));

/**
 * Change list 10 — Reports → Filing figures. Reads every filing the caller can
 * already see (RLS on compliance_instances and the engagement), with the
 * figures the lodge recorded or, before lodging, the working copy.
 */
@Injectable()
export class FilingFiguresRegisterService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  async register(ctx: RlsContext, q: FilingFiguresQuery): Promise<FilingFiguresRegister> {
    if (q.fromMonth && q.toMonth && q.fromMonth > q.toMonth) {
      throw new BadRequestException('"From" month is after "to" month.');
    }
    return this.db.withRlsContext(ctx, async (client) => {
      const where: string[] = [`ci.workflow_status <> 'not_applicable'`];
      const params: unknown[] = [];
      const add = (sql: string, v: unknown) => {
        params.push(v);
        where.push(sql.replace('$?', `$${params.length}`));
      };
      if (q.fy) add('ci.financial_year = $?', q.fy);
      if (q.fromMonth)
        add(`COALESCE(ci.period_start, ci.reference_date) >= ($?||'-01')::date`, q.fromMonth);
      if (q.toMonth) {
        add(
          `COALESCE(ci.period_start, ci.reference_date) < (($?||'-01')::date + interval '1 month')`,
          q.toMonth,
        );
      }
      const stream = q.form
        ? GST_FORMS.has(q.form)
          ? 'gst'
          : (STREAM_OF_FORM[q.form] ?? null)
        : (q.stream ?? null);
      if (stream) add('COALESCE(rv.stream, sv.stream) = $?', stream);
      if (q.entityId) add('e.entity_id = $?', q.entityId);
      if (q.officeCode) add('o.code = $?', q.officeCode);
      if (q.filed === 'filed') where.push('fr.id IS NOT NULL');
      if (q.filed === 'not_filed') where.push('fr.id IS NULL');

      // A form filter is decided in code (figureForm), so read wider then trim.
      const cap = FILING_FIGURES_MAX_ROWS + 1;
      const { rows } = await client.query<RegisterRow>(
        `SELECT ci.id, ci.engagement_id, e.entity_id,
                COALESCE(en.display_name, en.legal_name) AS client,
                r.registration_number AS registration, o.code AS office_code,
                COALESCE(rv.stream, sv.stream) AS stream, ci.section,
                cr.code AS rule_code, cr.name AS rule_name,
                COALESCE(ci.form_label, rv.form_label) AS form_label,
                ci.period_key, to_char(ci.reference_date, 'YYYY-MM') AS reference_month,
                ci.period_start::text, ci.period_end::text, ci.financial_year,
                COALESCE(ci.statutory_deadline_override, ge.revised_due_date, ci.statutory_deadline)::text AS due,
                fr.filed_on::text, fr.reference_no,
                (SELECT pe.full_name FROM hsdg.tasks t
                   JOIN hsdg.employees pe ON pe.id = t.assigned_to_employee_id
                  WHERE t.source_compliance_instance_id = ci.id
                  ORDER BY (t.status = 'cancelled'), t.created_at DESC LIMIT 1) AS preparer,
                fr.late_fee_paid::text, fr.interest_paid::text,
                fr.figures AS filed_figures, f.figures
           FROM hsdg.compliance_instances ci
           JOIN hsdg.engagements e ON e.id = ci.engagement_id
           JOIN hsdg.entities en ON en.id = e.entity_id
           JOIN hsdg.compliance_rules cr ON cr.id = ci.compliance_rule_id
           LEFT JOIN hsdg.offices o ON o.id = e.office_id
           LEFT JOIN hsdg.compliance_rule_versions rv ON rv.id = ci.compliance_rule_version_id
           LEFT JOIN hsdg.engagement_services es ON es.id = ci.engagement_service_id
           LEFT JOIN hsdg.services sv ON sv.id = es.service_id
           LEFT JOIN hsdg.government_extensions ge ON ge.id = ci.government_extension_id
           LEFT JOIN hsdg.entity_registrations r ON r.id = ci.registration_id
           LEFT JOIN hsdg.filing_records fr
                  ON fr.compliance_instance_id = ci.id AND fr.undone_at IS NULL
           LEFT JOIN hsdg.instance_figures f ON f.compliance_instance_id = ci.id
          WHERE ${where.join(' AND ')}
          ORDER BY COALESCE(en.display_name, en.legal_name), r.registration_number NULLS FIRST,
                   COALESCE(ci.period_start, ci.reference_date), cr.code, ci.id
          LIMIT ${q.form ? cap * 4 : cap}`,
        params,
      );
      let out: FilingFiguresRow[] = rows.map((r) => {
        const form = figureForm({
          ruleCode: r.rule_code,
          formLabel: r.form_label,
          stream: r.stream,
          section: r.section,
        });
        const figures = (r.filed_figures ?? r.figures ?? {}) as Figures;
        return {
          instanceId: r.id,
          engagementId: r.engagement_id,
          entityId: r.entity_id,
          client: r.client,
          registration: r.registration,
          officeCode: r.office_code,
          stream: r.stream,
          form,
          formLabel: r.form_label ?? r.rule_name ?? FILING_FIGURE_FORM_LABEL[form],
          period: periodLabel({
            referenceMonth: r.reference_month,
            periodKey: r.period_key,
            periodStart: r.period_start,
            periodEnd: r.period_end,
            financialYear: r.financial_year,
          }),
          periodStart: r.period_start,
          periodKey: r.period_key,
          section: r.section,
          financialYear: r.financial_year,
          due: r.due,
          filedOn: r.filed_on,
          reference: r.reference_no,
          preparer: r.preparer,
          lateFeePaid: num(r.late_fee_paid),
          interestPaid: num(r.interest_paid),
          figures,
          missing: missingFigures(form, figures, !!r.filed_on),
        };
      });
      if (q.form) out = out.filter((r) => r.form === q.form);
      const truncated = out.length > FILING_FIGURES_MAX_ROWS;
      if (truncated) out = out.slice(0, FILING_FIGURES_MAX_ROWS);
      const { sheets, totals } = sheetsAndTotals(out);
      return { rows: out, sheets, totals, total: out.length, truncated };
    });
  }

  /** The same register as an Excel workbook; every download is audited. */
  async workbook(
    ctx: RlsContext,
    q: FilingFiguresQuery,
  ): Promise<{ buffer: Buffer; filename: string; type: string }> {
    const reg = await this.register(ctx, q);
    const filters = Object.entries(q)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(', ');
    const buffer = filingFiguresWorkbook(reg, filters);
    await this.audit.record(ctx, {
      action: 'filing_figures.exported',
      objectType: 'filing_figures_register',
      after: { filters: q, rows: reg.rows.length, truncated: reg.truncated },
    });
    const stamp = new Date().toISOString().slice(0, 10);
    return {
      buffer,
      filename: `filing-figures-${q.fy ?? 'all'}-${stamp}.xlsx`,
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }
}
