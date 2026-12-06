import type {
  FigureField,
  FilingFiguresGroupBy,
  FilingFiguresQuery,
  FilingFiguresRow,
} from '@hsdg/contracts';

/** The register's query string, leaving out blank filters. */
export function filingFiguresQs(q: FilingFiguresQuery): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** '2026-27' for a date in April 2026 … March 2027. */
export function fyOf(isoDate: string): string {
  const y = Number(isoDate.slice(0, 4));
  const m = Number(isoDate.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** The last few financial years, newest first, for the FY picker. */
export function recentFys(today: string, count = 4): string[] {
  const first = Number(fyOf(today).slice(0, 4));
  return Array.from({ length: count }, (_, i) => {
    const s = first - i;
    return `${s}-${String((s + 1) % 100).padStart(2, '0')}`;
  });
}

export interface FigureGroup {
  key: string;
  label: string;
  rows: FilingFiguresRow[];
  totals: Record<string, number>;
}

/** Rows grouped by client or by month, each group with its own amount totals. */
export function groupFigures(
  rows: FilingFiguresRow[],
  by: FilingFiguresGroupBy,
  columns: FigureField[],
): FigureGroup[] {
  const groups = new Map<string, FigureGroup>();
  for (const r of rows) {
    const key = by === 'client' ? r.entityId : (r.periodStart?.slice(0, 7) ?? r.period);
    const label = by === 'client' ? r.client : r.period;
    let g = groups.get(key);
    if (!g) {
      g = { key, label, rows: [], totals: {} };
      groups.set(key, g);
    }
    g.rows.push(r);
    for (const c of columns) {
      const v = r.figures[c.key];
      if (c.kind === 'amount' && typeof v === 'number') {
        g.totals[c.key] = Math.round(((g.totals[c.key] ?? 0) + v) * 100) / 100;
      }
    }
  }
  const out = [...groups.values()];
  return by === 'month' ? out.sort((a, b) => a.key.localeCompare(b.key)) : out;
}

/** An amount for the table: Indian grouping, two decimals, blank when unset. */
export function formatFigure(field: FigureField, v: unknown): string {
  if (v === undefined || v === null || v === '') return '';
  if (field.kind === 'amount' && typeof v === 'number') {
    return v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (field.kind === 'integer' && typeof v === 'number') return v.toLocaleString('en-IN');
  return String(v);
}
