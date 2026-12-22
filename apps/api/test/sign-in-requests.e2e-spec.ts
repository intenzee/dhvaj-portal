import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client } from 'pg';
import type {
  PendingSignInRequest,
  SignInRequestCollected,
  SignInRequestStarted,
} from '@hsdg/contracts';
import { PeopleService } from '../src/modules/people/people.service';
import { SIGN_IN_REQUESTS_PER_HOUR } from '../src/modules/auth/sign-in-requests.service';
import { seedIdentityFixtures } from './seed.helper';
import { createTestApp } from './create-test-app';

/**
 * Sign-in by approval through the HTTP API: a person asks, an administrator
 * approves that one request, the asking browser collects a session once. And
 * all the ways it must not work.
 */
describe('Sign-in by approval (e2e)', () => {
  let app: INestApplication;
  let su: Client;
  let admin: string;
  let mp: string;
  const SAFARI =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  const NOBODY = '00000000-0000-4000-8000-000000000000';

  const http = () => request(app.getHttpServer());
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const devToken = async (email: string): Promise<string> =>
    (await http().post('/api/v1/auth/dev-token').send({ email }).expect(201)).body.accessToken;
  let seq = 0;
  const newUser = async (
    roles: string[] = ['senior'],
    extra: Record<string, unknown> = {},
  ): Promise<{ id: string; email: string }> => {
    const email = `ap.${Date.now().toString(36)}${++seq}@dhvaj.in`;
    const res = await http()
      .post('/api/v1/users')
      .set(bearer(admin))
      .send({ email, displayName: `Approval Person ${seq}`, officeCode: 'NORTH', roles, ...extra })
      .expect(201);
    return { id: res.body.id as string, email };
  };
  const toggle = (id: string, enabled: boolean, by = admin) =>
    http().put(`/api/v1/users/${id}/approval-sign-in`).set(bearer(by)).send({ enabled });
  /** Someone who may use it. */
  const person = async (roles?: string[]): Promise<{ id: string; email: string }> => {
    const u = await newUser(roles);
    await toggle(u.id, true).expect(204);
    return u;
  };
  const ask = async (email: string): Promise<SignInRequestStarted> =>
    (
      await http()
        .post('/api/v1/auth/sign-in-requests')
        .set('User-Agent', SAFARI)
        .send({ email })
        .expect(201)
    ).body;
  const collect = (r: { id: string; secret: string }) =>
    http().post(`/api/v1/auth/sign-in-requests/${r.id}/collect`).send({ secret: r.secret });
  const standing = async (r: { id: string; secret: string }): Promise<SignInRequestCollected> =>
    (await collect(r).expect(200)).body;
  const answer = (id: string, what: 'approve' | 'deny', by = admin) =>
    http().post(`/api/v1/auth/sign-in-requests/${id}/${what}`).set(bearer(by));
  const pending = async (by = admin): Promise<PendingSignInRequest[]> =>
    (await http().get('/api/v1/auth/sign-in-requests').set(bearer(by)).expect(200)).body;
  const signIn = async (u: { email: string }): Promise<string> => {
    const r = await ask(u.email);
    await answer(r.id, 'approve').expect(204);
    return (await standing(r)).session!.accessToken;
  };
  const me = (t: string) => http().get('/api/v1/auth/me').set(bearer(t));
  const told = async (requestId: string) =>
    (
      await su.query<{ email: string; status: string; title: string; body: string; link: unknown }>(
        `SELECT u.email, n.status, n.title, n.body, n.link
           FROM hsdg.notifications n JOIN hsdg.users u ON u.id = n.recipient_user_id
          WHERE n.object_id = $1 AND n.type = 'sign_in_request' ORDER BY u.email`,
        [requestId],
      )
    ).rows;
  const auditOf = async (userId: string) =>
    (
      await su.query<{ action: string; actor: string | null; after: Record<string, unknown> }>(
        `SELECT action, actor_user_id AS actor, after_state AS after FROM hsdg.audit_events
          WHERE object_id = $1 AND (action LIKE '%sign_in%' OR action = 'auth.approval_login')
          ORDER BY occurred_at`,
        [userId],
      )
    ).rows;
  const userId = async (email: string): Promise<string> =>
    (await su.query<{ id: string }>(`SELECT id FROM hsdg.users WHERE email = $1`, [email])).rows[0]!
      .id;

  beforeAll(async () => {
    await seedIdentityFixtures();
    app = await createTestApp();
    su = new Client({ connectionString: process.env.DATABASE_SUPERUSER_URL });
    await su.connect();
    admin = await devToken('admin@dhvaj.in');
    mp = await devToken('mp@dhvaj.in');
  });
  afterAll(async () => {
    await su?.end();
    await app?.close();
  });

  it('ask, approve, collect once: signed in as that person', async () => {
    const u = await person();
    const r = await ask(u.email);
    expect(Object.keys(r).sort()).toEqual(['expiresAt', 'id', 'secret']);
    expect(await standing(r)).toEqual({ status: 'pending', session: null });

    const card = (await pending()).find((p) => p.id === r.id)!;
    expect(card).toEqual({
      id: r.id,
      userId: u.id,
      displayName: expect.stringContaining('Approval Person'),
      email: u.email,
      requestedAt: expect.any(String),
      expiresAt: r.expiresAt,
      device: 'Safari on iPhone',
      ip: '127.0.0.1',
    });
    await answer(r.id, 'approve').expect(204);
    expect((await pending()).some((p) => p.id === r.id)).toBe(false);

    const got = await standing(r);
    expect(got.status).toBe('used');
    expect(got.session).toMatchObject({ tokenType: 'Bearer', expiresIn: expect.any(Number) });
    const who = (await me(got.session!.accessToken).expect(200)).body.principal;
    expect(who).toMatchObject({ userId: u.id, authMethod: 'approval' });
    expect(await standing(r)).toEqual({ status: 'used', session: null });

    // Who did what is on the record; the secret and the session are not.
    const trail = await auditOf(u.id);
    const adminId = await userId('admin@dhvaj.in');
    expect(trail.map((e) => [e.action, e.actor])).toEqual([
      ['user.approval_sign_in_on', adminId],
      ['auth.sign_in_requested', null],
      ['auth.sign_in_approved', adminId],
      ['auth.approval_login', u.id],
    ]);
    const { rows } = await su.query(
      `SELECT r.*, (SELECT string_agg(a::text, ' ') FROM hsdg.audit_events a) AS trail,
              (SELECT string_agg(n::text, ' ') FROM hsdg.notifications n) AS notices
         FROM hsdg.sign_in_requests r WHERE r.id = $1`,
      [r.id],
    );
    const stored = JSON.stringify(rows);
    expect(stored).not.toContain(r.secret);
    expect(stored).not.toContain(r.secret.split('.')[1]);
    expect(stored).not.toContain(got.session!.accessToken);
  });

  it('an email that may not use it gets the same answer, and nobody is told', async () => {
    const off = await newUser();
    const inactive = await person();
    await su.query(`UPDATE hsdg.users SET is_active = false WHERE id = $1`, [inactive.id]);
    const mfa = await person();
    await su.query(`UPDATE hsdg.users SET mfa_required = true WHERE id = $1`, [mfa.id]);
    const count = async () =>
      (
        await su.query<{ n: string }>(
          `SELECT (SELECT count(*) FROM hsdg.sign_in_requests) || '/' ||
                  (SELECT count(*) FROM hsdg.notifications) || '/' ||
                  (SELECT count(*) FROM hsdg.audit_events WHERE action = 'auth.sign_in_requested') AS n`,
        )
      ).rows[0]!.n;
    const before = await count();
    const real = await person();
    for (const email of ['nobody.here@dhvaj.in', off.email, inactive.email, mfa.email]) {
      const from = Date.now();
      const r = await ask(email);
      expect(Date.now() - from).toBeGreaterThanOrEqual(490);
      expect(Object.keys(r).sort()).toEqual(['expiresAt', 'id', 'secret']);
      expect(r.secret).toMatch(/^[0-9a-z]{8}\.[\w-]{43}$/);
      expect(await standing(r)).toEqual({ status: 'pending', session: null });
      await collect({ ...r, secret: `${r.secret}x` }).expect(404);
      await answer(r.id, 'approve').expect(404);
    }
    expect(await count()).toBe(before);
    expect((await ask(real.email)).secret).toMatch(/^[0-9a-z]{8}\.[\w-]{43}$/);
  });

  it('only the browser with the secret can collect', async () => {
    const u = await person();
    const r = await ask(u.email);
    await answer(r.id, 'approve').expect(204);
    const other = await ask((await person()).email);
    await collect({ id: r.id, secret: other.secret }).expect(404);
    await collect({ id: NOBODY, secret: r.secret }).expect(404);
    expect((await standing(r)).session).not.toBeNull();
  });

  it('every other administrator is told, from which device; answering clears it', async () => {
    const u = await person(['admin']);
    const r = await ask(u.email);
    const first = await told(r.id);
    expect(first.map((n) => n.email)).toEqual(
      expect.arrayContaining(['admin@dhvaj.in', 'mp@dhvaj.in']),
    );
    expect(first.map((n) => n.email)).not.toContain(u.email);
    expect(first.map((n) => n.email)).not.toContain('hr@dhvaj.in');
    for (const n of first) {
      expect(n.status).toBe('unread');
      expect(n.title).toMatch(/wants to sign in$/);
      expect(n.body).toContain('Safari on iPhone (127.0.0.1)');
      expect(n.link).toBeNull();
    }
    const inbox = await http()
      .get('/api/v1/notifications?type=sign_in_request')
      .set(bearer(mp))
      .expect(200);
    expect(inbox.body.items[0]).toMatchObject({ objectId: r.id, kind: 'actionable' });

    await answer(r.id, 'deny', mp).expect(204);
    expect((await told(r.id)).every((n) => n.status === 'read')).toBe(true);
    expect(await standing(r)).toEqual({ status: 'denied', session: null });
    await answer(r.id, 'approve').expect(409);
    expect((await auditOf(u.id)).at(-1)).toMatchObject({
      action: 'auth.sign_in_denied',
      actor: await userId('mp@dhvaj.in'),
    });
  });

  it('never your own request, even as an administrator', async () => {
    const u = await person(['admin']);
    const own = await devToken(u.email);
    const r = await ask(u.email);
    expect((await pending(own)).some((p) => p.id === r.id)).toBe(false);
    await answer(r.id, 'approve', own).expect(403);
    await answer(r.id, 'deny', own).expect(403);
    expect((await standing(r)).status).toBe('pending');
  });

  it('asking again replaces the request; an approval never moves to the newer one', async () => {
    const u = await person();
    const first = await ask(u.email);
    const second = await ask(u.email);
    expect((await pending()).filter((p) => p.userId === u.id).map((p) => p.id)).toEqual([
      second.id,
    ]);
    const res = await answer(first.id, 'approve').expect(409);
    expect(res.body.message).toMatch(/asked again/);
    expect((await standing(second)).status).toBe('pending');
    // The older browser hears what an unknown email would: still waiting.
    expect(await standing(first)).toEqual({ status: 'pending', session: null });

    // An approved one that was not collected yet is replaced too.
    await answer(second.id, 'approve').expect(204);
    const third = await ask(u.email);
    expect((await standing(second)).session).toBeNull();
    expect((await standing(third)).session).toBeNull();
  });

  it('runs out after ten minutes, approved or not', async () => {
    const u = await person();
    const r = await ask(u.email);
    const left = new Date(r.expiresAt).getTime() - Date.now();
    expect(left).toBeGreaterThan(9 * 60_000);
    expect(left).toBeLessThanOrEqual(10 * 60_000);
    const lapse = (id: string) =>
      su.query(`UPDATE hsdg.sign_in_requests SET expires_at = now() WHERE id = $1`, [id]);
    await lapse(r.id);
    const late = await answer(r.id, 'approve').expect(409);
    expect(late.body.message).toMatch(/run out/);
    expect(await standing(r)).toEqual({ status: 'expired', session: null });
    await pending();
    expect((await told(r.id)).every((n) => n.status === 'read')).toBe(true);

    const again = await ask(u.email);
    await answer(again.id, 'approve').expect(204);
    await lapse(again.id);
    expect(await standing(again)).toEqual({ status: 'expired', session: null });
  });

  it('two at once: one answer counts, one session is handed out, one request is live', async () => {
    const u = await person();
    const asked = await Promise.all([ask(u.email), ask(u.email), ask(u.email)]);
    const live = (await pending()).filter((p) => p.userId === u.id);
    expect(live).toHaveLength(1);
    const r = asked.find((a) => a.id === live[0]!.id)!;

    const answers = await Promise.all([
      answer(r.id, 'approve'),
      answer(r.id, 'approve', mp),
      answer(r.id, 'approve'),
    ]);
    expect(answers.map((a) => a.status).sort()).toEqual([204, 409, 409]);
    const got = await Promise.all([1, 2, 3, 4, 5].map(() => standing(r)));
    expect(got.filter((g) => g.session)).toHaveLength(1);
    expect(got.every((g) => g.status === 'used')).toBe(true);

    const v = await person();
    const s = await ask(v.email);
    const both = await Promise.all([answer(s.id, 'approve'), answer(s.id, 'deny', mp)]);
    expect(both.map((a) => a.status).sort()).toEqual([204, 409]);
  });

  it('no more than so many an hour for one person; past that nobody is told', async () => {
    const u = await person();
    let last!: SignInRequestStarted;
    for (let i = 0; i < SIGN_IN_REQUESTS_PER_HOUR; i++) last = await ask(u.email);
    const over = await ask(u.email);
    expect(await told(over.id)).toEqual([]);
    expect((await standing(over)).status).toBe('pending');
    // The one already waiting still stands.
    await answer(last.id, 'approve').expect(204);
    expect((await standing(last)).session).not.toBeNull();
  });

  it('switching it off ends their sessions and requests; on again does not bring them back', async () => {
    const u = await person();
    const token = await signIn(u);
    await me(token).expect(200);
    // On when it is already on changes nothing.
    await toggle(u.id, true).expect(204);
    await me(token).expect(200);

    const waiting = await ask(u.email);
    await toggle(u.id, false).expect(204);
    await me(token).expect(401);
    await http().post('/api/v1/auth/renew').set(bearer(token)).expect(401);
    await answer(waiting.id, 'approve').expect(409);
    expect((await standing(waiting)).status).toBe('expired');
    const map = await http().get('/api/v1/user-approval-sign-in').set(bearer(admin)).expect(200);
    expect(map.body[u.id]).toBeUndefined();

    await toggle(u.id, true).expect(204);
    await me(token).expect(401);
    expect((await auditOf(u.id)).filter((e) => e.action.startsWith('user.'))).toHaveLength(3);
  });

  it('an approval does not outlast the account: off, inactive or Microsoft-only before collecting', async () => {
    for (const change of [`is_active = false`, `mfa_required = true`]) {
      const u = await person();
      const r = await ask(u.email);
      await answer(r.id, 'approve').expect(204);
      await su.query(`UPDATE hsdg.users SET ${change} WHERE id = $1`, [u.id]);
      expect(await standing(r)).toEqual({ status: 'expired', session: null });
    }
    // And a session already in use stops with the account.
    for (const change of [`is_active = false`, `mfa_required = true`]) {
      const u = await person();
      const token = await signIn(u);
      await su.query(`UPDATE hsdg.users SET ${change} WHERE id = $1`, [u.id]);
      await me(token).expect(401);
    }
  });

  it('renews while in use, never past seven days from the approval', async () => {
    const u = await person();
    const fresh = await http()
      .post('/api/v1/auth/renew')
      .set(bearer(await signIn(u)))
      .expect(201);
    expect((await me(fresh.body.accessToken).expect(200)).body.principal.authMethod).toBe(
      'approval',
    );

    const r = await ask(u.email);
    await answer(r.id, 'approve').expect(204);
    await su.query(
      `UPDATE hsdg.sign_in_requests SET decided_at = now() - interval '7 days' + interval '100 seconds'
        WHERE id = $1`,
      [r.id],
    );
    const { session } = await standing(r);
    expect(session!.expiresIn).toBeLessThanOrEqual(100);
    const renewed = await http()
      .post('/api/v1/auth/renew')
      .set(bearer(session!.accessToken))
      .expect(201);
    expect(renewed.body.expiresIn).toBeLessThanOrEqual(session!.expiresIn);
  });

  it('only administrators switch it on or answer; not for themselves, nor for Microsoft-only accounts', async () => {
    const u = await person();
    const r = await ask(u.email);
    for (const email of ['hr@dhvaj.in', 'partner.a@dhvaj.in', 'senior.y@dhvaj.in']) {
      const t = await devToken(email);
      await http().get('/api/v1/auth/sign-in-requests').set(bearer(t)).expect(403);
      await http().get('/api/v1/user-approval-sign-in').set(bearer(t)).expect(403);
      await answer(r.id, 'approve', t).expect(403);
      await answer(r.id, 'deny', t).expect(403);
      await toggle(u.id, false, t).expect(403);
    }
    await http().get('/api/v1/auth/sign-in-requests').expect(401);
    await http().post(`/api/v1/auth/sign-in-requests/${r.id}/approve`).expect(401);

    await toggle(await userId('admin@dhvaj.in'), true).expect(403);
    await toggle(NOBODY, true).expect(404);
    const mfa = await newUser();
    await su.query(`UPDATE hsdg.users SET mfa_required = true WHERE id = $1`, [mfa.id]);
    const res = await toggle(mfa.id, true).expect(400);
    expect(res.body.message).toMatch(/Microsoft/);
    await http()
      .put(`/api/v1/users/${u.id}/approval-sign-in`)
      .set(bearer(admin))
      .send({ enabled: 'false' })
      .expect(400);
  });

  it('nobody has it to begin with, and no signed-in role can read the tables', async () => {
    const seeded = await su.query(
      `SELECT 1 FROM hsdg.approval_sign_in a JOIN hsdg.users u ON u.id = a.user_id
        WHERE u.email = ANY ($1::text[])`,
      [['admin@dhvaj.in', 'mp@dhvaj.in', 'hr@dhvaj.in', 'senior.y@dhvaj.in']],
    );
    expect(seeded.rowCount).toBe(0);
    await ask((await person()).email);
    const asApp = new Client({ connectionString: process.env.DATABASE_URL });
    await asApp.connect();
    try {
      const rows = async (role: string) => {
        await asApp.query(`SELECT set_config('hsdg.role', $1, false)`, [role]);
        return (
          await asApp.query<{ a: number; r: number }>(
            `SELECT (SELECT count(*)::int FROM hsdg.approval_sign_in) AS a,
                    (SELECT count(*)::int FROM hsdg.sign_in_requests) AS r`,
          )
        ).rows[0]!;
      };
      for (const role of ['admin', 'managing_partner', 'hr', '']) {
        expect(await rows(role)).toEqual({ a: 0, r: 0 });
      }
      const system = await rows('system');
      expect(system.a).toBeGreaterThan(0);
      expect(system.r).toBeGreaterThan(0);
    } finally {
      await asApp.end();
    }
  });

  it('a forwarded-for header from the asking side is not believed', async () => {
    const u = await person();
    const { body } = await http()
      .post('/api/v1/auth/sign-in-requests')
      .set('X-Forwarded-For', '203.0.113.77')
      .set('User-Agent', 'curl/8.7.1')
      .send({ email: u.email })
      .expect(201);
    expect((await pending()).find((p) => p.id === body.id)).toMatchObject({
      ip: '127.0.0.1',
      device: null,
    });
  });

  it('leaving the firm switches it off', async () => {
    const u = await person(['article']);
    const token = await signIn(u);
    await su.query(
      `UPDATE hsdg.employees SET employment_status = 'notice_period', date_of_exit = date_of_joining
        WHERE user_id = $1`,
      [u.id],
    );
    await app.get(PeopleService).applyDueExits();
    await me(token).expect(401);
    const { rows } = await su.query<{ enabled: boolean }>(
      `SELECT enabled FROM hsdg.approval_sign_in WHERE user_id = $1`,
      [u.id],
    );
    expect(rows[0]!.enabled).toBe(false);
  });
});
