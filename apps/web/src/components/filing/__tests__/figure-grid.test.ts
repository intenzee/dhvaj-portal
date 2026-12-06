import { FIGURE_GRID, figureLabel } from '../figure-grid';

describe('figure boxes (change list 9)', () => {
  it('drop the group name the heading already shows', () => {
    expect(figureLabel('Output tax — IGST', 'Output tax')).toBe('IGST');
    expect(figureLabel('Output tax — SGST / UTGST', 'Output tax')).toBe('SGST / UTGST');
    expect(figureLabel('ITC used - CGST', 'ITC used')).toBe('CGST');
  });

  it('leave other labels alone', () => {
    expect(figureLabel('Interest', '')).toBe('Interest');
    expect(figureLabel('Late fee', 'Output tax')).toBe('Late fee');
    expect(figureLabel('Output tax', 'Output tax')).toBe('Output tax');
  });

  it('fill each row with as many boxes as fit, lined up at the bottom', () => {
    expect(FIGURE_GRID).toContain('repeat(auto-fill,minmax(');
    expect(FIGURE_GRID).toContain('items-end');
  });
});
