import type { WorkItemRef } from './work-links';

/**
 * Notification vocabulary (Phase 11) shared by the API and web.
 *
 * A notification is addressed to one recipient user and carries a typed event
 * plus optional engagement/object context for deep-linking. Delivery is
 * channel-abstracted: the in-app "portal" channel is the persisted row itself;
 * email/Teams are pluggable external channels.
 */

/** The material events the firm is notified about (§11 initial set). */
export const NOTIFICATION_TYPE = {
  taskAssigned: 'task_assigned',
  reviewPending: 'review_pending',
  epSignoffPending: 'ep_signoff_pending',
  internalSlaApproaching: 'internal_sla_approaching',
  internalSlaOverdue: 'internal_sla_overdue',
  statutoryDeadlineApproaching: 'statutory_deadline_approaching',
  statutoryDeadlineOverdue: 'statutory_deadline_overdue',
  /** §24 Due Today — an obligation whose operative date is today (owner/reviewer). */
  complianceDueToday: 'compliance_due_today',
  /** §24 Review overdue — a manager/EP review deadline LAYER has passed (reviewer + escalation). */
  deadlineLayerOverdue: 'deadline_layer_overdue',
  /** §24 Client-commitment overdue — a CLIENT_COMMITTED obligation has passed (owner/manager). */
  clientCommitmentOverdue: 'client_commitment_overdue',
  /** §24 PBC overdue — a client dependency past its escalation date (client + owner). */
  clientDependencyOverdue: 'client_dependency_overdue',
  clientDependencyReminder: 'client_dependency_reminder',
  engagementReopened: 'engagement_reopened',
  epChanged: 'ep_changed',
  highRiskException: 'high_risk_exception',
  /** A document was uploaded — notifies the reviewer; powers the "to review" inbox. */
  documentUploaded: 'document_uploaded',
  /** 02.8 §17 — an approved Audit Framework was reopened (Engagement Manager / Partner). */
  frameworkReopened: 'framework_reopened',
  /** 02.8 §17 — downstream work was created, invalidated or needs reassessment (owners). */
  frameworkWorkImpacted: 'framework_work_impacted',
  /** 03.1 §19 — a new Enhanced / Immediate signal entered the register (Engagement Manager). */
  planningSignalAlert: 'planning_signal_alert',
  /** 03.1 §10/§20 — an Immediate Partner Attention item was surfaced / challenged / answered. */
  planningPartnerAttention: 'planning_partner_attention',
  /** 03.1 §19 — approved planning strategy reopened for a controlled revision. */
  planningStrategyReopened: 'planning_strategy_reopened',
  /** 03.2 §21 — a completed 03.2 needs reassessment after its analytics moved (Engagement Manager). */
  planningUnderstandingReassessment: 'planning_understanding_reassessment',
  /** 03.2 §23 — the Engagement Partner commented on / challenged 03.2, or the Manager answered. */
  planningUnderstandingChallenge: 'planning_understanding_challenge',
  /** 03.3 §20/§23 — a completed 03.3 needs reassessment (03.2 figures moved / EP required it). */
  planningMaterialityReassessment: 'planning_materiality_reassessment',
  /** 03.3 §23 — the Engagement Partner commented on / challenged 03.3, or the Manager answered. */
  planningMaterialityChallenge: 'planning_materiality_challenge',
  /** 03.5 §27 — the EP commented / challenged / requested reassessment, or an area was requested. */
  planningAreasReview: 'planning_areas_review',
  /** 03.5 §25 — a completed 03.5 became Update Required (Engagement Manager). */
  planningAreasUpdateRequired: 'planning_areas_update_required',
  /** 03.4 §24/§27 — a completed 03.4 needs reassessment (materiality revision / Section 05 / 03.1). */
  planningScopeReassessment: 'planning_scope_reassessment',
  /** 03.4 §26 — the Engagement Partner challenged / requested on 03.4, or the Manager answered. */
  planningScopePartnerAction: 'planning_scope_partner_action',
  /** Change 3 — a task was sent for review (reviewer). */
  taskReviewRequested: 'task_review_requested',
  /** Change 3 — the reviewer returned a task with points (assignee). */
  taskReturned: 'task_returned',
  /** Change 5 — a filing was lodged with its ARN (engagement manager). */
  filingLodged: 'filing_lodged',
  /** Change 3 — a time adjustment over 30 minutes awaits approval (leads). */
  timeAdjustmentPending: 'time_adjustment_pending',
  /** PS-102 — a notice was recorded (owner and reviewer). */
  noticeReceived: 'notice_received',
  /** PS-102 — a notice's internal reply date is 7, 3 or 1 days away (owner and reviewer). */
  noticeReplyDue: 'notice_reply_due',
  /** PS-102 — a hearing on a notice is 2 days away (owner and reviewer). */
  noticeHearingDue: 'notice_hearing_due',
  /** PS-205: a write-off or credit note waits for a partner's decision. */
  writeOffPending: 'write_off_pending',
  /** PS-203: an issued invoice went past its due date unpaid. */
  invoiceOverdue: 'invoice_overdue',
  /** HR started someone's exit — reassign their engagements and open tasks (partners). */
  employeeExitReassign: 'employee_exit_reassign',
  /** Added to or taken off an engagement's team, or made / unmade its Manager. */
  teamChanged: 'team_changed',
  /** Phase 2, C-3/C-4: someone gave you a set of tasks (one per set, not per task). */
  workSetAssigned: 'work_set_assigned',
  /** C-5 — whoever holds a task asked the person who gave it (Ask on My Work). */
  taskQuestion: 'task_question',
  /** A quick task (New → New task) was given to you. */
  quickTaskAssigned: 'quick_task_assigned',
  /** The other person on a quick task answered (Received / Doing / Done / a message). */
  quickTaskReply: 'quick_task_reply',
  /** Your monthly partner pack (PS-303) is ready to download. */
  partnerPackReady: 'partner_pack_ready',
  /** PS-304: a signed report still has no UDIN and its window ends in 7 days (signing partner). */
  udinWindowClosing: 'udin_window_closing',
  dscExpiring: 'dsc_expiring',
  dscOverdueReturn: 'dsc_overdue_return',
  /** Someone who reports to you (or anyone, for HR) asked for leave. */
  leaveRequested: 'leave_requested',
  /** Your leave was approved or rejected. */
  leaveDecided: 'leave_decided',
  /** Timesheet: a day still to fill or submit (yours, or your team's in a digest). */
  timesheetReminder: 'timesheet_reminder',
  /** Timesheet lines waiting for your approval. */
  timesheetToApprove: 'timesheet_to_approve',
  /** A timesheet line of yours came back with a comment. */
  timesheetReturned: 'timesheet_returned',
  /** Someone asked to reopen a locked or old day. */
  timesheetReopenRequested: 'timesheet_reopen_requested',
  /** Your reopen request was decided. */
  timesheetReopenDecided: 'timesheet_reopen_decided',
  /** An engagement or task you lead crossed its budget warning or its budget. */
  timesheetBudgetAlert: 'timesheet_budget_alert',
  /** Someone not on the team logged time on your engagement. */
  timesheetUnplannedMember: 'timesheet_unplanned_member',
  /** Who in your team (or branch) has not filed last week. */
  timesheetTeamDigest: 'timesheet_team_digest',
  /** AU-01: a filing past its due date with no filing record — filed? record it. */
  filingUnrecorded: 'filing_unrecorded',
  /** AU-02: a filing was recorded as filed after its due date. */
  filingLate: 'filing_late',
  /** AU-05: a filing due soon still lacks data, a preparer or a start. */
  filingNotReady: 'filing_not_ready',
  /** AU-03: who did what today, for the MP and partners (with the 6:30 reminder). */
  daySummary: 'day_summary',
  /** AU-09: the week in short, Monday morning, for the MP and partners. */
  weekSummary: 'week_summary',
  clientFollowUp: 'client_follow_up',
  kycExpiring: 'kyc_expiring',
  letterExpiring: 'engagement_letter_expiring',
  leaveHandover: 'leave_handover',
  /** Someone asks to sign in by approval (every administrator but themselves). */
  signInRequest: 'sign_in_request',
  /** Phone only (never a notifications row): someone wrote to you in Chat. */
  chatMessage: 'chat_message',
  /** Phone only (never a notifications row): the morning's due today and overdue. */
  workSummary: 'work_summary',
} as const;
export type NotificationType = (typeof NOTIFICATION_TYPE)[keyof typeof NOTIFICATION_TYPE];
export const NOTIFICATION_TYPES: NotificationType[] = Object.values(NOTIFICATION_TYPE);

