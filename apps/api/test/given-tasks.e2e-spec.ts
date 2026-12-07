import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client } from 'pg';
import { seedIdentityFixtures } from './seed.helper';
import { createTestApp } from './create-test-app';
import { freshClient } from './fresh-client.helper';

/**
 * Change list 12 — a task one person gives another shows where the left menu
 * already leads: the holder's My Work (with who gave it, when, and "New" until
 * opened, counted on My Work's badge) and "Given to me" / "Given by me" on
 * Assign work. Each row leads to its engagement, its client and a chat with
 * the other person. Only people who can see the engagement see the task.
 *
 *   Manager M (manages E1) ← Senior S ← Article A, all on E1's team.
 *   Outsider O (Article, not on E1).
 */
describe('Given tasks (e2e, change list 12)', () => {
  let app: INestApplication;
  let su: Client;
  let e1: string;
  let entityId: string;
  const tag = Date.now().toString().slice(-7);
  let seq = 0;

  type Person = { employeeId: string; email: string; name: string };
  let M: Person, S: Person, A: Person, O: Person;
  let taskId: string;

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

  async function person(
    name: string,
    role: 'manager' | 'senior' | 'article',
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
      [`G${tag}${++seq}`, name, role, userId, reportsTo],
    );
    return { employeeId: e.rows[0]!.id, email, name };
  }

  type Row = {
    id: string;
    isNew: boolean;
    givenById: string | null;
    givenByName: string | null;
    givenAt: string;
    entityId: string;
    engagementId: string;
    assignedToId: string | null;
    link: { engagementId: string; taskId?: string | null } | null;
  };

  const myTasks = async (who: Person): Promise<Row[]> =>
    (
      await http()
        .get('/api/v1/work/tasks?limit=100')
        .set(await as(who))
        .expect(200)
    ).body.items as Row[];
  const given = async (who: Person, side: 'to_me' | 'by_me'): Promise<Row[]> =>
    (
      await http()
        .get(`/api/v1/work/given?side=${side}`)
        .set(await as(who))
        .expect(200)
    ).body as Row[];
  const count = async (who: Person) =>
    (
      await http()
        .get('/api/v1/work/count')
        .set(await as(who))
        .expect(200)
    ).body as { total: number; reviews: number; newTasks: number };

  beforeAll(async () => {
    await seedIdentityFixtures();
    app = await createTestApp();
    su = new Client({ connectionString: process.env.DATABASE_SUPERUSER_URL });
    await su.connect();
    const mp = await as({ email: 'mp@dhvaj.in' });
    const pa = await as({ email: 'partner.a@dhvaj.in' });
    const first = async (path: string) =>
      (await http().get(path).set(mp).expect(200)).body.items[0].id as string;
    entityId = await freshClient(await first('/api/v1/entities?search=Bharat&limit=100'));
    e1 = (
      await http()
        .post('/api/v1/engagements')
        .set(pa)
        .send({
          entityId,
          serviceId: await first('/api/v1/services?search=ITR_FILING&limit=100'),
          financialYear: '2026-27',
          periodLabel: `GIVEN${tag}`,
          status: 'accepted',
        })
        .expect(201)
    ).body.id as string;

    M = await person(`Given Manager ${tag}`, 'manager', null);
    S = await person(`Given Senior ${tag}`, 'senior', M.employeeId);
    A = await person(`Given Article ${tag}`, 'article', S.employeeId);
    O = await person(`Given Outsider ${tag}`, 'article', null);
    await su.query(`UPDATE hsdg.engagements SET engagement_manager_id = $2 WHERE id = $1`, [
      e1,
      M.employeeId,
    ]);
    await su.query(
      `INSERT INTO hsdg.engagement_team (engagement_id, employee_id, role_on_engagement)
       SELECT $1, unnest($2::uuid[]), 'member' ON CONFLICT DO NOTHING`,
      [e1, [S, A].map((p) => p.employeeId)],
    );
  });

  afterAll(async () => {
    await su?.end();
    await app?.close();
  });

  it('a Manager gives an Article a task: it is in their My Work as New, with who gave it', async () => {
    const before = await count(A);
    const res = await http()
      .post(`/api/v1/engagements/${e1}/tasks`)
      .set(await as(M))
      .send({ title: `Reconcile 2A ${tag}`, assignedToEmployeeId: A.employeeId })
      .expect(201);
    taskId = res.body.id as string;

    const row = (await myTasks(A)).find((t) => t.id === taskId);
    expect(row).toMatchObject({
      isNew: true,
      givenById: M.employeeId,
      givenByName: M.name,
      entityId,
      engagementId: e1,
      link: expect.objectContaining({ engagementId: e1 }),
    });
    expect(Date.parse(row!.givenAt)).not.toBeNaN();
    const after = await count(A);
    expect(after.newTasks).toBe(before.newTasks + 1);
    expect(after.total).toBe(after.reviews + after.newTasks);
  });

  it('shows on "Given to me" for the Article and "Given by me" for the Manager', async () => {
    const toA = (await given(A, 'to_me')).find((t) => t.id === taskId);
    expect(toA).toMatchObject({ isNew: true, givenById: M.employeeId });
    const byM = (await given(M, 'by_me')).find((t) => t.id === taskId);
    // The giver never sees the holder's "New" — only the holder's own.
    expect(byM).toMatchObject({ isNew: false, assignedToId: A.employeeId });
    expect((await given(M, 'to_me')).some((t) => t.id === taskId)).toBe(false);
    expect((await given(A, 'by_me')).some((t) => t.id === taskId)).toBe(false);
  });

  it('each link lands: the engagement, the client and a chat with the giver', async () => {
    const row = (await myTasks(A)).find((t) => t.id === taskId)!;
    await http()
      .get(`/api/v1/engagements/${row.link!.engagementId}`)
      .set(await as(A))
      .expect(200);
    await http()
      .get(`/api/v1/entities/${row.entityId}`)
      .set(await as(A))
      .expect(200);
    const chat = await http()
      .post('/api/v1/chat/conversations')
      .set(await as(A))
      .send({ employeeId: row.givenById })
      .expect(200);
    expect(chat.body.id).toEqual(expect.any(String));
    // The Manager's Chat goes to the holder, and lands in the same chat.
    const back = await http()
      .post('/api/v1/chat/conversations')
      .set(await as(M))
      .send({ employeeId: A.employeeId })
      .expect(200);
    expect(back.body.id).toBe(chat.body.id);
  });

  it('nobody off the engagement sees it, or can mark it opened', async () => {
    expect((await myTasks(O)).some((t) => t.id === taskId)).toBe(false);
    expect((await given(O, 'to_me')).some((t) => t.id === taskId)).toBe(false);
    await http()
      .post(`/api/v1/work/tasks/${taskId}/opened`)
      .set(await as(O))
      .expect(404);
  });

  it('opening it clears "New" and the badge', async () => {
    const before = await count(A);
    await http()
      .post(`/api/v1/work/tasks/${taskId}/opened`)
      .set(await as(A))
      .expect(204);
    expect((await myTasks(A)).find((t) => t.id === taskId)?.isNew).toBe(false);
    expect((await count(A)).newTasks).toBe(before.newTasks - 1);
  });

  it('handed on to someone else: new again for them, given by whoever moved it', async () => {
    const t = (
      await http()
        .get(`/api/v1/engagements/${e1}/tasks/${taskId}`)
        .set(await as(M))
        .expect(200)
    ).body as { version: number };
    await http()
      .patch(`/api/v1/engagements/${e1}/tasks/${taskId}`)
      .set(await as(M))
      .send({ assignedToEmployeeId: S.employeeId, version: t.version })
      .expect(200);
    const row = (await myTasks(S)).find((r) => r.id === taskId);
    expect(row).toMatchObject({ isNew: true, givenById: M.employeeId });
    expect((await myTasks(A)).some((r) => r.id === taskId)).toBe(false);
    expect((await given(M, 'by_me')).find((r) => r.id === taskId)?.assignedToId).toBe(S.employeeId);
  });

  it('starting the work also counts as opening it', async () => {
    const t = (
      await http()
        .get(`/api/v1/engagements/${e1}/tasks/${taskId}`)
        .set(await as(S))
        .expect(200)
    ).body as { version: number };
    await http()
      .post(`/api/v1/engagements/${e1}/tasks/${taskId}/start`)
      .set(await as(S))
      .send({ version: t.version })
      .expect(201);
    expect((await myTasks(S)).find((r) => r.id === taskId)?.isNew).toBe(false);
  });

  it('a task someone made for themselves is not "given"', async () => {
    const res = await http()
      .post(`/api/v1/engagements/${e1}/tasks`)
      .set(await as(M))
      .send({ title: `Own note ${tag}`, assignedToEmployeeId: M.employeeId })
      .expect(201);
    const own = (await myTasks(M)).find((t) => t.id === res.body.id);
    expect(own?.isNew).toBe(false);
    expect((await given(M, 'by_me')).some((t) => t.id === res.body.id)).toBe(false);
    expect((await given(M, 'to_me')).some((t) => t.id === res.body.id)).toBe(false);
  });
});
