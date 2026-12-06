import * as XLSX from 'xlsx';
import type { FilingFiguresRow } from '@hsdg/contracts';
import {
  filingFiguresWorkbook,
  missingFigures,
  periodLabel,
  sheetsAndTotals,
} from './filing-figures-register';

const row = (over: Partial<FilingFiguresRow>): FilingFiguresRow => ({
  instanceId: 'i',
  engagementId: 'e',
  entityId: 'c',
  client: 'Bharat Traders',
  registration: '19ABCDE1234F1Z5',
  officeCode: 'NORTH',
  stream: 'gst',
  form: 'gstr3b',
  formLabel: 'GSTR-3B',
  period: 'Sep 2026',
  periodStart: '2026-09-01',
  periodKey: '2026-09',
  section: 'summary',
  financialYear: '2026-27',
  due: '2026-10-20',
  filedOn: '2026-10-18',
  reference: 'AA190926000001',
  preparer: 'Article North',
  lateFeePaid: null,
  interestPaid: null,
  figures: {},
  missing: [],
  ...over,
});

describe('filing figures register (change list 10)', () => {
  it('labels a monthly period, a quarter and a year', () => {
    const base = {
      referenceMonth: null,
      periodStart: null,
      periodEnd: null,
      financialYear: '2026-27',
    };
    expect(periodLabel({ ...base, periodKey: '2026-09' })).toBe('Sep 2026');
    expect(
      periodLabel({ ...base, periodKey: 'Q2', periodStart: '2026-07-01', periodEnd: '2026-09-30' }),
    ).toBe('Jul 2026 – Sep 2026');
    expect(periodLabel({ ...base, periodKey: null })).toBe('2026-27');
  });

  it('flags required figures left blank, and a lodged return with none', () => {
    expect(missingFigures('gstr3b', { output_igst: 10 }, false)).toContain('Output tax — CGST');
    expect(missingFigures('gstr1', {}, true)).toEqual(['No figures entered']);
    expect(missingFigures('gstr1', {}, false)).toEqual([]);
    expect(missingFigures('gstr1', { taxable_value: 5 }, true)).toEqual([]);
    expect(missingFigures('none', {}, true)).toEqual([]);
  });

  it('totals every amount column per form, with lodged late fee and interest', () => {
    const rows = [
      row({ figures: { output_igst: 100.1, cash_igst: 50 }, lateFeePaid: 50 }),
      row({ figures: { output_igst: 0.2 }, interestPaid: 12.5 }),
      row({ form: 'gstr1', figures: { taxable_value: 1000 } }),
    ];
    const { sheets, totals } = sheetsAndTotals(rows);
    expect(sheets.map((s) => s.form)).toEqual(['gstr1', 'gstr3b']);
    expect(totals.gstr3b).toMatchObject({
      output_igst: 100.3,
      cash_igst: 50,
      __late_fee: 50,
      __interest: 12.5,
    });
    expect(totals.gstr1).toEqual({ taxable_value: 1000 });
  });

  it('writes a Summary sheet then one sheet per form, amounts as numbers', () => {
    const rows = [
      row({ figures: { output_igst: 100, cpin: 'x' } }),
      row({ form: 'tds', formLabel: '26Q', figures: { tax_deducted: 7 } }),
    ];
    const { sheets, totals } = sheetsAndTotals(rows);
    const buf = filingFiguresWorkbook(
      { rows, sheets, totals, total: 2, truncated: false },
      'fy=2026-27',
    );
    const wb = XLSX.read(buf, { type: 'buffer' });
    expect(wb.SheetNames).toEqual(['Summary', 'GSTR-3B', 'TDS returns']);
    const s3b = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['GSTR-3B']!, { header: 1 });
    const head = s3b[0] as string[];
    const col = head.indexOf('Output tax — IGST');
    expect(col).toBeGreaterThan(0);
    expect((s3b[1] as unknown[])[col]).toBe(100);
    expect(head[0]).toBe('Client');
    const summary = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets.Summary!, { header: 1 });
    expect(summary.some((r) => (r as unknown[]).includes('Tax deducted'))).toBe(true);
  });
});