/** Per-recipient read state. */
export const NOTIFICATION_STATUS = {
  unread: 'unread',
  read: 'read',
  dismissed: 'dismissed',
} as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUS)[keyof typeof NOTIFICATION_STATUS];
export const NOTIFICATION_STATUSES: NotificationStatus[] = Object.values(NOTIFICATION_STATUS);

/** Delivery channels. `portal` is always on; the rest are opt-in and pluggable. */
export const NOTIFICATION_CHANNEL = {
  portal: 'portal',
  email: 'email',
  teams: 'teams',
} as const;
export type NotificationChannelName =
  (typeof NOTIFICATION_CHANNEL)[keyof typeof NOTIFICATION_CHANNEL];
export const NOTIFICATION_CHANNELS: NotificationChannelName[] = Object.values(NOTIFICATION_CHANNEL);

// ── Staff Workflow WF-305 · Fewer, actionable notifications ─────────────────

/**
 * Actionable: the recipient must do something (review, sign off, chase, file),
 * and it clears itself once that is done. Informational: worth knowing, nothing
 * to do — it goes to the daily digest unless the user asks for it in the bell.
 * Phone: an alert on the person's phone only, with nothing in the bell or the
 * digest — on unless they switch it off.
 */
export const NOTIFICATION_KIND = {
  actionable: 'actionable',
  informational: 'informational',
  phone: 'phone',
} as const;
export type NotificationKind = (typeof NOTIFICATION_KIND)[keyof typeof NOTIFICATION_KIND];

