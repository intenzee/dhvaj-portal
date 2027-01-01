import type { PoolClient } from 'pg';
import { NOTIFICATION_TYPE, type NotificationType } from '@hsdg/contracts';
import type { DatabaseService } from '../../database/database.service';
import type { PushService, ReminderPush } from '../live/push.service';
import type { NotificationEvent } from './notifications.types';
import { PhoneAlertsService, groupAlerts, phoneAlert } from './phone-alerts.service';

const event = (type: NotificationType, over: Partial<NotificationEvent> = {}) =>
  ({
    type,
    recipientEmployeeIds: [],
    title: 'Title',
    objectType: 'task',
    objectId: 't1',
    ...over,
  }) as NotificationEvent;

describe('phoneAlert', () => {
  it('work given to you opens the work itself', () => {
    const link = { engagementId: 'g1', engagementKind: 'compliance' as const, taskId: 't1' };
    expect(phoneAlert(event(NOTIFICATION_TYPE.taskAssigned, { link }), 'e1')).toEqual({
      employeeId: 'e1',
      type: 'task_assigned',
      kind: 'work.assigned',
      key: 't1',
      title: 'Title',
      body: '',
      url: '/engagements/g1?tab=services&task=t1',
    });
    const set = { objectType: 'work_set', objectId: 's1', link: null };
    expect(phoneAlert(event(NOTIFICATION_TYPE.workSetAssigned, set), 'e1')!.url).toBe(
      '/work-sets/s1',
    );
  });

  it('an approval without a page of its own opens where it is decided', () => {
    for (const [type, url] of [
      [NOTIFICATION_TYPE.leaveRequested, '/attendance/team?tab=leave'],
      [NOTIFICATION_TYPE.timesheetToApprove, '/attendance/approvals'],
      [NOTIFICATION_TYPE.timesheetReopenRequested, '/attendance/approvals?tab=reopen'],
    ] as const) {
      expect(phoneAlert(event(type, { link: null }), 'e1')).toMatchObject({
        kind: 'approval.waiting',
        url,
      });
    }
  });

  it('a sign-in request is urgent, and not delivered once it has run out', () => {
    expect(phoneAlert(event(NOTIFICATION_TYPE.signInRequest), 'e1')).toMatchObject({
      kind: 'approval.waiting',
      urgent: true,
      ttl: 600,
    });
  });

  it('everything else stays in the bell', () => {
    for (const type of [
      NOTIFICATION_TYPE.quickTaskAssigned, // pushed by quick tasks themselves
      NOTIFICATION_TYPE.statutoryDeadlineOverdue, // in the morning summary
      NOTIFICATION_TYPE.daySummary,
      NOTIFICATION_TYPE.leaveDecided,
    ])
      expect(phoneAlert(event(type), 'e1')).toBeNull();
  });
});

describe('groupAlerts', () => {
  const many = (type: NotificationType, n: number): ReminderPush[] =>
    Array.from({ length: n }, (_, i) =>
      phoneAlert(event(type, { title: `T${i + 1}`, objectId: `o${i + 1}` }), 'e1')!,
    );

  it('leaves one as it is, and makes several one', () => {
    const [one] = many(NOTIFICATION_TYPE.taskAssigned, 1);
    expect(groupAlerts([one!])).toBe(one);
    expect(groupAlerts(many(NOTIFICATION_TYPE.taskAssigned, 12))).toMatchObject({
      title: '12 items were assigned to you',
      body: 'T1\nT2\nT3\nand 9 more',
      url: '/my-work',
    });
    expect(groupAlerts(many(NOTIFICATION_TYPE.taskReviewRequested, 2))).toMatchObject({
      title: '2 approvals are waiting for you',
      body: 'T1\nT2',
      url: '/reviews',
    });
  });
});

describe('PhoneAlertsService', () => {
  const client = {} as PoolClient;
  let commits: (() => void)[];
  let sent: ReminderPush[][];
  let service: PhoneAlertsService;

  const make = (enabled = true) => {
    commits = [];
    sent = [];
    service = new PhoneAlertsService(
      {
        afterCommit: (_c: PoolClient, then: () => void) => commits.push(then),
      } as unknown as DatabaseService,
      {
        enabled,
        remind: (items: ReminderPush[]) => {
          if (items.length) sent.push(items);
          return Promise.resolve(items.length);
        },
      } as unknown as PushService,
    );
  };
  const commit = () => commits.splice(0).forEach((c) => c());

  beforeEach(() => {
    jest.useFakeTimers();
    make();
  });
  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
  });

  it('sends nothing until the write commits, then once it has been quiet', () => {
    service.afterCommit(client, event(NOTIFICATION_TYPE.taskAssigned), ['e1']);
    jest.advanceTimersByTime(60_000);
    expect(sent).toEqual([]);
    commit();
    expect(sent).toEqual([]);
    jest.advanceTimersByTime(6_000);
    expect(sent).toHaveLength(1);
    jest.advanceTimersByTime(60_000);
    expect(sent).toHaveLength(1);
  });

  it('a bulk change committed piece by piece is one alert a person, in one batch', () => {
    for (let i = 0; i < 12; i++) {
      const e = event(NOTIFICATION_TYPE.teamChanged, { objectId: `g${i}` });
      service.afterCommit(client, e, i < 2 ? ['e1', 'e2'] : ['e1']);
      commit();
      jest.advanceTimersByTime(1_000);
    }
    jest.advanceTimersByTime(10_000);
    expect(sent.flat().filter((a) => a.employeeId === 'e1')).toEqual([
      expect.objectContaining({ title: '12 items were assigned to you', url: '/engagements' }),
    ]);
    expect(sent.flat().filter((a) => a.employeeId === 'e2')).toHaveLength(1);
  });

  it('leaves out who was given nothing (taken off a team)', () => {
    service.afterCommit(client, event(NOTIFICATION_TYPE.epChanged, { phoneTo: ['new'] }), [
      'new',
      'old',
    ]);
    service.afterCommit(client, event(NOTIFICATION_TYPE.teamChanged, { phoneTo: [] }), ['old']);
    commit();
    jest.advanceTimersByTime(10_000);
    expect(sent.flat().map((a) => a.employeeId)).toEqual(['new']);
  });

  it('a sign-in request does not wait', () => {
    service.afterCommit(client, event(NOTIFICATION_TYPE.signInRequest), ['a1', 'a2']);
    commit();
    expect(sent.flat().map((a) => a.employeeId)).toEqual(['a1', 'a2']);
  });

  it('does nothing with push off', () => {
    make(false);
    service.afterCommit(client, event(NOTIFICATION_TYPE.taskAssigned), ['e1']);
    expect(commits).toEqual([]);
  });
});
