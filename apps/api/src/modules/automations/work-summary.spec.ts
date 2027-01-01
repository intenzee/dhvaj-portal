import type { TodayItem, TodayView } from '@hsdg/contracts';
import { workSummaryText } from './work-summary.service';

describe('workSummaryText', () => {
  const view = (dueToday: number, overdue: number): TodayView => {
    const items = (n: number, what: string) =>
      Array.from(
        { length: n },
        (_, i) => ({ title: `${what} ${i + 1}`, entityName: 'Sharma Traders' }) as TodayItem,
      );
    return {
      today: '2026-12-31',
      groups: [
        { group: 'overdue', items: items(overdue, 'Late'), total: overdue },
        { group: 'due_today', items: items(dueToday, 'Today'), total: dueToday },
        { group: 'prepare', items: items(4, 'Later'), total: 4 },
      ],
    };
  };

  it('counts as the Today screen does, naming the first three', () => {
    expect(workSummaryText(view(2, 2))).toEqual({
      title: '2 due today, 2 overdue',
      body: 'Today 1 · Sharma Traders\nToday 2 · Sharma Traders\nLate 1 · Sharma Traders',
    });
    expect(workSummaryText(view(0, 1))!.title).toBe('1 overdue');
    expect(workSummaryText(view(3, 0))!.title).toBe('3 due today');
  });

  it('says nothing with nothing due', () => {
    expect(workSummaryText(view(0, 0))).toBeNull();
  });
});
