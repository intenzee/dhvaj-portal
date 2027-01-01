import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  ALERT_PUSH_KIND,
  NOTIFICATION_TYPE,
  SIGN_IN_REQUEST_MINUTES,
  workItemHref,
  type AlertPushKind,
  type NotificationType,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import { PushService, type ReminderPush } from '../live/push.service';
import type { NotificationEvent } from './notifications.types';

const { workAssigned, approvalWaiting } = ALERT_PUSH_KIND;

/**
 * The notifications that also reach a phone: work someone gave you, and what
 * waits for your decision — with the page that lists them, for one without a
 * page of its own and for several together. Every other type stays in the bell.
 */
export const PHONE_ALERTS: Partial<
  Record<NotificationType, { kind: AlertPushKind; list: string }>
> = {
  [NOTIFICATION_TYPE.taskAssigned]: { kind: workAssigned, list: '/my-work' },
  [NOTIFICATION_TYPE.workSetAssigned]: { kind: workAssigned, list: '/my-work' },
  [NOTIFICATION_TYPE.teamChanged]: { kind: workAssigned, list: '/engagements' },
  [NOTIFICATION_TYPE.epChanged]: { kind: workAssigned, list: '/engagements' },
  [NOTIFICATION_TYPE.noticeReceived]: { kind: workAssigned, list: '/notices' },
  [NOTIFICATION_TYPE.taskReviewRequested]: { kind: approvalWaiting, list: '/reviews' },
  [NOTIFICATION_TYPE.epSignoffPending]: { kind: approvalWaiting, list: '/reviews' },
  [NOTIFICATION_TYPE.leaveRequested]: {
    kind: approvalWaiting,
    list: '/attendance/team?tab=leave',
  },
  [NOTIFICATION_TYPE.timesheetToApprove]: { kind: approvalWaiting, list: '/attendance/approvals' },
  [NOTIFICATION_TYPE.timesheetReopenRequested]: {
    kind: approvalWaiting,
    list: '/attendance/approvals?tab=reopen',
  },
  [NOTIFICATION_TYPE.timeAdjustmentPending]: { kind: approvalWaiting, list: '/notifications' },
  // The prompt to approve it is on every page.
  [NOTIFICATION_TYPE.signInRequest]: { kind: approvalWaiting, list: '/notifications' },
};

/** One person's alert for a notification; null when its type stays in the bell. Pure — tested. */
export function phoneAlert(event: NotificationEvent, employeeId: string): ReminderPush | null {
  const to = PHONE_ALERTS[event.type];
  if (!to) return null;
  const signIn = event.type === NOTIFICATION_TYPE.signInRequest;
  return {
    employeeId,
    type: event.type,
    kind: to.kind,
    key: event.objectId ?? event.dedupKey ?? event.type,
    title: event.title,
    body: event.body ?? '',
    url: event.link
      ? workItemHref(event.link)
      : event.objectType === 'work_set' && event.objectId
        ? `/work-sets/${event.objectId}`
        : to.list,
    // Someone is waiting at the sign-in page, and only for so long.
    ...(signIn ? { urgent: true, ttl: SIGN_IN_REQUEST_MINUTES * 60 } : {}),
  };
}

/** Several alerts of one type for one person as one. Pure — tested. */
export function groupAlerts(items: readonly ReminderPush[]): ReminderPush {
  const first = items[0]!;
  if (items.length === 1) return first;
  const more = items.length - 3;
  return {
    ...first,
    title:
      first.kind === workAssigned
        ? `${items.length} items were assigned to you`
        : `${items.length} approvals are waiting for you`,
    body: [
      ...items.slice(0, 3).map((i) => i.title),
      ...(more > 0 ? [`and ${more} more`] : []),
    ].join('\n'),
    url: PHONE_ALERTS[first.type!]!.list,
  };
}

/**
 * In-app notifications on people's phones. A bulk change commits engagement by
 * engagement (or arrives as several requests), so alerts wait until a person
 * has had no more of the same type for a moment, then go as one. Waiting ones
 * are lost if the API stops in between; the bell has them.
 */
@Injectable()
export class PhoneAlertsService implements OnModuleDestroy {
  /** Per person and type: its alerts by key, and when the last one came. */
  private readonly waiting = new Map<string, { items: Map<string, ReminderPush>; at: number }>();
  private timer: NodeJS.Timeout | null = null;
  /** How long a person's alerts must be quiet before they go (shortened in tests). */
  quietMs = 3_000;

  constructor(
    private readonly db: DatabaseService,
    private readonly push: PushService,
  ) {}

  onModuleDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  /** Alert the people a notification was just created for, once `client` has committed. */
  afterCommit(client: PoolClient, event: NotificationEvent, employeeIds: readonly string[]): void {
    if (!this.push.enabled) return;
    const alerts = employeeIds
      .filter((id) => !event.phoneTo || event.phoneTo.includes(id))
      .flatMap((id) => phoneAlert(event, id) ?? []);
    if (alerts.length === 0) return;
    this.db.afterCommit(client, () => {
      if (alerts[0]!.urgent) void this.push.remind(alerts);
      else alerts.forEach((a) => this.add(a));
    });
  }

  private add(alert: ReminderPush): void {
    const who = `${alert.employeeId}:${alert.type}`;
    const group = this.waiting.get(who) ?? { items: new Map<string, ReminderPush>(), at: 0 };
    group.items.set(alert.key, alert);
    group.at = Date.now();
    this.waiting.set(who, group);
    this.arm();
  }

  private arm(): void {
    if (this.timer || this.waiting.size === 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.sendQuiet();
      this.arm();
    }, this.quietMs);
    this.timer.unref();
  }

  private sendQuiet(): void {
    const due: ReminderPush[] = [];
    for (const [who, group] of this.waiting) {
      if (Date.now() - group.at < this.quietMs) continue;
      this.waiting.delete(who);
      due.push(groupAlerts([...group.items.values()]));
    }
    void this.push.remind(due);
  }
}