const A = NOTIFICATION_KIND.actionable;
const I = NOTIFICATION_KIND.informational;
const P = NOTIFICATION_KIND.phone;

/** Every type, classified. A Record, so a new type will not compile until it is. */
export const NOTIFICATION_TYPE_KIND: Record<NotificationType, NotificationKind> = {
  task_assigned: A,
  review_pending: A,
  ep_signoff_pending: A,
  internal_sla_approaching: I,
  internal_sla_overdue: A,
  statutory_deadline_approaching: I,
  statutory_deadline_overdue: A,
  compliance_due_today: A,
  deadline_layer_overdue: A,
  client_commitment_overdue: A,
  client_dependency_overdue: A,
  client_dependency_reminder: I,
  engagement_reopened: I,
  ep_changed: I,
  high_risk_exception: A,
  document_uploaded: A,
  framework_reopened: I,
  framework_work_impacted: A,
  planning_signal_alert: I,
  planning_partner_attention: A,
  planning_strategy_reopened: I,
  planning_understanding_reassessment: A,
  planning_understanding_challenge: A,
  planning_materiality_reassessment: A,
  planning_materiality_challenge: A,
  planning_areas_review: A,
  planning_areas_update_required: A,
  planning_scope_reassessment: A,
  planning_scope_partner_action: A,
  task_review_requested: A,
  task_returned: A,
  filing_lodged: I,
  time_adjustment_pending: A,
  notice_received: A,
  notice_reply_due: A,
  notice_hearing_due: A,
  write_off_pending: A,
  invoice_overdue: A,
  employee_exit_reassign: A,
  team_changed: I,
  work_set_assigned: A,
  task_question: A,
  quick_task_assigned: A,
  quick_task_reply: A,
  partner_pack_ready: A,
  udin_window_closing: A,
  dsc_expiring: A,
  dsc_overdue_return: A,
  leave_requested: A,
  leave_decided: I,
  timesheet_reminder: A,
  timesheet_to_approve: A,
  timesheet_returned: A,
  timesheet_reopen_requested: A,
  timesheet_reopen_decided: I,
  timesheet_budget_alert: A,
  timesheet_unplanned_member: I,
  timesheet_team_digest: A,
  filing_unrecorded: A,
  filing_late: A,
  filing_not_ready: A,
  day_summary: A,
  week_summary: A,
  client_follow_up: A,
  kyc_expiring: A,
  engagement_letter_expiring: A,
  leave_handover: A,
  sign_in_request: A,
  chat_message: P,
  work_summary: P,
};

