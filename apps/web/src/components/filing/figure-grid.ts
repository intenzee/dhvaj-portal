/**
 * Change list 9: figure boxes take the space their panel actually has — as many
 * per row as fit at a fixed minimum width — and sit on one line whatever their
 * label's length (labels wrap upward; the inputs line up at the bottom).
 */
export const FIGURE_GRID =
  'grid items-end gap-x-3 gap-y-2 grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))]';

/** A figure's label without its group's name ("Output tax — IGST" under "Output tax" → "IGST"). Pure — tested. */
export function figureLabel(label: string, group: string): string {
  if (!group) return label;
  for (const sep of [' — ', ' – ', ' - ', ': ']) {
    const prefix = `${group}${sep}`;
    if (label.toLowerCase().startsWith(prefix.toLowerCase()) && label.length > prefix.length) {
      return label.slice(prefix.length);
    }
  }
  return label;
}
