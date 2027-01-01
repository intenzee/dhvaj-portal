import { saveOrShare } from './save-file';

/**
 * Client-side CSV export. Builds a CSV from headers + rows and triggers a save
 * via an object URL — no server round-trip, no new endpoint.
 */
export function downloadCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>,
): void {
  const escape = (v: string | number | null | undefined): string => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(escape).join(','), ...rows.map((r) => r.map(escape).join(','))];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  void saveOrShare(blob, filename.endsWith('.csv') ? filename : `${filename}.csv`);
}
