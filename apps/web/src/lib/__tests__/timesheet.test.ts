import type { ActivityCode } from '@hsdg/contracts';
import {
  activitiesFor,
  cellShown,
  filterQuery,
  hrs,
  lineTitle,
  monthRange,
  weekDays,
} from '../timesheet';

describe('timesheet helpers', () => {
  it('hours', () => {
    expect(hrs(450)).toBe('7.5h');
    expect(hrs(0)).toBe('—');
    expect(hrs(null)).toBe('—');
  });

  it('the week from its Monday', () => {
    expect(weekDays('2026-11-23')).toEqual([
      '2026-11-23',
      '2026-11-24',
      '2026-11-25',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
    ]);
  });

  it('activities that fit the line, in order, active only', () => {
    const a = (
      code: string,
      appliesTo: ActivityCode['appliesTo'],
      sortOrder: number,
      active = true,
    ): ActivityCode => ({
      code,
      name: code,
      billingDefault: 'follow',
      appliesTo,
      sortOrder,
      active,
    });
    const all = [
      a('training', 'one_time', 2),
      a('fieldwork', 'engagement', 1),
      a('review', 'both', 0),
      a('old', 'both', 0, false),
    ];
    expect(activitiesFor(all, 'engagement').map((x) => x.code)).toEqual(['review', 'fieldwork']);
    expect(activitiesFor(all, 'one_time').map((x) => x.code)).toEqual(['review', 'training']);
  });

  it('line titles', () => {
    expect(
      lineTitle({
        kind: 'engagement',
        clientName: 'Bharat Traders',
        engagementCode: 'ENG-1',
        taskTitle: 'Vouching',
        oneTimeTitle: null,
      }),
    ).toBe('Bharat Traders · ENG-1 · Vouching');
    expect(
      lineTitle({
        kind: 'one_time',
        clientName: null,
        engagementCode: null,
        taskTitle: null,
        oneTimeTitle: 'Ind AS session',
      }),
    ).toBe('Ind AS session');
  });

  it('filters leave out the empty ones', () => {
    expect(
      filterQuery({ from: '2026-11-01', to: '2026-11-30', officeId: '', employeeId: undefined }),
    ).toBe('from=2026-11-01&to=2026-11-30');
  });

  it('cells by kind', () => {
    expect(cellShown(0.756, 'percent')).toBe('75.6%');
    expect(cellShown(7.5, 'hours')).toBe('7.5h');
    expect(cellShown(125000, 'money')).toBe('₹1,25,000');
    expect(cellShown(null, 'text')).toBe('—');
    expect(cellShown('A', 'status')).toBe('A');
  });

  it('month ranges', () => {
    expect(monthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(monthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(monthRange('2026-11')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });
});
