import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client } from 'pg';
import { seedIdentityFixtures } from './seed.helper';
import { createTestApp } from './create-test-app';
import { freshClient } from './fresh-client.helper';

/**
 * RBAC-1 — strict access by client partner → client manager → engagement team.
 *
 * The firm's own example: Partner P holds ten clients and hands five of them
 * to Manager M1. M1 runs those five and puts Article A1 on one engagement. A1
 * sees that engagement (and its client, read-only) and nothing else; M1 sees
 * the five clients and their engagements, nothing else; P sees all ten. M2, A2
 * and the other partner Q see none of it. Everyone is in one office (NORTH),
 * as at the firm, so office-wide visibility would show everything.
 */
describe('Strict client access (e2e)', () => {
  let app: INestApplication;
  let su: Client;
  let mp: string;
  const tag = Date.now().toString().slice(-7);
  let seq = 0;
  let settingsBefore: { strict_checks: unknown; article_client_scope: string } | undefined;

  type Person = { employeeId: string; email: string; userId: string };
  let P: Person, Q: Person, M1: Person, M2: Person, A1: Person, A2: Person;
  const clients: string[] = []; // P's ten clients
  let qClient: string; // Q's client
  let e0: string; // engagement on clients[0] (handed to M1)
  let e5: string; // engagement on clients[5] (kept by P)
  let eQ: string; // engagement on Q's client
  let serviceId: string;

  const http = () => request(app.getHttpServer());
  const tokens = new Map<string, string>();
  const token = async (email: string): Promise<string> => {
    if (!tokens.has(email)) {
      const res = await http().post('/api/v1/auth/dev-token').send({ email }).expect(201);
      tokens.set(email, res.body.accessToken as string);
    }
    return tokens.get(email)!;
  };
  const as = async (who: Person | string) => ({
    Authorization: `Bearer ${await token(typeof who === 'string' ? who : who.email)}`,
  });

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
      [`S${tag}${++seq}`, name, role, userId, reportsTo],
    );
    return { employeeId: e.rows[0]!.id, email, userId };
  }

  const version = async (entityId: string): Promise<number> =>
    (
      await su.query<{ version: number }>(`SELECT version FROM hsdg.entities WHERE id = $1`, [
        entityId,
      ])
    ).rows[0]!.version;

  async function engagement(entityId: string, partner: Person, label: string): Promise<string> {
    const res = await http()
      .post('/api/v1/engagements')
      .set(await as('mp@dhvaj.in'))
      .send({
        entityId,
        serviceId,
        financialYear: '2026-27',
        periodLabel: `${label}${tag}`,
        status: 'accepted',
        engagementPartnerEmployeeId: partner.employeeId,
      })
      .expect(201);
    return res.body.id as string;
  }

  /** Every page: other suites leave more than a page of clients and engagements behind. */
  async function idsSeen(who: Person, path: string): Promise<string[]> {
    const headers = await as(who);
    const ids: string[] = [];
    for (;;) {
      const res = await http()
        .get(path)
        .query({ limit: 100, offset: ids.length })
        .set(headers)
        .expect(200);
      const page = (res.body.items as { id: string }[]).map((r) => r.id);
      ids.push(...page);
      if (page.length === 0 || ids.length >= (res.body.total as number)) return ids;
    }
  }
  const clientIdsSeen = (who: Person, query = '') =>
    idsSeen(who, `/api/v1/entities?search=E2E${query}`);
  const clientSeen = async (who: Person, id: string) =>
    (
      await http()
        .get(`/api/v1/entities/${id}`)
        .set(await as(who))
    ).status === 200;
  const engagementSeen = async (who: Person, id: string) =>
    (
      await http()
        .get(`/api/v1/engagements/${id}`)
        .set(await as(who))
    ).status === 200;
  const engagementIdsSeen = (who: Person) => idsSeen(who, '/api/v1/engagements');

  beforeAll(async () => {
    await seedIdentityFixtures();
    app = await createTestApp();
    su = new Client({ connectionString: process.env.DATABASE_SUPERUSER_URL });
    await su.connect();
    settingsBefore = (
      await su.query(`SELECT strict_checks, article_client_scope FROM hsdg.firm_settings LIMIT 1`)
    ).rows[0];
    mp = await token('mp@dhvaj.in');
    const first = async (path: string) =>
      (
        await http()
          .get(path)
          .set({ Authorization: `Bearer ${mp}` })
          .expect(200)
      ).body.items[0].id as string;
    serviceId = await first('/api/v1/services?search=ITR_FILING&limit=100');
    const bharat = await first('/api/v1/entities?search=Bharat&limit=100');

    P = await person(`Strict Partner ${tag}`, 'partner', null);
    Q = await person(`Other Partner ${tag}`, 'partner', null);
    M1 = await person(`Strict Manager One ${tag}`, 'manager', P.employeeId);
    M2 = await person(`Strict Manager Two ${tag}`, 'manager', P.employeeId);
    A1 = await person(`Strict Article One ${tag}`, 'article', M1.employeeId);
    A2 = await person(`Strict Article Two ${tag}`, 'article', M1.employeeId);

    for (let i = 0; i < 10; i++) clients.push(await freshClient(bharat));
    qClient = await freshClient(bharat);
    // Every fresh client is in NORTH, P's and everyone's office.
    await su.query(
      `UPDATE hsdg.entities SET home_office_id = (SELECT id FROM hsdg.offices WHERE code = 'NORTH')
        WHERE id = ANY ($1::uuid[])`,
      [[...clients, qClient]],
    );

    // The Managing Partner gives P their ten clients and Q theirs.
    for (const id of clients) {
      await http()
        .patch(`/api/v1/entities/${id}/leads`)
        .set(await as('mp@dhvaj.in'))
        .send({ version: await version(id), clientPartnerId: P.employeeId })
        .expect(200);
    }
    await http()
      .patch(`/api/v1/entities/${qClient}/leads`)
      .set(await as('mp@dhvaj.in'))
      .send({ version: await version(qClient), clientPartnerId: Q.employeeId })
      .expect(200);

    e0 = await engagement(clients[0]!, P, 'S0');
    e5 = await engagement(clients[5]!, P, 'S5');
    eQ = await engagement(qClient, Q, 'SQ');

    // Strict: team-only engagements, articles see only clients they work on.
    await su.query(
      `UPDATE hsdg.firm_settings
          SET strict_checks = COALESCE(strict_checks, '{}'::jsonb) || '{"assigned_clients_only": true}',
              article_client_scope = 'engagements'`,
    );
  });

  afterAll(async () => {
    if (su) {
      if (settingsBefore) {
        await su.query(
          `UPDATE hsdg.firm_settings SET strict_checks = $1, article_client_scope = $2`,
          [settingsBefore.strict_checks ?? null, settingsBefore.article_client_scope],
        );
      }
      await su.end();
    }
    await app?.close();
  });

  describe('the partner hands clients to a manager', () => {
    it('the partner gives five of their ten clients to M1 in one go', async () => {
      const res = await http()
        .post('/api/v1/entities/leads/bulk')
        .set(await as(P))
        .send({ entityIds: clients.slice(0, 5), clientManagerId: M1.employeeId })
        .expect(201);
      expect(res.body).toEqual({ updated: 5, skipped: [] });
    });

    it('a partner cannot hand over a client that is not theirs', async () => {
      const res = await http()
        .post('/api/v1/entities/leads/bulk')
        .set(await as(P))
        .send({ entityIds: [qClient], clientManagerId: M1.employeeId })
        .expect(201);
      expect(res.body.updated).toBe(0);
      expect(res.body.skipped).toHaveLength(1);
    });

    it('only the Managing Partner or an administrator names a client’s partner', async () => {
      await http()
        .patch(`/api/v1/entities/${clients[6]}/leads`)
        .set(await as(P))
        .send({ version: await version(clients[6]!), clientPartnerId: Q.employeeId })
        .expect(403);
    });

    it('a manager cannot hand a client to another manager', async () => {
      await http()
        .patch(`/api/v1/entities/${clients[1]}/leads`)
        .set(await as(M1))
        .send({ version: await version(clients[1]!), clientManagerId: M2.employeeId })
        .expect(403);
    });

    it('the client shows its partner and manager', async () => {
      const res = await http()
        .get(`/api/v1/entities/${clients[0]}`)
        .set(await as(P))
        .expect(200);
      expect(res.body.clientPartner).toEqual({
        id: P.employeeId,
        fullName: `Strict Partner ${tag}`,
      });
      expect(res.body.clientManager).toEqual({
        id: M1.employeeId,
        fullName: `Strict Manager One ${tag}`,
      });
      expect(res.body.canSetManager).toBe(true);
      expect(res.body.canSetPartner).toBe(false);
    });
  });

  describe('the manager assigns an engagement to an article', () => {
    it('M1, as the client’s manager, puts A1 on the engagement', async () => {
      await http()
        .post(`/api/v1/engagements/${e0}/team`)
        .set(await as(M1))
        .send({ employeeId: A1.employeeId, roleOnEngagement: 'member' })
        .expect(201);
    });

    it('M1 cannot staff an engagement on a client that is not theirs', async () => {
      const res = await http()
        .post(`/api/v1/engagements/${e5}/team`)
        .set(await as(M1))
        .send({ employeeId: A2.employeeId, roleOnEngagement: 'member' });
      expect([403, 404]).toContain(res.status);
    });
  });

  describe('who sees what', () => {
    it('the partner sees all ten of their clients and their engagements, not Q’s', async () => {
      const seen = await clientIdsSeen(P);
      expect(seen).toEqual(expect.arrayContaining(clients));
      expect(seen).not.toContain(qClient);
      expect(await engagementSeen(P, e0)).toBe(true);
      expect(await engagementSeen(P, e5)).toBe(true);
      expect(await engagementSeen(P, eQ)).toBe(false);
    });

    it('the manager sees only the five clients handed to them, and their engagements', async () => {
      const seen = await clientIdsSeen(M1);
      expect(seen.filter((id) => clients.includes(id)).sort()).toEqual(clients.slice(0, 5).sort());
      expect(seen).not.toContain(qClient);
      const engs = await engagementIdsSeen(M1);
      expect(engs).toContain(e0);
      expect(engs).not.toContain(e5);
      expect(engs).not.toContain(eQ);
      expect(await engagementSeen(M1, e5)).toBe(false);
    });

    it('another manager sees none of them', async () => {
      const seen = await clientIdsSeen(M2);
      expect(seen.filter((id) => clients.includes(id) || id === qClient)).toEqual([]);
      expect(await engagementSeen(M2, e0)).toBe(false);
    });

    it('the article sees only the engagement they were put on, and that client', async () => {
      const engs = await engagementIdsSeen(A1);
      expect(engs).toContain(e0);
      expect(engs).not.toContain(e5);
      expect(engs).not.toContain(eQ);
      const seen = await clientIdsSeen(A1);
      expect(seen.filter((id) => clients.includes(id) || id === qClient)).toEqual([clients[0]]);
      expect(await clientSeen(A1, clients[1]!)).toBe(false);
    });

    it('an article on no engagement sees nothing', async () => {
      expect(await engagementIdsSeen(A2)).not.toEqual(expect.arrayContaining([e0]));
      const seen = await clientIdsSeen(A2);
      expect(seen.filter((id) => clients.includes(id) || id === qClient)).toEqual([]);
    });

    it('“My clients” lists the clients I lead', async () => {
      const res = await http()
        .get('/api/v1/entities?limit=100&mine=manager')
        .set(await as(M1))
        .expect(200);
      expect((res.body.items as { id: string }[]).map((r) => r.id).sort()).toEqual(
        clients.slice(0, 5).sort(),
      );
    });
  });

  describe('a manager given every client', () => {
    const give = async (by: Person | string, who: Person, seesAllClients: boolean) =>
      http()
        .put(`/api/v1/users/${who.userId}/all-clients`)
        .set(await as(by))
        .send({ seesAllClients });
    const all = () => [...clients, qClient];

    it('only the Managing Partner or an administrator gives it, and only to a partner or manager', async () => {
      expect((await give(M2, M2, true)).status).toBe(403);
      expect((await give(P, M2, true)).status).toBe(403);
      expect((await give('mp@dhvaj.in', A2, true)).status).toBe(400);
      const res = await give('mp@dhvaj.in', M2, true);
      expect(res.status).toBe(200);
      expect(res.body.seesAllClients).toBe(true);
      const { rows } = await su.query(
        `SELECT count(*)::int AS n FROM hsdg.audit_events
          WHERE action = 'user.all_clients_changed' AND object_id::text = $1`,
        [M2.userId],
      );
      expect(rows[0].n).toBe(1);
    });

    it('sees every client and engagement, in another office too, without joining any', async () => {
      const me = await http()
        .get('/api/v1/auth/me')
        .set(await as(M2))
        .expect(200);
      expect(me.body.principal.seesAllClients).toBe(true);
      const { rows } = await su.query<{ home_office_id: string }>(
        `SELECT home_office_id FROM hsdg.entities WHERE id = $1`,
        [clients[9]],
      );
      await su.query(
        `UPDATE hsdg.entities SET home_office_id = (SELECT id FROM hsdg.offices WHERE code = 'SOUTH')
          WHERE id = $1`,
        [clients[9]],
      );
      try {
        expect(await clientIdsSeen(M2)).toEqual(expect.arrayContaining(all()));
        const far = await http()
          .get(`/api/v1/entities/${clients[9]}`)
          .set(await as(M2))
          .expect(200);
        expect(far.body.registrations.length).toBeGreaterThan(0);
      } finally {
        await su.query(`UPDATE hsdg.entities SET home_office_id = $2 WHERE id = $1`, [
          clients[9],
          rows[0]!.home_office_id,
        ]);
      }
      expect(await engagementIdsSeen(M2)).toEqual(expect.arrayContaining([e0, e5, eQ]));
      // Not on any team, so “My clients” stays empty.
      const mine = await http()
        .get('/api/v1/entities?limit=100&mine=any')
        .set(await as(M2))
        .expect(200);
      expect(mine.body.items).toEqual([]);
    });

    it('works any client: edits it, opens an engagement, staffs one', async () => {
      await http()
        .patch(`/api/v1/entities/${qClient}`)
        .set(await as(M2))
        .send({ version: await version(qClient), businessDescription: 'checked by M2' })
        .expect(200);
      await http()
        .post('/api/v1/engagements')
        .set(await as(M2))
        .send({
          entityId: clients[8],
          serviceId,
          financialYear: '2026-27',
          periodLabel: `ALL${tag}`,
        })
        .expect(201);
      const handed = await http()
        .post('/api/v1/engagements')
        .set(await as(M2))
        .send({
          entityId: clients[9],
          serviceId,
          financialYear: '2026-27',
          periodLabel: `HAND${tag}`,
          engagementManagerEmployeeId: M1.employeeId,
        })
        .expect(201);
      expect(handed.body.engagementManagerId).toBe(M1.employeeId);
      await http()
        .post(`/api/v1/engagements/${eQ}/team`)
        .set(await as(M2))
        .send({ employeeId: A2.employeeId, roleOnEngagement: 'member' })
        .expect(201);
    });

    it('hands an engagement and a client to another manager, never a client’s partner', async () => {
      await http()
        .post(`/api/v1/engagements/${e5}/reassign-manager`)
        .set(await as(M2))
        .send({ engagementManagerEmployeeId: M1.employeeId })
        .expect((r) => expect([200, 201]).toContain(r.status));
      const c = await http()
        .get(`/api/v1/entities/${clients[7]}`)
        .set(await as(M2))
        .expect(200);
      expect(c.body).toMatchObject({ canSetManager: true, canSetPartner: false });
      await http()
        .patch(`/api/v1/entities/${clients[7]}/leads`)
        .set(await as(M2))
        .send({ version: await version(clients[7]!), clientManagerId: M1.employeeId })
        .expect(200);
      await http()
        .patch(`/api/v1/entities/${clients[7]}/leads`)
        .set(await as(M2))
        .send({ version: await version(clients[7]!), clientPartnerId: Q.employeeId })
        .expect(403);
    });

    it('the other manager still sees only what was handed to them', async () => {
      const seen = await clientIdsSeen(M1);
      expect(seen).toContain(clients[7]);
      expect(seen).not.toContain(clients[6]);
      expect(seen).not.toContain(qClient);
    });

    it('taken back, they are where they were', async () => {
      expect((await give('mp@dhvaj.in', M2, false)).body.seesAllClients).toBe(false);
      const seen = await clientIdsSeen(M2);
      expect(seen).not.toContain(qClient);
      expect(seen).not.toContain(clients[0]);
      expect(await engagementSeen(M2, e0)).toBe(false);
    });
  });

  describe('who may change a client', () => {
    it('the article cannot edit the client master', async () => {
      const res = await http()
        .patch(`/api/v1/entities/${clients[0]}`)
        .set(await as(A1))
        .send({ version: await version(clients[0]!), businessDescription: 'changed by article' });
      expect([403, 404]).toContain(res.status);
    });

    it('the client’s manager can', async () => {
      await http()
        .patch(`/api/v1/entities/${clients[0]}`)
        .set(await as(M1))
        .send({ version: await version(clients[0]!), businessDescription: 'changed by manager' })
        .expect(200);
    });

    it('the article cannot open a new engagement for a client', async () => {
      const res = await http()
        .post('/api/v1/engagements')
        .set(await as(A1))
        .send({
          entityId: clients[0],
          serviceId,
          financialYear: '2026-27',
          periodLabel: `A${tag}`,
        });
      expect([403, 404]).toContain(res.status);
    });
  });
});
