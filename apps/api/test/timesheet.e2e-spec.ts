import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client } from 'pg';
import {
  weekLocksAt,
  weekStartOf,
  type ApplyTaskTemplateResult,
  type ApprovalInbox,
  type EngagementBudget,
  type OneTimeTask,
  type ReopenRequest,
  type ReviewLinesResult,
  type Scorecard,
  type TaskTemplatesView,
  type TeamCalendar,
  type TimesheetDayView,
  type TsReport,
  type WeekGrid,
} from '@hsdg/contracts';
import { seedIdentityFixtures } from './seed.helper';
import { createTestApp } from './create-test-app';
import { freshClient } from './fresh-client.helper';
import { TimesheetScheduler } from '../src/modules/timesheet/timesheet.scheduler';
import { DatabaseService } from '../src/database/database.service';

/**
 * The timesheet, end to end. Senior Y (reporting to Manager X) logs a past
 * working day: 5h of fieldwork on an engagement X manages (a 4h task budget —
 * X hears it is over) and 3h of training on a one-time task. Y submits; X
 * returns the training line, Y fixes it and submits again, X approves. Billing
 * sees the engagement time as billable only once approved. The week locks;
 * Y asks to reopen, Partner A agrees. The reports, export, scorecard, team
 * calendar and settings run over the same day. Nobody reviews their own time.
 */
