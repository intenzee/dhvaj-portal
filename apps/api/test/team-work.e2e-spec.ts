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
 * everything. An article is refused.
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
    role: 'partner' | 'manager' | 'article',
    reportsTo: string | null,
  ): Promise<Person> {
    const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${tag}@dhvaj.in`;
    const u = await su.query<{ id: string }>(
      `INSERT INTO hsdg.users (email, display_name, primary_office_id)
       SELECT $1, $2, id FROM hsdg.offices WHERE code = 'NORTH' RETURNING id`,
      [email, name],
    );
    const userId = u.rows[0]!.id;
    await su.query(
      `INSERT INTO hsdg.user_roles (user_id, role_id) SELECT $1, id FROM hsdg.roles WHERE slug = $2`,
      [userId, role],
    );
    const e = await su.query<{ id: string }>(
      `INSERT INTO hsdg.employees
         (employee_code, full_name, grade_id, primary_office_id, date_of_joining, user_id, reports_to_id)
       SELECT $1, $2, (SELECT id FROM hsdg.grades WHERE slug = $3), o.id, '2024-01-01', $4, $5
         FROM hsdg.offices o WHERE o.code = 'NORTH' RETURNING id`,
      [`TW${tag}${++seq}`, name, role, userId, reportsTo],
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
    openTasks: Array<{ title: string; entityName: string; engagementId: string; href: string }>;
    engagements: Array<{ engagementId: string; role: string }>;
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
      await su.query<{ n: string }>(
        `SELECT COALESCE(display_name, legal_name) AS n FROM hsdg.entities WHERE id = $1`,
        [e2Client],
      )
    ).rows[0]!.n;
    expect(text).not.toContain(e2Name);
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
});
