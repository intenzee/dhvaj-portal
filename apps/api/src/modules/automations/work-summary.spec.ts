import { PERMISSION, type TodayItem, type TodayView } from '@hsdg/contracts';
import type { FeatureFlagsService } from '../../common/feature-flags/feature-flags.service';
import type { DatabaseService } from '../../database/database.service';
import type { IdentityService } from '../identity/identity.service';
import type { PushService, ReminderPush } from '../live/push.service';
import type { WorkTodayService } from '../tasks/work-today.service';
import { WorkSummaryService, workSummaryText } from './work-summary.service';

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

describe('WorkSummaryService.run', () => {
  const asked = jest.fn();
  const sent: ReminderPush[] = [];
  const service = new WorkSummaryService(
    {
      withRlsContext: (_ctx: unknown, run: (c: unknown) => unknown) => {
        asked();
        return run({ query: () => Promise.resolve({ rows: [{ email: 's@dhvaj.in' }] }) });
      },
    } as unknown as DatabaseService,
    { isOnFor: () => true } as unknown as FeatureFlagsService,
    {
      loadPrincipalByEmail: () =>
        Promise.resolve({
          userId: 'u1',
          employeeId: 'e1',
          officeId: 'o1',
          officeCode: 'NORTH',
          roles: ['senior'],
          permissions: [PERMISSION.engagementRead],
        }),
    } as unknown as IdentityService,
    {
      today: () =>
        Promise.resolve({
          today: '2026-12-31',
          groups: [{ group: 'due_today', items: [], total: 1 }],
        }),
    } as unknown as WorkTodayService,
    {
      enabled: true,
      remind: (items: ReminderPush[]) => {
        sent.push(...items);
        return Promise.resolve(items.length);
      },
    } as unknown as PushService,
  );
  const at = (ist: string) => service.run(new Date(`2026-12-31T${ist}+05:30`));

  beforeEach(() => {
    asked.mockClear();
    sent.length = 0;
  });

  it.each(['09:30:00', '12:00:00'])('sends at %s, as a type people can switch off', async (ist) => {
    expect(await at(ist)).toBe(1);
    expect(sent).toEqual([
      expect.objectContaining({
        employeeId: 'e1',
        type: 'work_summary',
        kind: 'work.summary',
        key: 'work-summary-2026-12-31',
      }),
    ]);
  });

  it.each(['09:29:59', '12:01:00', '21:00:00'])(
    'at %s sends nothing and does not ask for the day’s people',
    async (ist) => {
      expect(await at(ist)).toBe(0);
      expect(asked).not.toHaveBeenCalled();
      expect(sent).toEqual([]);
    },
  );
});
