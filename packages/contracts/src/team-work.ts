/**
 * Change list 13 — Team work: the Managing Partner, administrators, partners
 * and managers look up their people's work.
 *
 * Work on engagements the caller leads (every engagement, for the Managing
 * Partner and administrators) comes in full, with client and engagement names. A person's other
 * work comes only as counts and hours ("other"), never a client name. Salary,
 * bank details and IDs are never part of it.
 */

export const TEAM_WORK_PERIODS = ['week', 'month', 'quarter', 'fy'] as const;
export type TeamWorkPeriod = (typeof TEAM_WORK_PERIODS)[number];

/** Last working day's timesheet: its day status, or not filed at all. */
export type TeamWorkTimesheetStatus = 'draft' | 'submitted' | 'approved' | 'returned' | 'not_filed';

export interface TeamWorkRow {
  employeeId: string;
  fullName: string;
  employeeCode: string;
  officeId: string | null;
  officeName: string | null;
  gradeName: string | null;
  roles: string[];
  reportsToId: string | null;
  reportsToName: string | null;
  teamIds: string[];
  teamNames: string[];
  /** Reports to the caller (directly or further down). */
  reportee: boolean;
  openTasks: number;
  overdueTasks: number;
  dueThisWeek: number;
  /** Tasks finished and filings lodged this month, each piece of work once. */
  doneThisMonth: number;
  weekMinutes: number;
  expectedWeekMinutes: number;
  /** What their running timer is on — only when it is on the caller's engagement. */
  workingOn: {
    taskId: string | null;
    taskTitle: string | null;
    engagementId: string;
    engagementCode: string;
    entityName: string;
  } | null;
  /** A timer runs on work the caller does not lead (no names). */
  workingElsewhere: boolean;
  onLeaveToday: boolean;
  timesheetDay: string | null;
  timesheetStatus: TeamWorkTimesheetStatus | null;
  activeEngagements: number;
}

export interface TeamWorkList {
  today: string;
  /** 'all' for the Managing Partner and administrators; 'lead' for partners and managers. */
  scope: 'all' | 'lead';
  rows: TeamWorkRow[];
}

/** A task on one of the caller's engagements, ready to link (as on My Work). */
export interface TeamWorkTask {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string | null;
  completedAt: string | null;
  engagementId: string;
  engagementCode: string;
  entityId: string;
  entityName: string;
  /** Where the row leads: the engagement on the right tab. */
  href: string;
  filing: {
    instanceId: string;
    formLabel: string | null;
    periodLabel: string | null;
    statutoryDate: string | null;
  } | null;
}

export interface TeamWorkFiling extends TeamWorkTask {
  /** Their part on the filing. */
  role: 'preparer' | 'reviewer';
}

export interface TeamWorkFollowUp {
  id: string;
  engagementId: string;
  engagementCode: string;
  entityId: string;
  entityName: string;
  requestedInfo: string | null;
  status: string;
  requestDate: string | null;
  escalationDate: string | null;
}

export interface TeamWorkLodged {
  instanceId: string;
  engagementId: string;
  engagementCode: string;
  entityId: string;
  entityName: string;
  formLabel: string | null;
  periodLabel: string | null;
  dueDate: string | null;
  filedOn: string;
  reference: string | null;
  late: boolean;
  lateFeePaid: number | null;
  interestPaid: number | null;
}

export interface TeamWorkEngagement {
  engagementId: string;
  engagementCode: string;
  entityId: string;
  entityName: string;
  status: string;
  /** Engagement Partner, Manager or team member. */
  role: string;
  theirMinutes: number;
  totalMinutes: number;
  budgetMinutes: number | null;
}

export interface TeamWorkDeadline {
  date: string;
  label: string;
  entityName: string;
  engagementId: string;
  href: string;
  kind: 'filing' | 'task';
}

export interface TeamWorkPerson {
  person: TeamWorkRow;
  period: TeamWorkPeriod;
  from: string;
  to: string;
  today: string;
  scope: 'all' | 'lead';
  now: {
    running: { taskId: string | null; engagementId: string | null; startedAt: string } | null;
    todayMinutes: number;
    onLeaveToday: boolean;
  };
  tasks: { open: number; overdue: number; dueWeek: number; doneInPeriod: number };
  /** Tasks finished and filings lodged in the period, each piece of work once (`other` included). */
  doneInPeriod: number;
  /** Work outside the caller's engagements: counts and hours only. Null when scope is 'all'. */
  other: {
    open: number;
    overdue: number;
    /** Tasks finished and filings lodged, each piece of work once. */
    doneInPeriod: number;
    engagements: number;
    minutes: number;
  } | null;
  /** Started ones (in progress, paused, waiting, in review) first, then by due date. */
  openTasks: TeamWorkTask[];
  filings: TeamWorkFiling[];
  followUps: TeamWorkFollowUp[];
  reviewsWaiting: TeamWorkTask[];
  doneTasks: TeamWorkTask[];
  lodged: TeamWorkLodged[];
  quality: {
    sentForReview: number;
    returned: number;
    returnedWithPoints: number;
    approved: number;
    passedFirstTime: number;
  };
  engagements: TeamWorkEngagement[];
  time: {
    days: Array<{ day: string; minutes: number; chargeable: number }>;
    minutes: number;
    chargeableMinutes: number;
    expectedMinutes: number;
    missedDays: string[];
    lateDays: string[];
    awaitingApproval: number;
    returnedLines: number;
  };
  next30: TeamWorkDeadline[];
  leave: {
    daysInPeriod: number;
    workingDays: number;
    daysPresent: number;
    year: number;
    byType: Array<{ type: string; taken: number; pending: number; allowed: number | null }>;
    upcoming: Array<{ from: string; to: string; days: number; type: string; status: string }>;
  };
  articleship: {
    status: string;
    startDate: string;
    expectedCompletion: string;
    endedOn: string | null;
    daysServed: number;
    daysTotal: number;
    leaveAllowed: number | null;
    leaveUsed: number;
  } | null;
  /** Fees, so null for an administrator who is not also a partner or manager. */
  unbilled: { minutes: number; value: number } | null;
}
