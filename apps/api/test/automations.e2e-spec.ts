import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client } from 'pg';
import { FEATURE_FLAG, STRICT_FIRM_CHECKS, addDays } from '@hsdg/contracts';
import { seedIdentityFixtures } from './seed.helper';
import { createTestApp } from './create-test-app';
import { freshClient } from './fresh-client.helper';
import { AutomationsService } from '../src/modules/automations/automations.service';
import { FeatureFlagsService } from '../src/common/feature-flags/feature-flags.service';

/**
 * Automations AU-01 to AU-09 (docs/automations-plan.md).
 *
 * One engagement led by Partner A (Manager X its manager) with a GSTR-3B for
 * September, due 20 Oct 2026, prepared by Senior Y and not recorded.
 *   · AU-01: Senior Y is nudged "Filed? Record it" once a day; Manager X
 *     hears once it is days past due.
 *   · AU-02: recorded later as filed on 25 Oct, it is 5 days late by the filed
 *     date (₹250), whatever day it was recorded; Partner A hears once.
 *   · AU-03 / AU-09: the summaries are the MP's and partners' only; Partner B
 *     never sees Partner A's client by name.
 */
describe('Automations (e2e)', () => {
  let app: INestApplication;
  let su: Client;
  let automations: AutomationsService;
  const tokens = new Map<string, string>();
  const http = () => request(app.getHttpServer());
  const as = async (email: string) => {
    if (!tokens.has(email)) {
      const res = await http().post('/api/v1/auth/dev-token').send({ email }).expect(201);
      tokens.set(email, res.body.accessToken as string);
    }
    return { Authorization: `Bearer ${tokens.get(email)}` };
  };
  const MP = 'mp@dhvaj.in';
  const PA = 'partner.a@dhvaj.in';
  const PB = 'partner.b@dhvaj.in';
  const MX = 'manager.x@dhvaj.in';
  const SY = 'senior.y@dhvaj.in';

  const unique = (): string => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const istToday = (): string => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

  const employeeId = async (code: string): Promise<string> =>
    (
      await su.query<{ id: string }>(`SELECT id FROM hsdg.employees WHERE employee_code = $1`, [
        code,
      ])
    ).rows[0]!.id;
  const notes = async (employee: string, type: string) =>
    (
      await su.query<{ title: string; body: string; dedup_key: string }>(
        `SELECT n.title, n.body, n.dedup_key FROM hsdg.notifications n
           JOIN hsdg.employees e ON e.user_id = n.recipient_user_id
          WHERE e.id = $1 AND n.type = $2 ORDER BY n.created_at`,
        [employee, type],
      )
    ).rows;

  let eng: string;
  let inst: string;
  let clientName: string;
  let article: string;
  let managerX: string;
  let partnerA: string;
  let client: string;

  beforeAll(async () => {
    await seedIdentityFixtures();
    app = await createTestApp();
    automations = app.get(AutomationsService);
    su = new Client({ connectionString: process.env.DATABASE_SUPERUSER_URL });
    await su.connect();
    await su.query(`UPDATE hsdg.firm_settings SET strict_checks = '{}'::jsonb`);
    article = await employeeId('EMP006');
    managerX = await employeeId('EMP005');
    partnerA = await employeeId('EMP003');
    const mp = await as(MP);
    const entityId = await freshClient(
      (await http().get('/api/v1/entities?search=Bharat&limit=100').set(mp)).body.items[0]
        .id as string,
    );
    client = entityId;
    clientName = `AU Client ${unique()}`;
    await su.query(`UPDATE hsdg.entities SET legal_name = $2, display_name = $2 WHERE id = $1`, [
      entityId,
      clientName,
    ]);
    const serviceId = (await http().get('/api/v1/services?search=ITR_FILING&limit=100').set(mp))
      .body.items[0].id as string;
    eng = (
      await http()
        .post('/api/v1/engagements')
        .set(await as(PA))
        .send({
          entityId,
          serviceId,
          financialYear: '2026-27',
          periodLabel: `AU${unique()}`,
          status: 'accepted',
        })
        .expect(201)
    ).body.id as string;
    await su.query(
      `UPDATE hsdg.engagements SET engagement_partner_id = $2, engagement_manager_id = $3 WHERE id = $1`,
      [eng, partnerA, managerX],
    );
    await http()
      .post(`/api/v1/engagements/${eng}/team`)
      .set(mp)
      .send({ employeeId: await employeeId('EMP006'), roleOnEngagement: 'in_charge' })
      .expect(201);
    const code = `GST_GSTR3B_${unique()}`;
    const rule = await http()
      .post('/api/v1/compliance-rules')
      .set(mp)
      .send({ code, name: 'GSTR-3B', dueDateCategory: 'STATUTORY_RULE' })
      .expect(201);
    await http()
      .post(`/api/v1/compliance-rules/${rule.body.id}/versions`)
      .set(mp)
      .send({
        effectiveFrom: '2017-04-01',
        calculationBasis: 'period_end',
        offsetDays: 20,
        workingDayAdjustment: 'none',
      })
      .expect(201);
    inst = (
      await http()
        .post(`/api/v1/engagements/${eng}/compliance`)
        .set(await as(PA))
        .send({ complianceRuleCode: code, referenceDate: '2026-09-30' })
        .expect(201)
    ).body.id as string;
    const gstin = `19AAAC${unique().slice(-9)}`.slice(0, 15).padEnd(15, 'Z');
    const reg = await su.query<{ id: string }>(
      `INSERT INTO hsdg.entity_registrations (entity_id, registration_type, registration_number, state_code)
       VALUES ($1,'gstin',$2,'19') RETURNING id`,
      [entityId, gstin],
    );
    await su.query(
      `UPDATE hsdg.compliance_rule_versions SET stream = 'gst', section = 'summary', form_label = 'GSTR-3B'
        WHERE compliance_rule_id = $1`,
      [rule.body.id],
    );
    await su.query(`UPDATE hsdg.compliance_instances SET registration_id = $2 WHERE id = $1`, [
      inst,
      reg.rows[0]!.id,
    ]);
    await su.query(
      `UPDATE hsdg.compliance_instances
          SET section = 'summary', financial_year = '2026-27', period_key = '2026-09',
              period_start = '2026-09-01', period_end = '2026-09-30', statutory_deadline = '2026-10-20',
              form_label = 'GSTR-3B'
        WHERE id = $1`,
      [inst],
    );
    await su.query(
      `UPDATE hsdg.tasks SET assigned_to_employee_id = $2 WHERE source_compliance_instance_id = $1`,
      [inst, article],
    );
  });

  afterAll(async () => {
    await su?.query(`UPDATE hsdg.firm_settings SET strict_checks = $1::jsonb`, [
      JSON.stringify(STRICT_FIRM_CHECKS),
    ]);
    await su?.end();
    await app?.close();
  });

  it('AU-01: an unrecorded filing is on the leads’ lists, not another partner’s', async () => {
    const day = istToday();
    const mine = await http()
      .get(`/api/v1/automations/day-summary?day=${day}`)
      .set(await as(PA))
      .expect(200);
    expect(mine.body.unrecorded.map((u: { instanceId: string }) => u.instanceId)).toContain(inst);
    const theirs = await http()
      .get(`/api/v1/automations/day-summary?day=${day}`)
      .set(await as(PB))
      .expect(200);
    expect(JSON.stringify(theirs.body)).not.toContain(clientName);
  });

  it('AU-01: the preparer is nudged once a day, the manager once', async () => {
    // Monday 21 Dec 2026, 10:30 IST.
    const monday = new Date('2026-12-21T05:00:00Z');
    await automations.run(monday);
    await automations.run(monday);
    const nudges = (await notes(article, 'filing_unrecorded')).filter(
      (n) => n.dedup_key === 'filing_unrecorded:2026-12-21',
    );
    expect(nudges).toHaveLength(1);
    expect(nudges[0]!.title).toMatch(/^Filed\? Record/);
    expect(nudges[0]!.body).toContain(clientName);
    expect(nudges[0]!.body).toContain('late fees go by that date');
    const boss = (await notes(managerX, 'filing_unrecorded')).filter(
      (n) => n.dedup_key === `filing_unrecorded_escalated:${inst}`,
    );
    expect(boss).toHaveLength(1);
    expect(boss[0]!.title).toContain(clientName);
  });

  it('AU-04: a teammate adds the client’s WhatsApp number from the pop-up, once', async () => {
    const sy = await as(SY);
    await http()
      .put(`/api/v1/entities/${client}/whatsapp-number`)
      .set(sy)
      .send({ phone: '12' })
      .expect(400);
    const res = await http()
      .put(`/api/v1/entities/${client}/whatsapp-number`)
      .set(sy)
      .send({ phone: '98100 00001' })
      .expect(200);
    expect(res.body).toEqual({ entityId: client, phone: '919810000001' });
    await http()
      .put(`/api/v1/entities/${client}/whatsapp-number`)
      .set(sy)
      .send({ phone: '+91 98100-00001' })
      .expect(200);
    const rows = await su.query<{ n: string }>(
      `SELECT count(*) AS n FROM hsdg.entity_contacts WHERE entity_id = $1 AND phone = '+919810000001'`,
      [client],
    );
    expect(Number(rows.rows[0]!.n)).toBe(1);
    // Another office's partner, not on the client's team, cannot.
    const other = await http()
      .put(`/api/v1/entities/${client}/whatsapp-number`)
      .set(await as(PB))
      .send({ phone: '98100 00002' });
    expect([403, 404]).toContain(other.status);
    // The chase now offers WhatsApp, and a reminder carries the client for the pop-up.
    const chase = await http()
      .get(`/api/v1/compliance-instances/${inst}/client-chase`)
      .set(sy)
      .expect(200);
    expect(chase.body.canWhatsapp).toBe(true);
    const audit = await su.query(
      `SELECT 1 FROM hsdg.audit_events WHERE object_id = $1::text AND action = 'entity.whatsapp_number_set'`,
      [client],
    );
    expect(audit.rowCount).toBeGreaterThan(0);
  });

  it('AU-06: waiting on the client — WhatsApp at day 3, a call at day 5, closed when it arrives', async () => {
    const dep = await su.query<{ id: string }>(
      `INSERT INTO hsdg.client_dependencies
         (engagement_id, requested_info, responsible_employee_id, request_date, status, compliance_instance_id)
       VALUES ($1, 'Bank statement', $2, '2026-12-17', 'pending', $3) RETURNING id`,
      [eng, article, inst],
    );
    // Only this client's follow-ups: other suites leave their own behind.
    const ours = async (): Promise<string[]> =>
      (await notes(article, 'client_follow_up'))
        .map((n) => n.title)
        .filter((t) => t.includes(clientName));
    const openOurs = async (who: Record<string, string>) =>
      (await http().get('/api/v1/automations/follow-ups').set(who).expect(200)).body.filter(
        (f: { instanceId: string }) => f.instanceId === inst,
      );
    // 21 Dec is day 4: the WhatsApp step, once.
    await automations.run(new Date('2026-12-21T05:10:00Z'));
    await automations.run(new Date('2026-12-21T05:20:00Z'));
    expect(await ours()).toEqual([`Send a WhatsApp reminder to ${clientName}`]);
    // 22 Dec is day 5: the call, with the number added in AU-04.
    await automations.run(new Date('2026-12-22T05:00:00Z'));
    expect(await ours()).toEqual([
      `Send a WhatsApp reminder to ${clientName}`,
      `Call ${clientName} — ${clientName}, +919810000001`,
    ]);

    const sy = await as(SY);
    const open = await openOurs(sy);
    expect(open.map((f: { step: string }) => f.step).sort()).toEqual(['call', 'whatsapp']);
    const call = open.find((f: { step: string }) => f.step === 'call');
    expect(call).toMatchObject({
      instanceId: inst,
      waitingSince: '2026-12-17',
      waitingOn: 'Bank statement',
    });
    // Someone else cannot close it; the assignee can.
    await http()
      .post(`/api/v1/automations/follow-ups/${call.id}/done`)
      .set(await as(MX))
      .expect(404);
    await http().post(`/api/v1/automations/follow-ups/${call.id}/done`).set(sy).expect(204);

    // The data arrives: the WhatsApp step closes and nothing more is raised.
    await su.query(
      `UPDATE hsdg.client_dependencies SET status = 'received', received_date = '2026-12-22' WHERE id = $1`,
      [dep.rows[0]!.id],
    );
    await automations.run(new Date('2026-12-22T05:30:00Z'));
    expect(await ours()).toHaveLength(2);
    expect(await openOurs(sy)).toEqual([]);
    const chase = await su.query<{ step: string; done_reason: string }>(
      `SELECT step, done_reason FROM hsdg.client_chase_steps WHERE compliance_instance_id = $1 ORDER BY step`,
      [inst],
    );
    expect(chase.rows).toEqual([
      { step: 'call', done_reason: 'called' },
      { step: 'whatsapp', done_reason: 'data_received' },
    ]);
  });

  it('AU-02: recorded today as filed on 25 Oct, it is 5 days late by the filed date', async () => {
    // Other suites file late for Partner A too: only what this filing adds counts.
    const toldBefore = (await notes(partnerA, 'filing_late')).length;
    const res = await http()
      .post(`/api/v1/compliance-instances/${inst}/lodge`)
      .set(await as(SY))
      .send({ filedOn: '2026-10-25', isNil: false })
      .expect(201);
    expect(res.body.filing).toMatchObject({ filedOn: '2026-10-25', isLate: true, daysLate: 5 });
    expect(res.body.filing.recordedDaysAfter).toBeGreaterThan(1);
    // The hint now runs to the filed date, not to today.
    const ws = (
      await http()
        .get(`/api/v1/compliance-instances/${inst}`)
        .set(await as(PA))
        .expect(200)
    ).body;
    expect(ws.instance.lateCharges).toMatchObject({ daysLate: 5, lateFee: 250 });
    const late = (await notes(partnerA, 'filing_late')).slice(toldBefore);
    expect(late).toHaveLength(1);
    expect(late[0]!.title).toContain('filed 5 days late');
    expect(late[0]!.body).toContain('₹250');
    // No longer unrecorded.
    const day = istToday();
    const mine = await http()
      .get(`/api/v1/automations/day-summary?day=${day}`)
      .set(await as(PA))
      .expect(200);
    expect(mine.body.unrecorded.map((u: { instanceId: string }) => u.instanceId)).not.toContain(
      inst,
    );
  });

  it('AU-03: the day summary names the filing for its partner, never for another', async () => {
    const day = istToday();
    const mine = (
      await http()
        .get(`/api/v1/automations/day-summary?day=${day}`)
        .set(await as(PA))
        .expect(200)
    ).body;
    const senior = mine.people.find((p: { fullName: string }) => /Senior Y/i.test(p.fullName));
    expect(senior?.filings.filter((f: { client: string }) => f.client === clientName)).toEqual([
      expect.objectContaining({ client: clientName, form: 'GSTR-3B', periodKey: '2026-09' }),
    ]);
    expect(mine.body).toContain('filed GSTR-3B Sep 2026');
    const theirs = (
      await http()
        .get(`/api/v1/automations/day-summary?day=${day}`)
        .set(await as(PB))
        .expect(200)
    ).body;
    expect(JSON.stringify(theirs)).not.toContain(clientName);
    const all = (
      await http()
        .get(`/api/v1/automations/day-summary?day=${day}`)
        .set(await as(MP))
        .expect(200)
    ).body;
    expect(JSON.stringify(all)).toContain(clientName);
  });

  it('AU-03 / AU-09: managers and articles are refused', async () => {
    for (const who of [MX, SY]) {
      await http()
        .get('/api/v1/automations/day-summary')
        .set(await as(who))
        .expect(403);
      await http()
        .get('/api/v1/automations/week-summary')
        .set(await as(who))
        .expect(403);
    }
  });

  it('AU-03: the 6:30 summary goes to the MP and partners once', async () => {
    const evening = new Date('2026-12-21T13:15:00Z'); // 18:45 IST, Monday
    await automations.run(evening);
    await automations.run(evening);
    for (const id of [await employeeId('EMP001'), partnerA]) {
      const got = (await notes(id, 'day_summary')).filter(
        (n) => n.dedup_key === 'day_summary:2026-12-21',
      );
      expect(got).toHaveLength(1);
      expect(got[0]!.title).toMatch(/^Today: /);
    }
    expect((await notes(managerX, 'day_summary')).length).toBe(0);
    // Monday also brings last week's summary.
    const week = (await notes(partnerA, 'week_summary')).filter(
      (n) => n.dedup_key === 'week_summary:2026-12-14',
    );
    expect(week).toHaveLength(1);
  });

  it('AU-07: the engagement letter and the KYC review are reminded at 30 and 7 days, once', async () => {
    const pa = await as(PA);
    const today = istToday();
    const validUntil = addDays(today, 20);
    const upd = await http()
      .patch(`/api/v1/engagements/${eng}`)
      .set(pa)
      .send({
        mandateLetterReference: 'EL/26/07',
        mandateLetterDate: '2026-04-01',
        mandateLetterValidUntil: validUntil,
      })
      .expect(200);
    expect(upd.body.mandateLetterValidUntil).toBe(validUntil);
    await su.query(
      `INSERT INTO hsdg.client_kyc (entity_id, status, pan_verified, risk_rating,
                                    reviewed_by_employee_id, reviewed_on, next_review_on)
       VALUES ($1, 'complete', true, 'low', $3, '2025-01-01', $2)
       ON CONFLICT (entity_id) DO UPDATE SET status = 'complete', pan_verified = true,
         risk_rating = 'low', reviewed_by_employee_id = $3, reviewed_on = '2025-01-01',
         next_review_on = $2`,
      [client, addDays(today, 5), partnerA],
    );

    const mp = await as(MP);
    const first = await http().post('/api/v1/notifications/scan').set(mp).expect(201);
    expect(first.body.letterExpiring).toBeGreaterThanOrEqual(1);
    const letters = await notes(partnerA, 'engagement_letter_expiring');
    const mine = letters.filter((n) =>
      n.dedup_key.startsWith(`engagement_letter_expiring:${eng}:`),
    );
    expect(mine).toHaveLength(1);
    expect(mine[0]!.dedup_key).toBe(`engagement_letter_expiring:${eng}:${validUntil}:30`);
    expect(mine[0]!.title).toBe(`Engagement letter expires in 20 days — ${clientName}`);

    const office = await su.query<{ code: string }>(
      `SELECT o.code FROM hsdg.entities e JOIN hsdg.offices o ON o.id = e.home_office_id WHERE e.id = $1`,
      [client],
    );
    const kycOn = app
      .get(FeatureFlagsService)
      .isOnFor(FEATURE_FLAG.clientKyc, office.rows[0]?.code);
    const kyc = (await notes(partnerA, 'kyc_expiring')).filter((n) =>
      n.dedup_key.startsWith(`kyc_expiring:${client}:`),
    );
    expect(kyc).toHaveLength(kycOn ? 1 : 0);
    if (kycOn) expect(kyc[0]!.dedup_key).toBe(`kyc_expiring:${client}:${addDays(today, 5)}:7`);

    // Run again: nothing new.
    await http().post('/api/v1/notifications/scan').set(mp).expect(201);
    expect(
      (await notes(partnerA, 'engagement_letter_expiring')).filter((n) =>
        n.dedup_key.startsWith(`engagement_letter_expiring:${eng}:`),
      ),
    ).toHaveLength(1);

    // The register lists it as expiring.
    const reg = await http().get('/api/v1/automations/engagement-letters').set(pa).expect(200);
    const row = reg.body.find((r: { engagementId: string }) => r.engagementId === eng);
    expect(row).toMatchObject({
      reference: 'EL/26/07',
      validUntil,
      daysLeft: 20,
      state: 'expiring',
    });
  });

  it('AU-08: approved leave sends the manager what falls due, moves just that, reminds once on day one', async () => {
    const mp = await as(MP);
    const sy = await as(SY);
    // A Monday–Tuesday 8 to 14 days ahead (inside the card's 30-day window).
    let fromDay = addDays(istToday(), 8);
    while (new Date(`${fromDay}T00:00:00Z`).getUTCDay() !== 1) fromDay = addDays(fromDay, 1);
    const toDay = addDays(fromDay, 1);
    await su.query(
      `UPDATE hsdg.leave_requests SET status = 'cancelled'
        WHERE employee_id = $1 AND status IN ('pending', 'approved')
          AND from_day <= $3 AND to_day >= $2`,
      [article, fromDay, toDay],
    );
    const task = async (title: string, due: string): Promise<string> =>
      (
        await su.query<{ id: string }>(
          `INSERT INTO hsdg.tasks (engagement_id, title, assigned_to_employee_id, status, due_date)
           VALUES ($1, $2, $3, 'todo', $4) RETURNING id`,
          [eng, title, article, due],
        )
      ).rows[0]!.id;
    const during = await task(`AU8 during ${unique()}`, fromDay);
    const after = await task(`AU8 after ${unique()}`, addDays(toDay, 10));

    const leave = await http()
      .post('/api/v1/attendance/leave')
      .set(sy)
      .send({ type: 'unpaid', fromDay, toDay, reason: 'Family function' })
      .expect(201);
    const leaveId = leave.body.id as string;
    // The firm admin decides it, so the notice reaches Senior Y's manager (the
    // MP). When the manager approves it themselves they get no notice — they
    // see the same list on the approvals page.
    await http()
      .post(`/api/v1/attendance/leave/${leaveId}/decide`)
      .set(await as('admin@dhvaj.in'))
      .send({ approve: true })
      .expect(200);

    const mpId = await employeeId('EMP001');
    const told = (await notes(mpId, 'leave_handover')).filter(
      (n) => n.dedup_key === `leave_handover:${leaveId}`,
    );
    expect(told).toHaveLength(1);
    expect(told[0]!.title).toMatch(/^Senior Y is on leave .* — \d+ items? due$/);
    expect(told[0]!.body).toContain(clientName);

    const card = await http().get('/api/v1/automations/leave-handovers').set(mp).expect(200);
    const mine = card.body.find((l: { leaveId: string }) => l.leaveId === leaveId);
    expect(mine).toMatchObject({ employeeName: 'Senior Y', fromDay, toDay, days: 2 });
    const ids = mine.items.map((i: { taskId: string }) => i.taskId);
    expect(ids).toContain(during);
    expect(ids).not.toContain(after);
    expect(mine.items.find((i: { taskId: string }) => i.taskId === during)).toMatchObject({
      kind: 'task',
      client: clientName,
      dueOn: fromDay,
      role: 'doer',
    });
    // Not Partner B's to look after, nor Senior Y's own.
    for (const who of [PB, SY]) {
      const other = await http()
        .get('/api/v1/automations/leave-handovers')
        .set(await as(who))
        .expect(200);
      expect(other.body.map((l: { leaveId: string }) => l.leaveId)).not.toContain(leaveId);
    }

    // Day one, 10:00 IST: still theirs, so one reminder — and only one.
    const dayOne = new Date(`${fromDay}T04:30:00.000Z`);
    expect((await automations.run(dayOne)).leaveHandovers).toBeGreaterThanOrEqual(1);
    await automations.run(dayOne);
    const start = (await notes(mpId, 'leave_handover')).filter(
      (n) => n.dedup_key === `leave_handover_start:${leaveId}`,
    );
    expect(start).toHaveLength(1);
    expect(start[0]!.title).toMatch(
      /^Senior Y is on leave from today — \d+ items? still with them$/,
    );

    // Move just the leave's items: the later task stays with Senior Y.
    const moved = await http()
      .post('/api/v1/people/admin/move-work')
      .set(mp)
      .send({ fromEmployeeId: article, toEmployeeId: managerX, reason: 'On leave', taskIds: ids })
      .expect(201);
    expect(moved.body.assigned).toBe(ids.length);
    const owners = await su.query<{ id: string; assigned_to_employee_id: string }>(
      `SELECT id, assigned_to_employee_id FROM hsdg.tasks WHERE id = ANY ($1::uuid[])`,
      [[during, after]],
    );
    expect(owners.rows.find((r) => r.id === during)!.assigned_to_employee_id).toBe(managerX);
    expect(owners.rows.find((r) => r.id === after)!.assigned_to_employee_id).toBe(article);
    const again = await http().get('/api/v1/automations/leave-handovers').set(mp).expect(200);
    expect(again.body.find((l: { leaveId: string }) => l.leaveId === leaveId).items).toHaveLength(
      0,
    );
  });

  it('AU-09: the week summary in numbers', async () => {
    const res = await http()
      .get('/api/v1/automations/week-summary')
      .set(await as(PA))
      .expect(200);
    expect(res.body.summary.scope).toBe('lead');
    expect(typeof res.body.summary.minutes).toBe('number');
    expect(res.body.body).toContain('Past due with no filing record');
  });
});
