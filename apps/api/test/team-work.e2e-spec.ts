import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client } from 'pg';
import { seedIdentityFixtures } from './seed.helper';
import { createTestApp } from './create-test-app';
import { freshClient } from './fresh-client.helper';

/**
 * Change list 13 — Team work. Who sees whom, and how much:
 *
 *   Partner P1 ← Manager M ← Article A          (P1's tree)
 *   Partner P2 ← Article X, Article O           (P2's tree)
 *
 *   E1: P1 is Engagement Partner, M the Manager; A and X on the team.
 *   E2: P2 is Engagement Partner; A on the team.
 *
 * P1 sees M and A (reportees) and X (works on P1's client), not O. On A's page
 * P1 sees A's E1 work in full and A's E2 work only as counts — never E2's
 * client or task names. M sees A the same way. The MP sees everyone and
 * everything, and so does an administrator (less the unbilled value, a fee
 * figure, when that is their only role). An article, HR and the Accountant
 * are refused.
 */
describe('Team work (e2e, change list 13)', () => {
  let app: INestApplication;
  let su: Client;
  const tag = Date.now().toString().slice(-7);
  let seq = 0;

  type Person = { employeeId: string; email: string; name: string };
  let P1: Person, P2: Person, M: Person, A: Person, X: Person, O: Person;
  let e1: string, e2: string, e2Client: string;
  const e1Task = `Reconcile 26AS ${tag}`;
  const e2Task = `Secret E2 work ${tag}`;

  const http = () => request(app.getHttpServer());
  const tokens = new Map<string, string>();
  const as = async (who: { email: string }) => {
    if (!tokens.has(who.email)) {
      const res = await http()
        .post('/api/v1/auth/dev-token')
        .send({ email: who.email })
        .expect(201);
      tokens.set(who.email, res.body.accessToken as string);
    }
    return { Authorization: `Bearer ${tokens.get(who.email)}` };
  };
  const MP = { email: 'mp@dhvaj.in' };

  async function person(
    name: string,
    grade: 'partner' | 'manager' | 'article' | 'staff',
    reportsTo: string | null,
    roles: string[] = [grade],
  ): Promise<Person> {
    const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${tag}@dhvaj.in`;
    const u = await su.query<{ id: string }>(
      `INSERT INTO hsdg.users (email, display_name, primary_office_id)
       SELECT $1, $2, id FROM hsdg.offices WHERE code = 'NORTH' RETURNING id`,
      [email, name],
    );
    const userId = u.rows[0]!.id;
    await su.query(
      `INSERT INTO hsdg.user_roles (user_id, role_id)
       SELECT $1, id FROM hsdg.roles WHERE slug = ANY ($2::text[])`,
      [userId, roles],
    );
    const e = await su.query<{ id: string }>(
      `INSERT INTO hsdg.employees
         (employee_code, full_name, grade_id, primary_office_id, date_of_joining, user_id, reports_to_id)
       SELECT $1, $2, (SELECT id FROM hsdg.grades WHERE slug = $3), o.id, '2024-01-01', $4, $5
         FROM hsdg.offices o WHERE o.code = 'NORTH' RETURNING id`,
      [`TW${tag}${++seq}`, name, grade, userId, reportsTo],
    );
    return { employeeId: e.rows[0]!.id, email, name };
  }

  type Row = {
    employeeId: string;
    fullName: string;
    reportee: boolean;
    openTasks: number;
    overdueTasks: number;
    roles: string[];
  };
  type Page = {
    scope: 'all' | 'lead';
    tasks: { open: number; overdue: number };
    other: { open: number; overdue: number; engagements: number } | null;
    openTasks: Array<{
      title: string;
      status: string;
      entityName: string;
      engagementId: string;
      href: string;
    }>;
    engagements: Array<{ engagementId: string; entityName: string; role: string }>;
    unbilled: { minutes: number; value: number } | null;
    next30: unknown[];
    from: string;
    to: string;
  };

  const list = async (who: { email: string }): Promise<Row[]> =>
    (
      await http()
        .get('/api/v1/team-work/people')
        .set(await as(who))
        .expect(200)
    ).body.rows as Row[];

  const page = async (who: { email: string }, p: Person, period = 'month') => {
    const res = await http()
      .get(`/api/v1/team-work/people/${p.employeeId}?period=${period}`)
      .set(await as(who));
    return res;
  };

  beforeAll(async () => {
    await seedIdentityFixtures();
    app = await createTestApp();
    su = new Client({ connectionString: process.env.DATABASE_SUPERUSER_URL });
    await su.connect();
    const mp = await as(MP);
    const pa = await as({ email: 'partner.a@dhvaj.in' });
    const first = async (path: string) =>
      (await http().get(path).set(mp).expect(200)).body.items[0].id as string;
    const bharat = await first('/api/v1/entities?search=Bharat&limit=100');
    const serviceId = await first('/api/v1/services?search=ITR_FILING&limit=100');
    const engagement = async (entityId: string, label: string) =>
      (
        await http()
          .post('/api/v1/engagements')
          .set(pa)
          .send({
            entityId,
            serviceId,
            financialYear: '2026-27',
            periodLabel: label,
            status: 'accepted',
          })
          .expect(201)
      ).body.id as string;
    e1 = await engagement(await freshClient(bharat), `TW1${tag}`);
    e2Client = await freshClient(bharat);
    e2 = await engagement(e2Client, `TW2${tag}`);

    P1 = await person(`TW Partner One ${tag}`, 'partner', null);
    P2 = await person(`TW Partner Two ${tag}`, 'partner', null);
    M = await person(`TW Manager ${tag}`, 'manager', P1.employeeId);
    A = await person(`TW Article A ${tag}`, 'article', M.employeeId);
    X = await person(`TW Article X ${tag}`, 'article', P2.employeeId);
    O = await person(`TW Article O ${tag}`, 'article', P2.employeeId);

    await su.query(
      `UPDATE hsdg.engagements SET engagement_partner_id = $2, engagement_manager_id = $3 WHERE id = $1`,
      [e1, P1.employeeId, M.employeeId],
    );
    await su.query(
      `UPDATE hsdg.engagements SET engagement_partner_id = $2, engagement_manager_id = NULL WHERE id = $1`,
      [e2, P2.employeeId],
    );
    await su.query(
      `INSERT INTO hsdg.engagement_team (engagement_id, employee_id, role_on_engagement)
       VALUES ($1, $3, 'member'), ($1, $4, 'member'), ($2, $3, 'member')
       ON CONFLICT DO NOTHING`,
      [e1, e2, A.employeeId, X.employeeId],
    );
    // A has one overdue task on each engagement; X one on E1.
    await http()
      .post(`/api/v1/engagements/${e1}/tasks`)
      .set(await as(P1))
      .send({ title: e1Task, assignedToEmployeeId: A.employeeId, dueDate: '2026-01-15' })
      .expect(201);
    await http()
      .post(`/api/v1/engagements/${e2}/tasks`)
      .set(await as(P2))
      .send({ title: e2Task, assignedToEmployeeId: A.employeeId, dueDate: '2026-01-15' })
      .expect(201);
    await http()
      .post(`/api/v1/engagements/${e1}/tasks`)
      .set(await as(P1))
      .send({ title: `X on E1 ${tag}`, assignedToEmployeeId: X.employeeId })
      .expect(201);
  });

  afterAll(async () => {
    await su?.end();
    await app?.close();
  });

  it('a partner sees their reportees and the people on their clients, nobody else', async () => {
    const rows = await list(P1);
    const ids = new Map(rows.map((r) => [r.employeeId, r]));
    expect(ids.get(M.employeeId)?.reportee).toBe(true);
    expect(ids.get(A.employeeId)?.reportee).toBe(true);
    expect(ids.get(X.employeeId)?.reportee).toBe(false);
    expect(ids.has(O.employeeId)).toBe(false);
    expect(ids.has(P2.employeeId)).toBe(false);
    expect(ids.has(P1.employeeId)).toBe(false);
    // A's counts cover all their work (E1 and E2), as counts.
    expect(ids.get(A.employeeId)).toMatchObject({ openTasks: 2, overdueTasks: 2 });
  });

  it('on a reportee’s page: their work on my clients in full, the rest only as counts', async () => {
    const res = await page(P1, A);
    expect(res.status).toBe(200);
    const body = res.body as Page;
    expect(body.scope).toBe('lead');
    expect(body.tasks).toMatchObject({ open: 2, overdue: 2 });
    expect(body.openTasks.map((t) => t.title)).toEqual([e1Task]);
    expect(body.openTasks[0]!.engagementId).toBe(e1);
    expect(body.openTasks[0]!.href).toContain(`/engagements/${e1}`);
    expect(body.other).toMatchObject({ open: 1, overdue: 1, engagements: 1 });
    expect(body.engagements.map((g) => g.engagementId)).toEqual([e1]);
    // Nothing of E2 by name: not its task, not its client.
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(e2Task);
    expect(text).not.toContain(e2);
    const e2Name = (
      await su.query<{ legal: string; shown: string }>(
        `SELECT legal_name AS legal, COALESCE(display_name, legal_name) AS shown
           FROM hsdg.entities WHERE id = $1`,
        [e2Client],
      )
    ).rows[0]!;
    expect(text).not.toContain(e2Name.legal);
    expect(text).not.toContain(e2Name.shown);
  });

  it('someone else’s person is not found; a bad period is refused', async () => {
    expect((await page(P1, O)).status).toBe(404);
    expect((await page(P1, A, 'decade')).status).toBe(400);
    for (const p of ['week', 'quarter', 'fy']) {
      const res = await page(P1, A, p);
      expect(res.status).toBe(200);
      expect((res.body as Page).from <= (res.body as Page).to).toBe(true);
    }
  });

  it('a manager sees their reportees the same way', async () => {
    const rows = await list(M);
    expect(rows.find((r) => r.employeeId === A.employeeId)?.reportee).toBe(true);
    expect(rows.some((r) => r.employeeId === O.employeeId)).toBe(false);
    const body = (await page(M, A)).body as Page;
    expect(body.openTasks.map((t) => t.title)).toEqual([e1Task]);
    expect(JSON.stringify(body)).not.toContain(e2Task);
  });

  it('the other partner sees A only through their own client', async () => {
    const rows = await list(P2);
    expect(rows.find((r) => r.employeeId === A.employeeId)?.reportee).toBe(false);
    const body = (await page(P2, A)).body as Page;
    expect(body.openTasks.map((t) => t.title)).toEqual([e2Task]);
    expect(JSON.stringify(body)).not.toContain(e1Task);
  });

  it('the Managing Partner sees everyone and everything', async () => {
    const ids = new Set((await list(MP)).map((r) => r.employeeId));
    for (const p of [P1, P2, M, A, X, O]) expect(ids.has(p.employeeId)).toBe(true);
    const body = (await page(MP, A)).body as Page;
    expect(body.scope).toBe('all');
    expect(body.other).toBeNull();
    expect(body.openTasks.map((t) => t.title).sort()).toEqual([e1Task, e2Task].sort());
  });

  it('an article is refused', async () => {
    await http()
      .get('/api/v1/team-work/people')
      .set(await as(A))
      .expect(403);
    expect((await page(A, X)).status).toBe(403);
  });

  it('downloads the list as Excel', async () => {
    const res = await http()
      .get('/api/v1/team-work/people/export')
      .set(await as(P1))
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(res.headers['content-disposition']).toContain('team-work-');
    expect((res.body as Buffer).subarray(0, 2).toString()).toBe('PK');
  });

  it('"done" counts the filings a person lodged, each piece of work once', async () => {
    const F = await person(`TW Filer ${tag}`, 'article', M.employeeId);
    const figures = async (who: { email: string }) => {
      const body = (await page(who, F)).body as {
        tasks: { doneInPeriod: number };
        doneInPeriod: number;
        other: { doneInPeriod: number } | null;
        lodged: unknown[];
      };
      return {
        tasks: body.tasks.doneInPeriod,
        done: body.doneInPeriod,
        other: body.other?.doneInPeriod ?? null,
        listed: body.lodged.length,
        month: (
          (await list(who)).find((r) => r.employeeId === F.employeeId) as Row & {
            doneThisMonth: number;
          }
        ).doneThisMonth,
      };
    };
    expect(await figures(MP)).toEqual({ tasks: 0, done: 0, other: null, listed: 0, month: 0 });

    // F lodges one filing on E1 (P1's) and one on E2 (P2's); neither task is theirs.
    const lodge = async (eng: string, arn: string): Promise<string> => {
      const { rows } = await su.query<{ instance: string }>(
        `WITH ci AS (
           INSERT INTO hsdg.compliance_instances
             (engagement_id, compliance_rule_id, compliance_rule_version_id, reference_date,
              statutory_deadline, internal_sla_date)
           SELECT $1, cr.id, v.id, '2026-11-01', '2026-12-20', '2026-12-15'
             FROM hsdg.compliance_rules cr
             JOIN hsdg.compliance_rule_versions v ON v.compliance_rule_id = cr.id
            WHERE cr.code = 'GSTR3B_MONTHLY' AND v.stream IS NULL LIMIT 1
           RETURNING id, engagement_id, compliance_rule_id)
         INSERT INTO hsdg.filing_records
           (compliance_instance_id, engagement_id, compliance_rule_id, reference_kind,
            reference_no, filed_on, filed_by_employee_id)
         SELECT ci.id, ci.engagement_id, ci.compliance_rule_id, 'arn', $3,
                (now() AT TIME ZONE 'Asia/Kolkata')::date, $2 FROM ci
         RETURNING compliance_instance_id AS instance`,
        [eng, F.employeeId, arn],
      );
      return rows[0]!.instance;
    };
    // The firm's checks (an acknowledgement on every lodging) are off for these inserts only.
    await su.query('BEGIN');
    const { rows: firm } = await su.query<{ strict_checks: object }>(
      `SELECT strict_checks FROM hsdg.firm_settings`,
    );
    await su.query(`UPDATE hsdg.firm_settings SET strict_checks = '{}'::jsonb`);
    const onE1 = await lodge(e1, 'AA0711261234567');
    await lodge(e2, 'AA0711261234568');
    await su.query(`UPDATE hsdg.firm_settings SET strict_checks = $1::jsonb`, [
      JSON.stringify(firm[0]!.strict_checks),
    ]);
    await su.query('COMMIT');
    expect(await figures(MP)).toEqual({ tasks: 0, done: 2, other: null, listed: 2, month: 2 });
    // P1 leads E1 only: E2's filing reaches them as a count.
    expect(await figures(P1)).toEqual({ tasks: 0, done: 2, other: 1, listed: 1, month: 2 });

    // The E1 filing's own task, finished by F: still one piece of work.
    await su.query(
      `INSERT INTO hsdg.engagement_team (engagement_id, employee_id, role_on_engagement)
       VALUES ($1, $2, 'member')`,
      [e1, F.employeeId],
    );
    const { body: own } = await http()
      .post(`/api/v1/engagements/${e1}/tasks`)
      .set(await as(P1))
      .send({ title: `F's filing ${tag}`, assignedToEmployeeId: F.employeeId })
      .expect(201);
    await su.query(
      `UPDATE hsdg.tasks SET source_compliance_instance_id = $2, status = 'done', completed_at = now()
        WHERE id = $1`,
      [own.id, onE1],
    );
    expect(await figures(MP)).toEqual({ tasks: 1, done: 2, other: null, listed: 2, month: 2 });

    // A filing taken back no longer counts; the finished task still does.
    await su.query(
      `UPDATE hsdg.filing_records SET undone_at = now(), undone_by_employee_id = $1, undo_reason = 'Wrong month' WHERE filed_by_employee_id = $1`,
      [F.employeeId],
    );
    expect(await figures(MP)).toEqual({ tasks: 1, done: 1, other: null, listed: 0, month: 1 });
  });

  describe('administrators read it firm-wide', () => {
    let admin: Person, adminHr: Person, adminPartner: Person;
    const startedLate = `Started, due later ${tag}`;
    const startedNoDate = `Paused, no due date ${tag}`;

    /** Everything on A's page by name: both partners' clients, tasks and engagements. */
    const expectInFull = async (body: Page) => {
      expect(body.scope).toBe('all');
      expect(body.other).toBeNull();
      expect(body.openTasks.map((t) => t.title)).toEqual(expect.arrayContaining([e1Task, e2Task]));
      expect(body.engagements.map((g) => g.engagementId).sort()).toEqual([e1, e2].sort());
      // Engagement rows show the client's display name, task rows its legal name (as My Work does).
      const { rows } = await su.query<{ id: string; shown: string; legal: string }>(
        `SELECT g.id, COALESCE(en.display_name, en.legal_name) AS shown, en.legal_name AS legal
           FROM hsdg.engagements g JOIN hsdg.entities en ON en.id = g.entity_id
          WHERE g.id = ANY ($1::uuid[])`,
        [[e1, e2]],
      );
      expect(rows).toHaveLength(2);
      for (const { id, shown, legal } of rows) {
        expect(body.engagements.find((g) => g.engagementId === id)?.entityName).toBe(shown);
        expect(body.openTasks.find((t) => t.engagementId === id)?.entityName).toBe(legal);
      }
    };

    beforeAll(async () => {
      admin = await person(`TW Admin ${tag}`, 'staff', null, ['admin']);
      adminHr = await person(`TW Admin HR ${tag}`, 'staff', null, ['admin', 'hr']);
      adminPartner = await person(`TW Admin Partner ${tag}`, 'partner', null, ['admin', 'partner']);

      // Two started tasks that a plain due-date order would put last.
      for (const [title, dueDate, status] of [
        [startedLate, '2027-03-31', 'in_progress'],
        [startedNoDate, undefined, 'paused'],
      ] as const) {
        const { body } = await http()
          .post(`/api/v1/engagements/${e1}/tasks`)
          .set(await as(P1))
          .send({ title, assignedToEmployeeId: A.employeeId, dueDate })
          .expect(201);
        await su.query(`UPDATE hsdg.tasks SET status = $2 WHERE id = $1`, [body.id, status]);
      }

      // A's unbilled time at 1,000 an hour: 2 h on E1, 3 h on E2.
      await su.query(
        `INSERT INTO hsdg.employee_rates
           (employee_id, cost_rate_per_hour, charge_out_rate_per_hour, effective_from)
         VALUES ($1, 400, 1000, '2024-01-01')`,
        [A.employeeId],
      );
      await su.query(
        `INSERT INTO hsdg.engagement_time_entries
           (engagement_id, employee_id, started_at, ended_at, duration_seconds, stopped_reason)
         SELECT x.eng, $1, x.s, x.s + make_interval(hours => x.h), x.h * 3600, 'manual'
           FROM (VALUES ($2::uuid, now() - interval '30 hours', 2),
                        ($3::uuid, now() - interval '26 hours', 3)) AS x(eng, s, h)`,
        [A.employeeId, e1, e2],
      );
    });

    it('an administrator lists everyone and opens anyone in full, without the unbilled value', async () => {
      const ids = new Set((await list(admin)).map((r) => r.employeeId));
      for (const p of [P1, P2, M, A, X, O]) expect(ids.has(p.employeeId)).toBe(true);
      const res = await page(admin, A);
      expect(res.status).toBe(200);
      await expectInFull(res.body as Page);
      expect((res.body as Page).unbilled).toBeNull();
      // Anyone, not only people with work: O has none.
      const o = await page(admin, O);
      expect(o.status).toBe(200);
      expect((o.body as Page).openTasks).toEqual([]);
      await http()
        .get('/api/v1/team-work/people/export')
        .set(await as(admin))
        .expect(200);
    });

    it('an administrator who is also HR loses nothing to the desk-role policies', async () => {
      const plain = (await page(admin, A)).body as Page;
      const both = (await page(adminHr, A)).body as Page;
      await expectInFull(both);
      expect(both.unbilled).toBeNull();
      expect(both.openTasks).toEqual(plain.openTasks);
      expect(both.engagements).toEqual(plain.engagements);
      const ids = new Set((await list(adminHr)).map((r) => r.employeeId));
      for (const p of [P1, P2, M, A, X, O]) expect(ids.has(p.employeeId)).toBe(true);
    });

    it('the unbilled value: the Managing Partner and an administrator who is a partner read all of it, a partner only their own engagements’', async () => {
      const all = { minutes: 300, value: 5000 };
      expect(((await page(MP, A)).body as Page).unbilled).toEqual(all);
      const body = (await page(adminPartner, A)).body as Page;
      await expectInFull(body);
      expect(body.unbilled).toEqual(all);
      expect(((await page(P1, A)).body as Page).unbilled).toEqual({ minutes: 120, value: 2000 });
    });

    it('started tasks come before the not-started ones, each by due date', async () => {
      const titles = ((await page(admin, A)).body as Page).openTasks.map((t) => t.title);
      expect(titles.slice(0, 2)).toEqual([startedLate, startedNoDate]);
      expect(titles.slice(2).sort()).toEqual([e1Task, e2Task].sort());
    });

    it('HR and the Accountant, without another role, are refused', async () => {
      for (const email of ['hr@dhvaj.in', 'accounts@dhvaj.in']) {
        await http()
          .get('/api/v1/team-work/people')
          .set(await as({ email }))
          .expect(403);
        const res = await page({ email }, A);
        expect(res.status).toBe(403);
        expect(JSON.stringify(res.body)).not.toContain(A.name);
      }
    });
  });
});