export function notificationKind(type: NotificationType): NotificationKind {
  return NOTIFICATION_TYPE_KIND[type] ?? A;
}

/** Plain names for the profile's per-type settings and the digest's headings. */
export const NOTIFICATION_TYPE_LABEL: Record<NotificationType, string> = {
  task_assigned: 'Task assigned to you',
  review_pending: 'Review pending',
  ep_signoff_pending: 'Sign-off pending',
  internal_sla_approaching: 'Internal due date coming up',
  internal_sla_overdue: 'Internal due date passed',
  statutory_deadline_approaching: 'Statutory due date coming up',
  statutory_deadline_overdue: 'Statutory due date passed',
  compliance_due_today: 'Due today',
  deadline_layer_overdue: 'Review overdue',
  client_commitment_overdue: 'Client commitment overdue',
  client_dependency_overdue: 'Client request overdue',
  client_dependency_reminder: 'Client reminder sent',
  engagement_reopened: 'Engagement reopened',
  ep_changed: 'Engagement partner changed',
  high_risk_exception: 'High-risk exception',
  document_uploaded: 'Document to review',
  framework_reopened: 'Audit framework reopened',
  framework_work_impacted: 'Audit work affected',
  planning_signal_alert: 'Planning signal',
  planning_partner_attention: 'Partner attention',
  planning_strategy_reopened: 'Planning strategy reopened',
  planning_understanding_reassessment: 'Understanding needs reassessment',
  planning_understanding_challenge: 'Understanding challenged',
  planning_materiality_reassessment: 'Materiality needs reassessment',
  planning_materiality_challenge: 'Materiality challenged',
  planning_areas_review: 'Audit areas review',
  planning_areas_update_required: 'Audit areas need updating',
  planning_scope_reassessment: 'Scope needs reassessment',
  planning_scope_partner_action: 'Scope partner action',
  task_review_requested: 'Review requested',
  task_returned: 'Returned with review points',
  filing_lodged: 'Filing lodged',
  time_adjustment_pending: 'Time correction to approve',
  notice_received: 'Notice received',
  notice_reply_due: 'Notice reply due',
  notice_hearing_due: 'Notice hearing coming up',
  write_off_pending: 'Write-off or credit note to approve',
  invoice_overdue: 'Invoice overdue',
  employee_exit_reassign: 'Someone is leaving — reassign their work',
  team_changed: 'Engagement team changed',
  work_set_assigned: 'Work given to you',
  task_question: 'Question on a task you gave',
  quick_task_assigned: 'Quick task given to you',
  quick_task_reply: 'Reply on a quick task',
  partner_pack_ready: 'Monthly partner pack',
  udin_window_closing: 'UDIN still to generate',
  dsc_expiring: 'DSC expiring',
  dsc_overdue_return: 'DSC not back',
  leave_requested: 'Leave to approve',
  leave_decided: 'Your leave',
  timesheet_reminder: 'Timesheet to fill',
  timesheet_to_approve: 'Timesheet lines to approve',
  timesheet_returned: 'Timesheet line returned',
  timesheet_reopen_requested: 'Timesheet reopen to decide',
  timesheet_reopen_decided: 'Your timesheet reopen',
  timesheet_budget_alert: 'Budget alert',
  timesheet_unplanned_member: 'Unplanned time on your engagement',
  timesheet_team_digest: 'Team timesheets not filed',
  filing_unrecorded: 'Filing to record',
  filing_late: 'Filing recorded late',
  filing_not_ready: 'Filing not ready',
  day_summary: 'Who did what today',
  week_summary: 'The week in short',
  client_follow_up: 'Client follow-up',
  kyc_expiring: 'KYC expiring',
  engagement_letter_expiring: 'Engagement letter expiring',
  leave_handover: 'Work to move for leave',
  sign_in_request: 'Sign-in to approve',
  chat_message: 'Chat messages',
  work_summary: 'Morning summary of your work',
};