describe('Timesheet (e2e)', () => {
  let app: INestApplication;
  let su: Client;
  let mp: string;
  let pa: string;
  let mx: string;
  let sy: string;
  let hr: string;
  let seniorY: string;
  let managerX: string;
  let partnerA: string;
  let yReportedTo: string | null;
  let eng: string;
  let task: string;
  let oneTime: OneTimeTask;
  let goLiveBefore: string;

  const http = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const token = async (email: string): Promise<string> =>
    (await http().post('/api/v1/auth/dev-token').send({ email }).expect(201)).body
      .accessToken as string;
  const employeeId = async (code: string): Promise<string> =>
    (
      await su.query<{ id: string }>(`SELECT id FROM hsdg.employees WHERE employee_code = $1`, [
        code,
      ])
    ).rows[0]!.id;
  const notes = async (employee: string, type: string): Promise<{ title: string }[]> =>
    (
      await su.query<{ title: string }>(
        `SELECT n.title FROM hsdg.notifications n JOIN hsdg.employees e ON e.user_id = n.recipient_user_id
          WHERE e.id = $1 AND n.type = $2 ORDER BY n.created_at`,
        [employee, type],
      )
    ).rows;

  const IST = 330 * 60_000;
  const istDay = (offsetDays = 0): string =>
    new Date(Date.now() + IST + offsetDays * 86_400_000).toISOString().slice(0, 10);
  const weekday = (d: string): number => new Date(`${d}T00:00:00Z`).getUTCDay();
  /** A Monday–Friday 2–6 days back (open: within the back-dating days). */
  const DAY = [2, 3, 4, 5, 6]
    .map((n) => istDay(-n))
    .find((d) => weekday(d) >= 1 && weekday(d) <= 5)!;

  beforeAll(async () => {
    await seedIdentityFixtures();
    app = await createTestApp();
    su = new Client({ connectionString: process.env.DATABASE_SUPERUSER_URL });
    await su.connect();
    [mp, pa, mx, sy, hr] = await Promise.all([
      token('mp@dhvaj.in'),
      token('partner.a@dhvaj.in'),
      token('manager.x@dhvaj.in'),
      token('senior.y@dhvaj.in'),
      token('hr@dhvaj.in'),
    ]);
    seniorY = await employeeId('EMP006');
    managerX = await employeeId('EMP005');
    partnerA = (
      await su.query<{ id: string }>(
        `SELECT e.id FROM hsdg.employees e JOIN hsdg.users u ON u.id = e.user_id WHERE u.email = 'partner.a@dhvaj.in'`,
      )
    ).rows[0]!.id;
    yReportedTo = (
      await su.query<{ r: string | null }>(
        `SELECT reports_to_id AS r FROM hsdg.employees WHERE id = $1`,
        [seniorY],
      )
    ).rows[0]!.r;
    await su.query(`UPDATE hsdg.employees SET reports_to_id = $2 WHERE id = $1`, [
      seniorY,
      managerX,
    ]);
    goLiveBefore = (
      await su.query<{ d: string }>(`SELECT go_live_on::text AS d FROM hsdg.timesheet_settings`)
    ).rows[0]!.d;
    await su.query(`UPDATE hsdg.timesheet_settings SET go_live_on = $1::date - 20`, [istDay()]);
    // A clean slate for Y around the day.
    await su.query(`DELETE FROM hsdg.timesheet_days WHERE employee_id = $1`, [seniorY]);
    await su.query(`DELETE FROM hsdg.timesheet_reopen_requests WHERE employee_id = $1`, [seniorY]);
    await su.query(`DELETE FROM hsdg.internal_time_entries WHERE employee_id = $1`, [seniorY]);
    await su.query(`DELETE FROM hsdg.leave_requests WHERE employee_id = $1`, [seniorY]);
    await su.query(
      `DELETE FROM hsdg.engagement_time_entries te
        WHERE te.employee_id = $1 AND te.started_at > now() - interval '30 days'
          AND NOT EXISTS (SELECT 1 FROM hsdg.time_billings tb WHERE tb.time_entry_id = te.id)
          AND NOT EXISTS (SELECT 1 FROM hsdg.engagement_time_entries a WHERE a.adjusts_entry_id = te.id)`,
      [seniorY],
    );
    await su.query(`DELETE FROM hsdg.firm_holidays WHERE holiday_on = $1::date`, [DAY]);

    const entityId = await freshClient(
      (await http().get('/api/v1/entities?search=Bharat&limit=100').set(bearer(mp))).body.items[0]
        .id as string,
    );
    const serviceId = (
      await http().get('/api/v1/services?search=ITR_FILING&limit=100').set(bearer(mp))
    ).body.items[0].id as string;
    eng = (
      await http()
        .post('/api/v1/engagements')
        .set(bearer(pa))
        .send({
          entityId,
          serviceId,
          financialYear: '2026-27',
          periodLabel: `TS${Date.now()}`,
          status: 'accepted',
        })
        .expect(201)
    ).body.id as string;
    await su.query(
      `UPDATE hsdg.engagements SET engagement_manager_id = $2, engagement_partner_id = $3,
              billing_model = 'time_and_material' WHERE id = $1`,
      [eng, managerX, partnerA],
    );
    await http()
      .post(`/api/v1/engagements/${eng}/team`)
      .set(bearer(mp))
      .send({ employeeId: seniorY, roleOnEngagement: 'in_charge' })
      .expect(201);
    task = (
      await http()
        .post(`/api/v1/engagements/${eng}/tasks`)
        .set(bearer(pa))
        .send({ title: 'Vouching — purchases', assignedToEmployeeId: seniorY })
        .expect(201)
    ).body.id as string;
  });

  afterAll(async () => {
    if (su) {
      await su.query(`UPDATE hsdg.employees SET reports_to_id = $2 WHERE id = $1`, [
        seniorY,
        yReportedTo,
      ]);
      if (goLiveBefore)
        await su.query(`UPDATE hsdg.timesheet_settings SET go_live_on = $1::date`, [goLiveBefore]);
      // The lock run at a moment ahead marked days still to come; take those back.
      await su.query(`DELETE FROM hsdg.timesheet_days WHERE not_filed AND work_day > $1::date`, [
        istDay(),
      ]);
      await su.end();
    }
    await app?.close();
  });

  it('a partner sets the task budget; Y finds the task in My tasks', async () => {
    const b = (
      await http()
        .put(`/api/v1/timesheet/budgets/engagements/${eng}/tasks/${task}`)
        .set(bearer(pa))
        .send({ budgetHours: 4, activityCode: 'fieldwork' })
        .expect(200)
    ).body as EngagementBudget;
    expect(b.tasks.find((t) => t.taskId === task)).toMatchObject({
      budgetMinutes: 240,
      activityCode: 'fieldwork',
    });
    // Y is not the engagement's lead.
    await http()
      .put(`/api/v1/timesheet/budgets/engagements/${eng}`)
      .set(bearer(sy))
      .send({ budgetHours: 100 })
      .expect(403);
    // HR reads hours; it does not set budgets (the design's "read-only on hours").
    const hrTry = await http()
      .put(`/api/v1/timesheet/budgets/engagements/${eng}/tasks/${task}`)
      .set(bearer(hr))
      .send({ budgetHours: 99 });
    expect(hrTry.status).toBe(403);
    const mine = (await http().get('/api/v1/timesheet/my-tasks').set(bearer(sy)).expect(200))
      .body as {
      taskId: string;
    }[];
    expect(mine.map((t) => t.taskId)).toContain(task);
  });

  it('the day opens empty and missing', async () => {
    const d = (await http().get(`/api/v1/timesheet/day/${DAY}`).set(bearer(sy)).expect(200))
      .body as TimesheetDayView;
    expect(d).toMatchObject({ status: 'missing', editable: true, lines: [], dayType: 'working' });
  });

  it('logs 5h of fieldwork (over the 4h budget: X is told) and 3h of training', async () => {
    // Too short a note is refused.
    await http()
      .post(`/api/v1/timesheet/day/${DAY}/lines`)
      .set(bearer(sy))
      .send({
        kind: 'engagement',
        engagementId: eng,
        taskId: task,
        activityCode: 'fieldwork',
        minutes: 300,
        location: 'client_office',
        note: 'ITR',
      })
      .expect(400);
    // Not quarter hours.
    await http()
      .post(`/api/v1/timesheet/day/${DAY}/lines`)
      .set(bearer(sy))
      .send({
        kind: 'engagement',
        engagementId: eng,
        taskId: task,
        activityCode: 'fieldwork',
        minutes: 50,
        location: 'office',
        note: 'Vouching purchases',
      })
      .expect(400);
    let d = (
      await http()
        .post(`/api/v1/timesheet/day/${DAY}/lines`)
        .set(bearer(sy))
        .send({
          kind: 'engagement',
          engagementId: eng,
          taskId: task,
          activityCode: 'fieldwork',
          minutes: 300,
          location: 'client_office',
          note: 'Vouched purchase register April–June',
        })
        .expect(200)
    ).body as TimesheetDayView;
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0]).toMatchObject({
      status: 'draft',
      billingClass: 'billable',
      approverName: expect.any(String),
    });
    expect(d.warnings.map((w) => w.code)).toContain('budget_task_over');
    expect((await notes(managerX, 'timesheet_budget_alert')).length).toBe(1);

    // Its time row exists, and is not billable until approved.
    const te = await su.query<{ is_billable: boolean; duration_seconds: number }>(
      `SELECT te.is_billable, te.duration_seconds FROM hsdg.engagement_time_entries te
         JOIN hsdg.timesheet_lines l ON l.time_entry_id = te.id WHERE l.id = $1`,
      [d.lines[0]!.id],
    );
    expect(te.rows[0]).toEqual({ is_billable: false, duration_seconds: 300 * 60 });

    oneTime = (
      await http()
        .post('/api/v1/timesheet/one-time-tasks')
        .set(bearer(sy))
        .send({ title: 'Ind AS 116 session', category: 'training' })
        .expect(201)
    ).body as OneTimeTask;
    d = (
      await http()
        .post(`/api/v1/timesheet/day/${DAY}/lines`)
        .set(bearer(sy))
        .send({
          kind: 'one_time',
          oneTimeTaskId: oneTime.id,
          activityCode: 'training',
          minutes: 180,
          location: 'office',
          note: 'Leases training, firm session',
        })
        .expect(200)
    ).body as TimesheetDayView;
    expect(d.totalMinutes).toBe(480);
    expect(d.lines.find((l) => l.kind === 'one_time')).toMatchObject({
      billingClass: 'non_chargeable',
    });
    expect(d.blocks).toEqual([]);
  });

  it('the week grid shows the two rows', async () => {
    const w = (await http().get(`/api/v1/timesheet/week/${DAY}`).set(bearer(sy)).expect(200))
      .body as WeekGrid;
    expect(w.weekStart).toBe(weekStartOf(DAY));
    expect(w.rows.map((r) => r.cells[DAY])).toEqual(expect.arrayContaining([300, 180]));
  });

  it('Y submits; the lines go to X and can no longer change', async () => {
    const d = (
      await http().post(`/api/v1/timesheet/day/${DAY}/submit`).set(bearer(sy)).send({}).expect(200)
    ).body as TimesheetDayView;
    expect(d).toMatchObject({ status: 'submitted', editable: false });
    expect(d.lines.every((l) => l.status === 'submitted')).toBe(true);
    await http()
      .patch(`/api/v1/timesheet/lines/${d.lines[0]!.id}`)
      .set(bearer(sy))
      .send({ note: 'Changed after submitting it', version: d.lines[0]!.version })
      .expect(400);
    expect((await notes(managerX, 'timesheet_to_approve')).length).toBeGreaterThanOrEqual(1);
  });

  it('nobody reviews their own time', async () => {
    const d = (await http().get(`/api/v1/timesheet/day/${DAY}`).set(bearer(sy)).expect(200))
      .body as TimesheetDayView;
    const r = (
      await http()
        .post('/api/v1/timesheet/approvals/review')
        .set(bearer(sy))
        .send({ decisions: d.lines.map((l) => ({ lineId: l.id, action: 'approve' })) })
        .expect(200)
    ).body as ReviewLinesResult;
    expect(r).toMatchObject({ approved: 0, returned: 0 });
    expect(r.skipped).toHaveLength(2);
  });

  it('HR sees everyone’s lines read-only; a partner may override the approver', async () => {
    const all = (
      await http().get('/api/v1/timesheet/approvals?scope=all').set(bearer(hr)).expect(200)
    ).body as ApprovalInbox;
    expect(all).toMatchObject({ canSeeAll: true, canDecideReopens: false });
    const ys = all.lines.filter((l) => l.employeeId === seniorY && l.day === DAY);
    expect(ys).toHaveLength(2);
    expect(ys.every((l) => !l.canReview)).toBe(true);
    const r = (
      await http()
        .post('/api/v1/timesheet/approvals/review')
        .set(bearer(hr))
        .send({ decisions: ys.map((l) => ({ lineId: l.id, action: 'approve' })) })
        .expect(200)
    ).body as ReviewLinesResult;
    expect(r).toMatchObject({ approved: 0, returned: 0 });
    expect(r.skipped.map((x) => x.reason)).toEqual([
      'Someone else approves this line.',
      'Someone else approves this line.',
    ]);
    // Not by the database either: as HR, the row policy hides the lines from an update.
    const who = (
      await su.query<{ user_id: string; employee_id: string; office_id: string }>(
        `SELECT u.id AS user_id, e.id AS employee_id, u.primary_office_id AS office_id
           FROM hsdg.users u JOIN hsdg.employees e ON e.user_id = u.id WHERE u.email = 'hr@dhvaj.in'`,
      )
    ).rows[0]!;
    const changed = await app.get(DatabaseService).withRlsContext(
      {
        userId: who.user_id,
        role: 'hr',
        roles: ['hr'],
        employeeId: who.employee_id,
        officeId: who.office_id,
      },
      async (c) =>
        (
          await c.query(
            `UPDATE hsdg.timesheet_lines SET reviewer_comment = 'HR was here'
              WHERE employee_id = $1 AND work_day = $2::date`,
            [seniorY, DAY],
          )
        ).rowCount,
    );
    expect(changed).toBe(0);
    const partner = (
      await http().get('/api/v1/timesheet/approvals?scope=all').set(bearer(pa)).expect(200)
    ).body as ApprovalInbox;
    expect(partner).toMatchObject({ canSeeAll: true, canDecideReopens: true });
    expect(
      partner.lines
        .filter((l) => l.employeeId === seniorY && l.day === DAY)
        .every((l) => l.canReview),
    ).toBe(true);
    // X approves their own lines.
    const x = (await http().get('/api/v1/timesheet/approvals').set(bearer(mx)).expect(200))
      .body as ApprovalInbox;
    expect(x.canDecideReopens).toBe(false);
    expect(
      x.lines.filter((l) => l.employeeId === seniorY && l.day === DAY).every((l) => l.canReview),
    ).toBe(true);
  });

  it('X returns the training line; Y fixes it and submits again; X approves all', async () => {
    let inbox = (await http().get('/api/v1/timesheet/approvals').set(bearer(mx)).expect(200))
      .body as ApprovalInbox;
    const mine = inbox.lines.filter((l) => l.employeeId === seniorY && l.day === DAY);
    expect(mine).toHaveLength(2);
    const training = mine.find((l) => l.kind === 'one_time')!;
    const work = mine.find((l) => l.kind === 'engagement')!;

    // A return needs a comment.
    let r = (
      await http()
        .post('/api/v1/timesheet/approvals/review')
        .set(bearer(mx))
        .send({ decisions: [{ lineId: training.id, action: 'return' }] })
        .expect(200)
    ).body as ReviewLinesResult;
    expect(r.skipped).toHaveLength(1);
    r = (
      await http()
        .post('/api/v1/timesheet/approvals/review')
        .set(bearer(mx))
        .send({
          decisions: [
            { lineId: training.id, action: 'return', comment: 'Name the session and the speaker' },
            { lineId: work.id, action: 'approve' },
          ],
        })
        .expect(200)
    ).body as ReviewLinesResult;
    expect(r).toMatchObject({ approved: 1, returned: 1, skipped: [] });
    expect((await notes(seniorY, 'timesheet_returned')).length).toBe(1);

    // Approved engagement time is billable now.
    const te = await su.query<{ is_billable: boolean }>(
      `SELECT te.is_billable FROM hsdg.engagement_time_entries te
         JOIN hsdg.timesheet_lines l ON l.time_entry_id = te.id WHERE l.id = $1`,
      [work.id],
    );
    expect(te.rows[0]!.is_billable).toBe(true);

    let d = (await http().get(`/api/v1/timesheet/day/${DAY}`).set(bearer(sy)).expect(200))
      .body as TimesheetDayView;
    expect(d).toMatchObject({ status: 'returned', editable: true });
    const back = d.lines.find((l) => l.id === training.id)!;
    expect(back).toMatchObject({
      status: 'returned',
      reviewerComment: 'Name the session and the speaker',
      editable: true,
    });
    // The approved line stays as it is.
    expect(d.lines.find((l) => l.id === work.id)).toMatchObject({
      status: 'approved',
      editable: false,
    });

    d = (
      await http()
        .patch(`/api/v1/timesheet/lines/${training.id}`)
        .set(bearer(sy))
        .send({ note: 'Ind AS 116 leases — session by the audit partner', version: back.version })
        .expect(200)
    ).body as TimesheetDayView;
    d = (
      await http().post(`/api/v1/timesheet/day/${DAY}/submit`).set(bearer(sy)).send({}).expect(200)
    ).body as TimesheetDayView;
    expect(d.status).toBe('submitted');

    inbox = (await http().get('/api/v1/timesheet/approvals').set(bearer(mx)).expect(200))
      .body as ApprovalInbox;
    const again = inbox.lines.find((l) => l.id === training.id)!;
    expect(again).toBeDefined();
    r = (
      await http()
        .post('/api/v1/timesheet/approvals/review')
        .set(bearer(mx))
        .send({ decisions: [{ lineId: again.id, action: 'approve' }] })
        .expect(200)
    ).body as ReviewLinesResult;
    expect(r.approved).toBe(1);
    d = (await http().get(`/api/v1/timesheet/day/${DAY}`).set(bearer(sy)).expect(200))
      .body as TimesheetDayView;
    expect(d).toMatchObject({ status: 'approved', editable: false, canRequestReopen: true });
  });

  it('the reports read the day; the exports come out', async () => {
    const q = `from=${weekStartOf(DAY)}&to=${istDay()}&employeeId=${seniorY}`;
    const r5 = (await http().get(`/api/v1/timesheet/reports/R5?${q}`).set(bearer(mx)).expect(200))
      .body as TsReport;
    expect(r5.rows[0]).toMatchObject({ billable: 5, nonChargeable: 3 });
    const r1 = (await http().get(`/api/v1/timesheet/reports/R1?${q}`).set(bearer(mx)).expect(200))
      .body as TsReport;
    expect(r1.rows[0]![DAY]).toBe('A');
    const r9 = (await http().get(`/api/v1/timesheet/reports/R9?${q}`).set(bearer(pa)).expect(200))
      .body as TsReport;
    expect(r9.code).toBe('R9');
    for (const code of ['R2', 'R3', 'R4', 'R6', 'R7', 'R8', 'R10', 'R11', 'R12', 'R13', 'R14']) {
      await http().get(`/api/v1/timesheet/reports/${code}?${q}`).set(bearer(hr)).expect(200);
    }
    await http().get(`/api/v1/timesheet/reports/R99?${q}`).set(bearer(hr)).expect(404);
    const csv = await http()
      .get(`/api/v1/timesheet/reports/R5/export?${q}&format=csv`)
      .set(bearer(mx))
      .expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Billable');
    const pdf = await http()
      .get(`/api/v1/timesheet/reports/R5/export?${q}&format=pdf`)
      .set(bearer(mx))
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    await http()
      .get(`/api/v1/timesheet/reports/R5/export?${q}&format=xlsx`)
      .set(bearer(mx))
      .expect(200);

    const team = (await http().get(`/api/v1/timesheet/team?${q}`).set(bearer(mx)).expect(200))
      .body as TeamCalendar;
    expect(
      team.people.find((p) => p.employeeId === seniorY)!.days.find((x) => x.day === DAY)!.status,
    ).toBe('approved');
  });

  it('the scorecard: X rates Y; Y cannot rate themself', async () => {
    const month = DAY.slice(0, 7);
    let s = (
      await http().get(`/api/v1/timesheet/scorecard?month=${month}`).set(bearer(sy)).expect(200)
    ).body as Scorecard;
    expect(s.kpis).toHaveLength(7);
    expect(s.trend).toHaveLength(6);
    expect(s.canRate).toBe(false);
    await http()
      .put(`/api/v1/timesheet/scorecard/${seniorY}/rating`)
      .set(bearer(sy))
      .send({ month, rating: 5 })
      .expect(403);
    s = (
      await http()
        .put(`/api/v1/timesheet/scorecard/${seniorY}/rating`)
        .set(bearer(mx))
        .send({ month, rating: 4, note: 'Steady month' })
        .expect(200)
    ).body as Scorecard;
    expect(s.rating).toMatchObject({ rating: 4, note: 'Steady month' });
  });

  it('the week locks; Y asks to reopen; Partner A agrees and the day opens again', async () => {
    const after = new Date(weekLocksAt(weekStartOf(DAY), 3).getTime() + 60_000);
    await app.get(TimesheetScheduler).run(after);
    // The lock moment may be still to come in real time; the stored lock holds either way.
    const locked = await su.query<{ locked: boolean }>(
      `SELECT locked_at IS NOT NULL AS locked FROM hsdg.timesheet_days WHERE employee_id = $1 AND work_day = $2::date`,
      [seniorY, DAY],
    );
    expect(locked.rows[0]!.locked).toBe(true);
    let d = (await http().get(`/api/v1/timesheet/day/${DAY}`).set(bearer(sy)).expect(200))
      .body as TimesheetDayView;
    expect(d).toMatchObject({ status: 'locked', editable: false, canRequestReopen: true });

    await http()
      .post(`/api/v1/timesheet/day/${DAY}/reopen`)
      .set(bearer(sy))
      .send({ reason: 'short' })
      .expect(400);
    const req = (
      await http()
        .post(`/api/v1/timesheet/day/${DAY}/reopen`)
        .set(bearer(sy))
        .send({ reason: 'Forgot an hour of client call on the same task' })
        .expect(200)
    ).body as ReopenRequest;
    expect(req.status).toBe('pending');
    // X is not a partner; HR sees the request but a partner decides it.
    await http()
      .post(`/api/v1/timesheet/reopen-requests/${req.id}/decide`)
      .set(bearer(mx))
      .send({ approve: true })
      .expect(403);
    await http()
      .post(`/api/v1/timesheet/reopen-requests/${req.id}/decide`)
      .set(bearer(hr))
      .send({ approve: true })
      .expect(403);
    const hrInbox = (
      await http().get('/api/v1/timesheet/approvals?scope=all').set(bearer(hr)).expect(200)
    ).body as ApprovalInbox;
    expect(hrInbox.reopenRequests.map((x) => x.id)).toContain(req.id);
    const decided = (
      await http()
        .post(`/api/v1/timesheet/reopen-requests/${req.id}/decide`)
        .set(bearer(pa))
        .send({ approve: true, note: 'Fine' })
        .expect(200)
    ).body as ReopenRequest;
    expect(decided.status).toBe('approved');
    expect((await notes(seniorY, 'timesheet_reopen_decided')).length).toBe(1);
    d = (await http().get(`/api/v1/timesheet/day/${DAY}`).set(bearer(sy)).expect(200))
      .body as TimesheetDayView;
    expect(d.editable).toBe(true);
    // Approved lines went back to draft; billing no longer counts them until approved again.
    expect(d.lines.every((l) => l.status === 'draft')).toBe(true);
    const te = await su.query<{ is_billable: boolean }>(
      `SELECT te.is_billable FROM hsdg.engagement_time_entries te
         JOIN hsdg.timesheet_lines l ON l.time_entry_id = te.id
        WHERE l.employee_id = $1 AND l.work_day = $2::date AND l.line_kind = 'engagement'`,
      [seniorY, DAY],
    );
    expect(te.rows[0]!.is_billable).toBe(false);
  });

  it('settings are HR’s, the Managing Partner’s and the admin’s', async () => {
    await http()
      .patch('/api/v1/timesheet/settings')
      .set(bearer(sy))
      .send({ backDateDays: 30 })
      .expect(403);
    const s = (
      await http()
        .patch('/api/v1/timesheet/settings')
        .set(bearer(hr))
        .send({ backDateDays: 10, reminders: { dailyAt: '19:00' } })
        .expect(200)
    ).body as {
      settings: { backDateDays: number; reminders: { dailyAt: string } };
      canEdit: boolean;
    };
    expect(s.settings).toMatchObject({ backDateDays: 10, reminders: { dailyAt: '19:00' } });
    await http()
      .patch('/api/v1/timesheet/settings')
      .set(bearer(hr))
      .send({ backDateDays: 7, reminders: { dailyAt: '18:30' } })
      .expect(200);
    await http()
      .patch('/api/v1/timesheet/settings')
      .set(bearer(hr))
      .send({ lockWeekday: 9 })
      .expect(400);
  });

  it('HR keeps task templates; the engagement’s manager adds one, with budgets and due dates', async () => {
    const tv = (await http().get('/api/v1/timesheet/task-templates').set(bearer(sy)).expect(200))
      .body as TaskTemplatesView;
    expect(tv.canEdit).toBe(false);
    expect(tv.services.length).toBeGreaterThan(0);
    // The starting templates, one per main service.
    expect(tv.templates.map((t) => t.name)).toEqual(
      expect.arrayContaining(['Statutory audit', 'GST return month', 'ROC annual filing']),
    );
    expect(tv.templates.find((t) => t.name === 'Statutory audit')).toMatchObject({
      serviceName: 'Statutory Audit',
      totalMinutes: 4920,
    });
    const serviceId = (
      await http().get('/api/v1/services?search=ITR_FILING&limit=100').set(bearer(mp))
    ).body.items[0].id as string;
    const name = `E2E ITR ${Date.now()}`;
    const body = {
      serviceId,
      name,
      items: [
        {
          title: 'Collect Form 16 and AIS',
          activityCode: 'fieldwork',
          budgetHours: 1.1,
          dueAfterDays: 3,
        },
        { title: 'File and e-verify', activityCode: 'filing', budgetHours: 0.5 },
      ],
    };
    await http().put('/api/v1/timesheet/task-templates').set(bearer(sy)).send(body).expect(403);
    await http()
      .put('/api/v1/timesheet/task-templates')
      .set(bearer(hr))
      .send({ ...body, items: [{ title: 'Something', activityCode: 'no_such_code' }] })
      .expect(400);
    const saved = (
      await http().put('/api/v1/timesheet/task-templates').set(bearer(hr)).send(body).expect(200)
    ).body as TaskTemplatesView;
    expect(saved.canEdit).toBe(true);
    const tpl = saved.templates.find((t) => t.name === name)!;
    expect(tpl).toMatchObject({ serviceId, active: true, totalMinutes: 90 });
    expect(tpl.items.map((i) => i.budgetMinutes)).toEqual([60, 30]);
    await http()
      .put('/api/v1/timesheet/task-templates')
      .set(bearer(hr))
      .send({ ...body, name: name.toLowerCase() })
      .expect(409);

    // A fresh engagement of the same service, X its manager, no hours budget yet.
    const entityId = await freshClient(
      (await http().get('/api/v1/entities?search=Bharat&limit=100').set(bearer(mp))).body.items[0]
        .id as string,
    );
    const eng2 = (
      await http()
        .post('/api/v1/engagements')
        .set(bearer(pa))
        .send({
          entityId,
          serviceId,
          financialYear: '2026-27',
          periodLabel: `TT${Date.now()}`,
          status: 'accepted',
        })
        .expect(201)
    ).body.id as string;
    await su.query(
      `UPDATE hsdg.engagements SET engagement_manager_id = $2, engagement_partner_id = $3,
              planned_start_date = NULL WHERE id = $1`,
      [eng2, managerX, partnerA],
    );
    await http()
      .post(`/api/v1/engagements/${eng2}/team`)
      .set(bearer(mp))
      .send({ employeeId: seniorY, roleOnEngagement: 'in_charge' })
      .expect(201);
    // Y is on the team, not its lead.
    await http()
      .post(`/api/v1/timesheet/budgets/engagements/${eng2}/apply-template`)
      .set(bearer(sy))
      .send({ templateId: tpl.id })
      .expect(403);
    const applied = (
      await http()
        .post(`/api/v1/timesheet/budgets/engagements/${eng2}/apply-template`)
        .set(bearer(mx))
        .send({ templateId: tpl.id, assigneeEmployeeId: seniorY })
        .expect(201)
    ).body as ApplyTaskTemplateResult;
    expect(applied.created).toBe(2);
    expect(applied.skipped).toEqual([]);
    expect(applied.budget.budgetMinutes).toBe(90);
    expect(applied.budget.serviceId).toBe(serviceId);
    const made = applied.budget.tasks.find((t) => t.title === 'Collect Form 16 and AIS')!;
    expect(made).toMatchObject({
      budgetMinutes: 60,
      activityCode: 'fieldwork',
      dueDate: istDay(3),
    });
    expect(applied.budget.tasks.find((t) => t.title === 'File and e-verify')).toMatchObject({
      budgetMinutes: 30,
      dueDate: null,
    });
    // Assigned to Y: it is in Y's My tasks.
    const mine = (await http().get('/api/v1/timesheet/my-tasks').set(bearer(sy)).expect(200))
      .body as { taskId: string }[];
    expect(mine.map((t) => t.taskId)).toContain(made.taskId);
    // Again: the open tasks of the same name are not added twice; the budget stays.
    const again = (
      await http()
        .post(`/api/v1/timesheet/budgets/engagements/${eng2}/apply-template`)
        .set(bearer(pa))
        .send({ templateId: tpl.id })
        .expect(201)
    ).body as ApplyTaskTemplateResult;
    expect(again.created).toBe(0);
    expect(again.skipped).toEqual(['Collect Form 16 and AIS', 'File and e-verify']);
    expect(again.budget.budgetMinutes).toBe(90);
    // An inactive template is not applied.
    await http()
      .put('/api/v1/timesheet/task-templates')
      .set(bearer(hr))
      .send({ ...body, id: tpl.id, active: false })
      .expect(200);
    await http()
      .post(`/api/v1/timesheet/budgets/engagements/${eng2}/apply-template`)
      .set(bearer(mx))
      .send({ templateId: tpl.id })
      .expect(404);
  });
});
