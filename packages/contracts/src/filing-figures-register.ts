/**
 * Change list 10 — every filing's figures in one place (Reports → Filing
 * figures), with an Excel download of exactly what is on screen.
 */
import type { FigureField } from './filing-workspace';

/** The figure schemas a filing can use (mirrors the API's figureForm). */
export type FilingFigureForm =
  | 'gstr1'
  | 'gstr3b'
  | 'pmt06'
  | 'cmp08'
  | 'gst_inward'
  | 'gst_annual'
  | 'tds'
  | 'income_tax'
  | 'roc'
  | 'none';

export const FILING_FIGURE_FORM_LABEL: Record<FilingFigureForm, string> = {
  gstr1: 'GSTR-1 / IFF',
  gstr3b: 'GSTR-3B',
  pmt06: 'PMT-06',
  cmp08: 'CMP-08',
  gst_inward: 'GST inward (ITC)',
  gst_annual: 'GST annual',
  tds: 'TDS returns',
  income_tax: 'Income tax',
  roc: 'ROC',
  none: 'Other',
};

export type FilingFiguresFiled = 'filed' | 'not_filed';
export type FilingFiguresGroupBy = 'client' | 'month';

export interface FilingFiguresQuery {
  /** e.g. '2026-27'. */
  fy?: string;
  /** Period start from / to, 'YYYY-MM' (inclusive). */
  fromMonth?: string;
  toMonth?: string;
  stream?: 'gst' | 'tds' | 'income_tax' | 'roc';
  form?: FilingFigureForm;
  entityId?: string;
  officeCode?: string;
  filed?: FilingFiguresFiled;
}

export interface FilingFiguresRow {
  instanceId: string;
  engagementId: string;
  entityId: string;
  client: string;
  /** GSTIN / PAN / TAN / CIN the filing is for, when it has one. */
  registration: string | null;
  officeCode: string | null;
  stream: string | null;
  form: FilingFigureForm;
  formLabel: string;
  /** e.g. 'Oct 2026', 'Q2 2026-27', '2026-27'. */
  period: string;
  periodStart: string | null;
  /** For the link to the filing (workItemHref). */
  periodKey: string | null;
  section: string | null;
  financialYear: string | null;
  due: string;
  filedOn: string | null;
  reference: string | null;
  preparer: string | null;
  lateFeePaid: number | null;
  interestPaid: number | null;
  /** The figures as saved: the lodged record's, else the working copy's. */
  figures: Record<string, string | number | null>;
  /** Required figures still blank, or a filed return with no figures at all. */
  missing: string[];
}

export interface FilingFiguresSheet {
  form: FilingFigureForm;
  label: string;
  columns: FigureField[];
}

export interface FilingFiguresRegister {
  rows: FilingFiguresRow[];
  /** One entry per form present, with its figure columns in schema order. */
  sheets: FilingFiguresSheet[];
  /** Sum of each amount column, per form. */
  totals: Record<string, Record<string, number>>;
  total: number;
  /** True when more rows matched than were returned (narrow the filters). */
  truncated: boolean;
}

/** Most rows one screen or download carries. */
export const FILING_FIGURES_MAX_ROWS = 5000;