/** Where a type reaches the user. Actionable types always reach the bell. */
export const NOTIFICATION_DELIVERY = {
  bell: 'bell',
  digest: 'digest',
  phone: 'phone',
  off: 'off',
} as const;
export type NotificationDelivery =
  (typeof NOTIFICATION_DELIVERY)[keyof typeof NOTIFICATION_DELIVERY];
export const NOTIFICATION_DELIVERIES: NotificationDelivery[] = Object.values(NOTIFICATION_DELIVERY);

/**
 * Where a type actually goes for a user: an actionable type always to the bell;
 * an informational one where they chose, the digest by default; a phone-only
 * one to the phone unless they switched it off.
 */
export function notificationDelivery(
  type: NotificationType,
  chosen?: NotificationDelivery | null,
): NotificationDelivery {
  const kind = notificationKind(type);
  if (kind === NOTIFICATION_KIND.actionable) return NOTIFICATION_DELIVERY.bell;
  if (kind === NOTIFICATION_KIND.phone) {
    return chosen === NOTIFICATION_DELIVERY.off
      ? NOTIFICATION_DELIVERY.off
      : NOTIFICATION_DELIVERY.phone;
  }
  return chosen ?? NOTIFICATION_DELIVERY.digest;
}

/** What a user may choose for each kind of type; an actionable one is fixed. */
export const NOTIFICATION_CHOICES: Record<NotificationKind, readonly NotificationDelivery[]> = {
  actionable: [],
  informational: [
    NOTIFICATION_DELIVERY.bell,
    NOTIFICATION_DELIVERY.digest,
    NOTIFICATION_DELIVERY.off,
  ],
  phone: [NOTIFICATION_DELIVERY.phone, NOTIFICATION_DELIVERY.off],
};

/** One type's setting, as the profile shows it. */
export interface NotificationPreference {
  type: NotificationType;
  label: string;
  kind: NotificationKind;
  delivery: NotificationDelivery;
  /** Whether the user may change it (any type but an actionable one). */
  editable: boolean;
}

/** PUT /notifications/preferences — one of its kind's NOTIFICATION_CHOICES. */
export interface NotificationPreferenceUpdate {
  type: NotificationType;
  delivery: NotificationDelivery;
}

/** A notification as its recipient sees it. */
export interface NotificationItem {
  id: string;
  type: NotificationType;
  kind: NotificationKind;
  title: string;
  body: string | null;
  engagementId: string | null;
  objectType: string | null;
  objectId: string | null;
  /** The exact place it opens (`workItemHref`); null for an engagement-less notice. */
  link: WorkItemRef | null;
  status: NotificationStatus;
  readAt: string | null;
  /** Set when it was read because the action it asked for was done. */
  resolvedAt: string | null;
  createdAt: string;
}

/** GET /notifications/digest — the day's informational notices, by type. */
export interface NotificationDigest {
  /** IST day the digest covers (yyyy-mm-dd). */
  date: string;
  total: number;
  groups: { type: NotificationType; label: string; items: NotificationItem[] }[];
}
