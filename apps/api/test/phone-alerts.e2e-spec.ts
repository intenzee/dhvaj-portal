import { clearPushEnv } from './push-env';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { ChatConversation, PushAlert, TodayView } from '@hsdg/contracts';
import { seedIdentityFixtures } from './seed.helper';
import { createTestApp } from './create-test-app';
import { freshClient } from './fresh-client.helper';
import { PushService } from '../src/modules/live/push.service';
import { PhoneAlertsService } from '../src/modules/notifications/phone-alerts.service';
import { AutomationsScheduler } from '../src/modules/automations/automations.scheduler';

/**
 * Phone alerts beyond quick tasks: chat messages, work given to you, approvals
 * and the morning summary. Each reaches only the devices of the people the
 * notification (or the chat) is for, once the write has committed.
 */
describe('Phone alerts (e2e)', () => {
  let app: INestApplication;
  let su: Client;
  let push: PushService;
  const tag = Date.now().toString(36);
  const MP = 'mp@dhvaj.in';

  interface Person {
    id: string;
    email: string;
    name: string;
    endpoint: string;
  }
  /** A partner, a manager, and a senior who reports to the manager. */
  let P: Person, M: Person, S: Person;
  let engagements: string[];

  interface Sent {
    endpoint: string;
    alert: PushAlert;
    urgency: string;
    ttl: number;
  }
  const sent: Sent[] = [];
  const to = (p: Person, kind: string) =>
    sent.filter((s) => s.endpoint === p.endpoint && s.alert.kind === kind);

  const http = () => request(app.getHttpServer());
  const tokens = new Map<string, string>();
  const as = async (who: Person | string) => {
    const email = typeof who === 'string' ? who : who.email;
    if (!tokens.has(email)) {
      const res = await http().post('/api/v1/auth/dev-token').send({ email }).expect(201);
      tokens.set(email, res.body.accessToken as string);
    }
    return { Authorization: `Bearer ${tokens.get(email)!}` };
  };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Long enough for waiting alerts to have gone. */
  const settle = () => wait(1_000);

  async function person(name: string, role: string, reportsTo?: Person): Promise<Person> {
    const email = `${name.toLowerCase()}.${tag}@dhvaj.in`;
    const { rows } = await su.query<{ id: string }>(
      `WITH o AS (SELECT id FROM hsdg.offices WHERE code = 'NORTH'),
       u AS (INSERT INTO hsdg.users (email, display_name, primary_office_id)
             SELECT $1, $2, id FROM o RETURNING id),
       r AS (INSERT INTO hsdg.user_roles (user_id, role_id)
             SELECT u.id, r.id FROM u, hsdg.roles r WHERE r.slug = $3)
       INSERT INTO hsdg.employees
         (employee_code, full_name, grade_id, primary_office_id, date_of_joining, user_id, reports_to_id)
       SELECT $4, $2, (SELECT id FROM hsdg.grades WHERE slug = $3), o.id, '2024-01-01', u.id, $5
         FROM o, u RETURNING id`,
      [email, `${name} ${tag}`, role, `${name[0]}${tag}`.toUpperCase(), reportsTo?.id ?? null],
    );
    const p = { id: rows[0]!.id, email, name: `${name} ${tag}`, endpoint: '' };
    p.endpoint = await device(p);
    return p;
  }

  /** Turn alerts on in a browser; its endpoint. */
  async function device(who: Person | string): Promise<string> {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const endpoint = `https://fcm.googleapis.com/fcm/send/${randomBytes(8).toString('hex')}`;
    await http()
      .post('/api/v1/push/subscriptions')
      .set(await as(who))
      .send({
        endpoint,
        expirationTime: null,
        keys: {
          p256dh: ecdh.getPublicKey().toString('base64url'),
          auth: randomBytes(16).toString('base64url'),
        },
      })
      .expect(204);
    return endpoint;
  }

  beforeAll(async () => {
    await seedIdentityFixtures();
    app = await createTestApp();
    su = new Client({ connectionString: process.env.DATABASE_SUPERUSER_URL });
    await su.connect();
    push = app.get(PushService);
    app.get(PhoneAlertsService).quietMs = 300;
    push.transport = async (target, payload, options) => {
      sent.push({
        endpoint: target.endpoint,
        alert: JSON.parse(payload) as PushAlert,
        urgency: options.urgency,
        ttl: options.TTL,
      });
      return 201;
    };
    P = await person('Partner', 'partner');
    M = await person('Manager', 'manager');
    S = await person('Senior', 'senior', M);

    const first = async (path: string) =>
      (
        await http()
          .get(path)
          .set(await as(MP))
          .expect(200)
      ).body.items[0].id as string;
    const serviceId = await first('/api/v1/services?search=ITR_FILING&limit=100');
    const source = await first('/api/v1/entities?search=Bharat&limit=100');
    engagements = [];
    for (let i = 0; i < 4; i++) {
      const entityId = await freshClient(source);
      await su.query(`UPDATE hsdg.entities SET client_partner_id = $2 WHERE id = $1`, [
        entityId,
        P.id,
      ]);
      const res = await http()
        .post('/api/v1/engagements')
        .set(await as(MP))
        .send({
          entityId,
          serviceId,
          financialYear: '2026-27',
          periodLabel: `PH${i}${tag}`,
          status: 'accepted',
          engagementPartnerEmployeeId: P.id,
        })
        .expect(201);
      engagements.push(res.body.id as string);
    }
    await settle();
    sent.length = 0;
  });

  afterAll(async () => {
    // Later specs pick "the first senior" from the people lists.
    await su?.query(`UPDATE hsdg.users SET is_active = false WHERE email LIKE $1`, [
      `%.${tag}@dhvaj.in`,
    ]);
    await su?.end();
    await app?.close();
    clearPushEnv();
  });

  it('a chat message reaches the other person only, once, and opens the chat', async () => {
    const chat = (
      await http()
        .post('/api/v1/chat/conversations')
        .set(await as(P))
        .send({ employeeId: S.id })
        .expect(200)
    ).body as ChatConversation;
    const say = async () =>
      http()
        .post(`/api/v1/chat/conversations/${chat.id}/messages`)
        .set(await as(P))
        .send({ body: 'Is the GSTR-3B filed?', clientRef: '5b1f0c1e-3f0a-4c8e-9f53-0d7c1f1a2b3c' })
        .expect(201);
    await say();
    await say(); // the same message sent again after a lost answer
    await settle();
    expect(sent).toEqual([
      expect.objectContaining({
        endpoint: S.endpoint,
        urgency: 'normal',
        alert: expect.objectContaining({
          kind: 'chat.message',
          taskId: chat.id,
          title: P.name,
          body: 'Is the GSTR-3B filed?',
          url: `/chat?c=${chat.id}`,
        }),
      }),
    ]);
  });

  it('chat alerts can be switched off and on again, and have no digest', async () => {
    sent.length = 0;
    const prefer = async (delivery: string, status = 200) =>
      http()
        .put('/api/v1/notifications/preferences')
        .set(await as(S))
        .send({ items: [{ type: 'chat_message', delivery }] })
        .expect(status);
    const chat = (
      await http()
        .post('/api/v1/chat/conversations')
        .set(await as(P))
        .send({ employeeId: S.id })
        .expect(200)
    ).body as ChatConversation;
    const say = async (body: string) =>
      http()
        .post(`/api/v1/chat/conversations/${chat.id}/messages`)
        .set(await as(P))
        .send({ body, clientRef: randomUUID() })
        .expect(201);
    await prefer('digest', 400);
    await prefer('off');
    await say('While off');
    await settle();
    expect(sent).toEqual([]);
    await prefer('phone');
    await say('On again');
    await settle();
    expect(to(S, 'chat.message').map((s) => s.alert.body)).toEqual(['On again']);
  });

  it('a place given on many engagements at once is one alert', async () => {
    const res = await http()
      .post('/api/v1/engagements/people/bulk')
      .set(await as(MP))
      .send({
        engagementIds: engagements,
        engagementManagerId: M.id,
        addMembers: [{ employeeId: S.id }],
      })
      .expect(201);
    expect(res.body.updated).toBe(4);
    await settle();
    for (const p of [M, S]) {
      expect(to(p, 'work.assigned').map((s) => s.alert)).toEqual([
        expect.objectContaining({ title: '4 items were assigned to you', url: '/engagements' }),
      ]);
    }
    expect(to(P, 'work.assigned')).toEqual([]);
  });

  it('a task given to you opens the task; one you give yourself is silent', async () => {
    sent.length = 0;
    const give = async (by: Person, title: string, dueDate: string) =>
      (
        await http()
          .post(`/api/v1/engagements/${engagements[0]}/tasks`)
          .set(await as(by))
          .send({ title, assignedToEmployeeId: by === M ? S.id : P.id, dueDate })
          .expect(201)
      ).body.id as string;
    const { rows } = await su.query<{ today: string; before: string }>(
      `SELECT d::text AS today, (d - 1)::text AS before
         FROM (SELECT timezone('Asia/Kolkata', now())::date AS d) x`,
    );
    const id = await give(M, 'Reconcile 26AS', rows[0]!.today);
    await give(P, 'My own', rows[0]!.today);
    await settle();
    expect(sent.map((s) => [s.endpoint, s.alert.kind])).toEqual([[S.endpoint, 'work.assigned']]);
    expect(sent[0]!.alert).toMatchObject({ taskId: id, title: 'Task assigned: Reconcile 26AS' });
    expect(sent[0]!.alert.url).toMatch(
      new RegExp(`^/engagements/${engagements[0]}\\?.*task=${id}$`),
    );
    await give(M, 'Chase the client', rows[0]!.before);
    await settle();
  });

  it('a type switched off stays off the phone; being taken off a team is no alert', async () => {
    sent.length = 0;
    const team = `/api/v1/engagements/${engagements[3]}/team`;
    const add = async () =>
      http()
        .post(team)
        .set(await as(MP))
        .send({ employeeId: S.id })
        .expect(201);
    const remove = async () =>
      http()
        .delete(`${team}/${S.id}`)
        .set(await as(MP))
        .expect(200);
    const prefer = async (delivery: string) =>
      http()
        .put('/api/v1/notifications/preferences')
        .set(await as(S))
        .send({ items: [{ type: 'team_changed', delivery }] })
        .expect(200);
    await remove();
    await prefer('off');
    await add();
    await settle();
    expect(sent).toEqual([]);
    await remove();
    await prefer('digest');
    await add();
    await settle();
    expect(to(S, 'work.assigned').map((s) => s.alert.title)).toEqual([
      expect.stringMatching(/^Added to the team — /),
    ]);
  });

  it('leave to approve reaches the approver, not the person asking', async () => {
    sent.length = 0;
    const day = new Date(Date.now() + 40 * 86_400_000);
    while (day.getUTCDay() !== 3) day.setUTCDate(day.getUTCDate() + 1);
    const on = day.toISOString().slice(0, 10);
    const leave = await http()
      .post('/api/v1/attendance/leave')
      .set(await as(S))
      .send({ type: 'casual', fromDay: on, toDay: on, reason: 'Family function' })
      .expect(201);
    await settle();
    expect(sent).toHaveLength(1);
    expect(to(M, 'approval.waiting')[0]).toMatchObject({
      urgency: 'normal',
      alert: { taskId: leave.body.id, url: '/attendance/team?tab=leave', urgent: false },
    });
  });

  it('a sign-in request reaches administrators at once, urgent, only while it lasts', async () => {
    sent.length = 0;
    const admin = await as('admin@dhvaj.in');
    const phone = await device('admin@dhvaj.in');
    const users = (await http().get(`/api/v1/users?limit=100`).set(admin).expect(200)).body.items;
    const user = (users as { id: string; email: string }[]).find((u) => u.email === S.email)!;
    await http()
      .put(`/api/v1/users/${user.id}/approval-sign-in`)
      .set(admin)
      .send({ enabled: true })
      .expect(204);
    const asked = await http()
      .post('/api/v1/auth/sign-in-requests')
      .send({ email: S.email })
      .expect(201);
    await settle();
    const got = sent.filter((s) => s.alert.taskId === asked.body.id);
    // Only people who may approve it; of these devices, the administrator's.
    expect(got.map((s) => s.endpoint)).toEqual([phone]);
    expect(got[0]).toMatchObject({
      urgency: 'high',
      ttl: 600,
      alert: { kind: 'approval.waiting', urgent: true, url: '/notifications' },
    });
  });

  it('the morning summary: once a day, as Today counts it, and none with nothing due', async () => {
    const { rows } = await su.query<{ day: string }>(
      `SELECT d::date::text AS day FROM generate_series(now(), now() + interval '30 days', '1 day') d
        WHERE hsdg.automations_working_day(d::date) ORDER BY d LIMIT 1`,
    );
    const day = rows[0]!.day;
    const scheduler = app.get(AutomationsScheduler);
    sent.length = 0;
    await scheduler.run(new Date(`${day}T03:45:00Z`)); // 09:15 IST: too early
    expect(sent.filter((s) => s.alert.kind === 'work.summary')).toEqual([]);

    await scheduler.run(new Date(`${day}T04:05:00Z`)); // 09:35 IST
    await scheduler.run(new Date(`${day}T04:20:00Z`));
    const view = (
      await http()
        .get('/api/v1/work/today')
        .set(await as(S))
        .expect(200)
    ).body as TodayView;
    const count = (group: string) => view.groups.find((g) => g.group === group)!.total;
    expect([count('due_today'), count('overdue')]).toEqual([1, 1]);
    expect(to(S, 'work.summary').map((s) => s.alert)).toEqual([
      expect.objectContaining({
        taskId: `work-summary-${day}`,
        title: '1 due today, 1 overdue',
        body: expect.stringMatching(/^Reconcile 26AS · .+\nChase the client · /),
        url: '/today',
      }),
    ]);
    expect(to(M, 'work.summary')).toEqual([]);
  });

  it('someone whose login is off gets nothing', async () => {
    const alert = { employeeId: S.id, key: 'x', title: 'x', body: '', url: '/' };
    expect(await push.remind([alert])).toBe(1);
    await su.query(`UPDATE hsdg.users SET is_active = false WHERE email = $1`, [S.email]);
    expect(await push.remind([alert])).toBe(0);
  });
});
