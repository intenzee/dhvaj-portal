import type { DaySummaryPerson, UnrecordedFiling, WeekSummary } from '@hsdg/contracts';
import { periodLabel } from '../filing-workspace/filing-rules';

/**
 * Automations (docs/automations-plan.md): the pure parts — the text of the
 * 6:30 day summary (AU-03), the week summary (AU-09), what a filing due soon
 * still lacks (AU-05). Tested.
 */

const hours = (min: number): string => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h`;
};

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** "GSTR-3B Oct 2026 · Sharma Traders". */
export function filingLabel(f: { form: string; periodKey: string | null; client: string }): string {
  const period = periodLabel(f.periodKey);
  return `${f.form}${period ? ` ${period}` : ''} · ${f.client}`;
}

/** Did this person record anything today? */
export function didWork(p: DaySummaryPerson): boolean {
  return (
    p.minutes > 0 ||
    p.tasksDone + p.tasksDoneOther > 0 ||
    p.reviewsDone + p.sentForReview > 0 ||
    p.filings.length + p.filingsOther > 0
  );
}

/**
 * One person's line: "Ravi Kumar — 2 tasks done (GST recon, TDS challan);
 * filed GSTR-3B Oct 2026 · Sharma Traders; 1 review; 7h 30m; timesheet submitted".
 * Work on engagements the reader does not lead appears as counts only.
 */
export function dayLine(p: DaySummaryPerson): string {
  const parts: string[] = [];
  const done = p.tasksDone + p.tasksDoneOther;
  if (done) {
    const titles = p.doneTitles.length ? ` (${p.doneTitles.join(', ')})` : '';
    parts.push(`${plural(done, 'task')} done${titles}`);
  }
  if (p.filings.length) parts.push(`filed ${p.filings.map(filingLabel).join('; ')}`);
  if (p.filingsOther) parts.push(`${plural(p.filingsOther, 'other filing')} recorded`);
  if (p.reviewsDone) parts.push(plural(p.reviewsDone, 'review'));
  if (p.sentForReview) parts.push(`${p.sentForReview} sent for review`);
  if (p.minutes) parts.push(hours(p.minutes));
  if (p.timesheetStatus === 'submitted' || p.timesheetStatus === 'approved') {
    parts.push('timesheet submitted');
  } else if (p.minutes) {
    parts.push('timesheet not submitted');
  }
  return `${p.fullName} — ${parts.join('; ')}`;
}

/** The day summary: who did what, who is on leave, who recorded nothing, filings to record. */
export function daySummaryText(
  people: DaySummaryPerson[],
  unrecorded: UnrecordedFiling[],
): { title: string; body: string } {
  const worked = people.filter((p) => !p.onLeave && didWork(p));
  const leave = people.filter((p) => p.onLeave);
  const idle = people.filter((p) => !p.onLeave && !didWork(p));
  const lines: string[] = worked.map(dayLine);
  if (leave.length) lines.push(`On leave: ${leave.map((p) => p.fullName).join(', ')}`);
  if (idle.length) lines.push(`No work recorded today: ${idle.map((p) => p.fullName).join(', ')}`);
  if (unrecorded.length) {
    const shown = unrecorded.slice(0, 5).map((f) => filingLabel(f));
    const more = unrecorded.length > 5 ? ` and ${unrecorded.length - 5} more` : '';
    lines.push(
      `${plural(unrecorded.length, 'filing')} past due with no filing record: ${shown.join('; ')}${more}`,
    );
  }
  const filings = people.reduce((n, p) => n + p.filings.length + p.filingsOther, 0);
  const tasks = people.reduce((n, p) => n + p.tasksDone + p.tasksDoneOther, 0);
  return {
    title: `Today: ${plural(worked.length, 'person', 'people')} worked · ${plural(tasks, 'task')} done · ${plural(filings, 'filing')} recorded`,
    body: lines.length ? lines.join('\n') : 'Nobody in your team recorded work today.',
  };
}

const rupees = (n: number): string => `₹${Math.round(n).toLocaleString('en-IN')}`;

/** The Monday summary of last week. */
export function weekSummaryText(w: WeekSummary): { title: string; body: string } {
  const util = w.expectedMinutes > 0 ? Math.round((w.minutes / w.expectedMinutes) * 100) : null;
  const lines = [
    `Hours: ${hours(w.minutes)}${util !== null ? ` (${util}% of expected)` : ''} across ${plural(w.people, 'person', 'people')}`,
    `Tasks done: ${w.tasksDone}`,
    `Filings recorded: ${w.filingsRecorded}${w.filedLate ? ` — ${w.filedLate} filed after the due date` : ''}${
      w.recordedLate ? ` — ${w.recordedLate} recorded more than 3 days after filing` : ''
    }`,
    `Due in the next 7 days: ${w.dueNextWeek}${w.notReadyNextWeek ? ` (${w.notReadyNextWeek} not started or waiting on data)` : ''}`,
    `Past due with no filing record: ${w.unrecorded}`,
    `Invoices raised: ${w.invoicesRaised} (${rupees(w.invoicedAmount)}) · collected ${rupees(w.collectedAmount)}`,
    `Unbilled time: ${hours(w.unbilledMinutes)}`,
    `New notices: ${w.newNotices}`,
  ];
  return {
    title: `Last week: ${w.filingsRecorded} filed · ${w.dueNextWeek} due this week · ${w.unrecorded} to record`,
    body: lines.join('\n'),
  };
}

/** What a filing due soon still lacks (AU-05); empty when it is on track. */
export function readinessGaps(f: {
  workflowStatus: string;
  preparerId: string | null;
  taskStatus: string | null;
  dataPending: boolean;
}): string[] {
  const gaps: string[] = [];
  if (f.dataPending) gaps.push("client's data not received");
  if (!f.preparerId) gaps.push('no preparer assigned');
  if (f.workflowStatus === 'not_started' && (!f.taskStatus || f.taskStatus === 'todo')) {
    gaps.push('work not started');
  }
  return gaps;
}

/**
 * AU-06 — the follow-up message: "Send a WhatsApp reminder to <client>" at day
 * 3, "Call <client>" with the contact's number at day 5. Pure — tested.
 */
export function followUpText(f: {
  step: 'whatsapp' | 'call';
  client: string;
  what: string;
  waitingSince: string;
  waitingOn: string | null;
  contactName: string | null;
  phone: string | null;
}): { title: string; body: string } {
  const waiting = `${f.what} — waiting since ${f.waitingSince}${f.waitingOn ? ` for ${f.waitingOn}` : ''}.`;
  if (f.step === 'whatsapp')
    return {
      title: `Send a WhatsApp reminder to ${f.client}`,
      body: `${waiting} Open My Work → Client Dependencies to send it from your WhatsApp.`,
    };
  const who = [f.contactName, f.phone].filter(Boolean).join(', ');
  return {
    title: `Call ${f.client}${who ? ` — ${who}` : ''}`,
    body: `${waiting}${who ? '' : ' No phone number on file — add one on the client.'} Mark it called in My Work.`,
  };
}
