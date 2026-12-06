/**
 * Change list 10 — the filing figures register, pure parts: period labels,
 * which figures are missing, the per-form sheets and totals, and the Excel
 * workbook. The service only reads rows (RLS-scoped) and hands them here.
 */
import * as XLSX from 'xlsx';
import {
  FILING_FIGURE_FORM_LABEL,
  type FigureField,
  type FilingFigureForm,
  type FilingFiguresRegister,
  type FilingFiguresRow,
  type FilingFiguresSheet,
} from '@hsdg/contracts';
import { figureSchema, figuresRequiredToLodge } from '../compliance/filing-figures';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2026-09' → 'Sep 2026'; anything else is shown as given. */
export function periodLabel(p: {
  referenceMonth: string | null;
  periodKey: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  financialYear: string | null;
}): string {
  const ym = (s: string): string | null => {
    const m = /^(\d{4})-(\d{2})/.exec(s);
    return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : null;
  };
  if (p.periodKey && /^\d{4}-\d{2}$/.test(p.periodKey)) return ym(p.periodKey)!;
  if (p.periodStart && p.periodEnd && p.periodStart.slice(0, 7) !== p.periodEnd.slice(0, 7)) {
    return `${ym(p.periodStart)} – ${ym(p.periodEnd)}`;
  }
  if (p.referenceMonth) return ym(p.referenceMonth) ?? p.referenceMonth;
  if (p.periodKey) return p.periodKey;
  return p.financialYear ?? '';
}

/**
 * What a row is missing: required figures left blank (GSTR-3B, PMT-06, CMP-08),
 * or a lodged return of a form with figures where none were entered.
 */
export function missingFigures(
  form: FilingFigureForm,
  figures: Record<string, unknown>,
  filed: boolean,
): string[] {
  const schema = figureSchema(form);
  if (!schema.length) return [];
  const blank = (k: string) => figures[k] === undefined || figures[k] === null || figures[k] === '';
  if (figuresRequiredToLodge(form)) {
    return schema.filter((f) => f.required && blank(f.key)).map((f) => f.label);
  }
  if (filed && schema.every((f) => blank(f.key))) return ['No figures entered'];
  return [];
}

const FORM_ORDER: FilingFigureForm[] = [
  'gstr1',
  'gstr3b',
  'pmt06',
  'cmp08',
  'gst_inward',
  'gst_annual',
  'tds',
  'income_tax',
  'roc',
  'none',
];

/** The per-form sheets (schema order) and the sum of every amount column. */
export function sheetsAndTotals(rows: FilingFiguresRow[]): {
  sheets: FilingFiguresSheet[];
  totals: FilingFiguresRegister['totals'];
} {
  const present = new Set(rows.map((r) => r.form));
  const sheets = FORM_ORDER.filter((f) => present.has(f)).map((form) => ({
    form,
    label: FILING_FIGURE_FORM_LABEL[form],
    columns: figureSchema(form),
  }));
  const totals: FilingFiguresRegister['totals'] = {};
  for (const s of sheets) {
    const t: Record<string, number> = {};
    const amounts = s.columns.filter((c) => c.kind === 'amount' || c.kind === 'integer');
    for (const r of rows) {
      if (r.form !== s.form) continue;
      for (const c of amounts) {
        const v = r.figures[c.key];
        if (typeof v === 'number') t[c.key] = round2((t[c.key] ?? 0) + v);
      }
      if (r.lateFeePaid !== null) t.__late_fee = round2((t.__late_fee ?? 0) + r.lateFeePaid);
      if (r.interestPaid !== null) t.__interest = round2((t.__interest ?? 0) + r.interestPaid);
    }
    totals[s.form] = t;
  }
  return { sheets, totals };
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

const BASE_HEAD = [
  'Client',
  'GSTIN / PAN / TAN',
  'Office',
  'Form',
  'Period',
  'FY',
  'Due date',
  'Filed on',
  'ARN / Ack no.',
  'Prepared by',
];

const baseCells = (r: FilingFiguresRow): Array<string | number | null> => [
  r.client,
  r.registration,
  r.officeCode,
  r.formLabel,
  r.period,
  r.financialYear,
  r.due,
  r.filedOn,
  r.reference,
  r.preparer,
];

/** A figure as a cell: amounts stay numbers so Excel can add them. */
const cell = (f: FigureField, v: unknown): string | number | null => {
  if (v === undefined || v === null || v === '') return null;
  if ((f.kind === 'amount' || f.kind === 'integer') && typeof v === 'number') return v;
  return String(v);
};

/**
 * The workbook: a Summary sheet (filings, filed, missing and each form's
 * amount totals), then one sheet per form with every figure in its own column.
 */
export function filingFiguresWorkbook(reg: FilingFiguresRegister, filters: string): Buffer {
  const wb = XLSX.utils.book_new();
  const summary: Array<Array<string | number | null>> = [
    ['Filing figures'],
    ['Filters', filters || 'None'],
    ['Filings', reg.rows.length],
    [],
    ['Form', 'Filings', 'Filed', 'Figures missing', 'Figure', 'Total'],
  ];
  for (const s of reg.sheets) {
    const rows = reg.rows.filter((r) => r.form === s.form);
    const filed = rows.filter((r) => r.filedOn).length;
    const missing = rows.filter((r) => r.missing.length).length;
    const t = reg.totals[s.form] ?? {};
    const lines: Array<[string, number]> = s.columns
      .filter((c) => (c.kind === 'amount' || c.kind === 'integer') && t[c.key] !== undefined)
      .map((c) => [c.label, t[c.key]!]);
    if (t.__late_fee !== undefined) lines.push(['Late fee paid (lodged)', t.__late_fee]);
    if (t.__interest !== undefined) lines.push(['Interest paid (lodged)', t.__interest]);
    if (!lines.length) summary.push([s.label, rows.length, filed, missing, null, null]);
    lines.forEach(([label, v], i) =>
      summary.push(
        i === 0
          ? [s.label, rows.length, filed, missing, label, v]
          : [null, null, null, null, label, v],
      ),
    );
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), 'Summary');

  const used = new Set<string>(['Summary']);
  for (const s of reg.sheets) {
    const head = [
      ...BASE_HEAD,
      ...s.columns.map((c) => c.label),
      'Late fee paid',
      'Interest paid',
      'Figures missing',
    ];
    const body = reg.rows
      .filter((r) => r.form === s.form)
      .map((r) => [
        ...baseCells(r),
        ...s.columns.map((c) => cell(c, r.figures[c.key])),
        r.lateFeePaid,
        r.interestPaid,
        r.missing.join('; ') || null,
      ]);
    const t = reg.totals[s.form] ?? {};
    const totalRow = [
      'Total',
      ...BASE_HEAD.slice(1).map(() => null),
      ...s.columns.map((c) => (c.kind === 'amount' ? (t[c.key] ?? null) : null)),
      t.__late_fee ?? null,
      t.__interest ?? null,
      null,
    ];
    const sheet = XLSX.utils.aoa_to_sheet([head, ...body, [], totalRow]);
    sheet['!cols'] = head.map((h) => ({ wch: Math.max(10, Math.min(28, h.length + 2)) }));
    let name = s.label.replace(/[\\/?*[\]:]/g, '-').slice(0, 31);
    while (used.has(name)) name = `${name.slice(0, 29)}_2`;
    used.add(name);
    XLSX.utils.book_append_sheet(wb, sheet, name);
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
