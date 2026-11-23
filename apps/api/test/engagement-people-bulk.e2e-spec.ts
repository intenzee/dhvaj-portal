import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client } from 'pg';
import { seedIdentityFixtures } from './seed.helper';
import { createTestApp } from './create-test-app';
import { freshClient } from './fresh-client.helper';

/**
 * RBAC-2 — engagement people.
 *
 *  - Every role a person holds counts in the pickers: an administrator who is
 *    also a Manager is offered as a manager; a Manager-grade person also given
 *    the Partner role is offered (and accepted) as an Engagement Partner.
 *  - Bulk: tick engagements on the list, give them a manager and team members
 *    in one go. Each is checked on its own; the partner needs engagement.assign.
 *  - A team member's role changes in place.
 */
describe('Engagement people in bulk, any role held (e2e)', () => {
  let app: INestApplication;
  let su: Client;
  const tag = Date.now().toString().slice(-7);
  let seq = 0;

  type Person = { employeeId: string; email: string; userId: string };
  let P: Person, Q: Person, M: Person, M2: Person, A: Person;
  let adminManager: Person, managerPartner: Person, partnerManager: Person;
  let e1: string, e2: string, eQ: string;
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
  const MP = 'mp@dhvaj.in';
  const as = async (who: Person | string) => ({
    Authorization: `Bearer ${await token(typeof who === 'string' ? who : who.email)}`,
  });

  async function person(name: string, roles: string[], grade: string): Promise<Person> {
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
         (employee_code, full_name, grade_id, primary_office_id, date_of_joining, user_id)
       SELECT $1, $2, (SELECT id FROM hsdg.grades WHERE slug = $3), o.id, '2024-01-01', $4
         FROM hsdg.offices o WHERE o.code = 'NORTH' RETURNING id`,
      [`R${tag}${++seq}`, name, grade, userId],
    );
    return { employeeId: e.rows[0]!.id, email, userId };
  }

  const entityVersion = async (id: string): Promise<number> =>
    (await su.query<{ version: number }>(`SELECT version FROM hsdg.entities WHERE id = $1`, [id]))
      .rows[0]!.version;

  async function engagement(entityId: string, partner: Person, label: string): Promise<string> {
    const res = await http()
      .post('/api/v1/engagements')
      .set(await as(MP))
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

  const detail = async (id: string) =>
    (
      await http()
        .get(`/api/v1/engagements/${id}`)
        .set(await as(MP))
        .expect(200)
    ).body as {
      engagementPartnerId: string | null;
      engagementManagerId: string | null;
      team: { employeeId: string; roleOnEngagement: string }[];
    };

  beforeAll(async () => {
    await seedIdentityFixtures();
    app = await createTestApp();
    su = new Client({ connectionString: process.env.DATABASE_SUPERUSER_URL });
    await su.connect();
    const first = async (path: string) =>
      (
        await http()
          .get(path)
          .set(await as(MP))
          .expect(200)
      ).body.items[0].id as string;
    serviceId = await first('/api/v1/services?search=ITR_FILING&limit=100');
    const bharat = await first('/api/v1/entities?search=Bharat&limit=100');

    P = await person(`Bulk Partner ${tag}`, ['partner'], 'partner');
    Q = await person(`Bulk Other Partner ${tag}`, ['partner'], 'partner');
    M = await person(`Bulk Manager ${tag}`, ['manager'], 'manager');
    M2 = await person(`Bulk Manager Two ${tag}`, ['manager'], 'manager');
    A = await person(`Bulk Article ${tag}`, ['article'], 'article');
    adminManager = await person(`Admin Manager ${tag}`, ['admin', 'manager'], 'manager');
    managerPartner = await person(`Manager Partner ${tag}`, ['manager', 'partner'], 'manager');
    partnerManager = await person(`Partner Manager ${tag}`, ['partner', 'manager'], 'partner');

    const c1 = await freshClient(bharat);
    const c2 = await freshClient(bharat);
    const cQ = await freshClient(bharat);
    await su.query(
      `UPDATE hsdg.entities SET home_office_id = (SELECT id FROM hsdg.offices WHERE code = 'NORTH')
        WHERE id = ANY ($1::uuid[])`,
      [[c1, c2, cQ]],
    );
    for (const [id, who] of [
      [c1, P],
      [c2, P],
      [cQ, Q],
    ] as const) {
      await http()
        .patch(`/api/v1/entities/${id}/leads`)
        .set(await as(MP))
        .send({ version: await entityVersion(id), clientPartnerId: who.employeeId })
        .expect(200);
    }
    e1 = await engagement(c1, P, 'B1');
    e2 = await engagement(c2, P, 'B2');
    eQ = await engagement(cQ, Q, 'BQ');
  });

  afterAll(async () => {
    await su?.end();
    await app?.close();
  });

  describe('every role a person holds counts in the pickers', () => {
    const ids = async (path: string): Promise<string[]> =>
      (
        (
          await http()
            .get(path)
            .set(await as(MP))
            .expect(200)
        ).body as { id: string }[]
      ).map((p) => p.id);

    it('an administrator who is also a Manager can be a client’s manager', async () => {
      expect(await ids('/api/v1/entities/lead-candidates?role=manager')).toContain(
        adminManager.employeeId,
      );
    });

    it('a Partner who is also a Manager shows in both client pickers', async () => {
      expect(await ids('/api/v1/entities/lead-candidates?role=manager')).toContain(
        partnerManager.employeeId,
      );
      expect(await ids('/api/v1/entities/lead-candidates?role=partner')).toContain(
        partnerManager.employeeId,
      );
    });

    it('a Manager-grade person who also holds Partner is offered as a partner', async () => {
      expect(await ids('/api/v1/entities/lead-candidates?role=partner')).toContain(
        managerPartner.employeeId,
      );
      const leads = (
        await http()
          .get('/api/v1/employees/leads')
          .set(await as(MP))
          .expect(200)
      ).body as { id: string; isPartner: boolean }[];
      expect(leads.find((p) => p.id === managerPartner.employeeId)?.isPartner).toBe(true);
      expect(leads.find((p) => p.id === adminManager.employeeId)?.isPartner).toBe(false);
    });

    it('…and the database accepts them as Engagement Partner', async () => {
      await http()
        .post(`/api/v1/engagements/${eQ}/reassign-partner`)
        .set(await as(MP))
        .send({ engagementPartnerEmployeeId: managerPartner.employeeId })
        .expect(201);
      expect((await detail(eQ)).engagementPartnerId).toBe(managerPartner.employeeId);
      // Back to Q for the cases below.
      await http()
        .post(`/api/v1/engagements/${eQ}/reassign-partner`)
        .set(await as(MP))
        .send({ engagementPartnerEmployeeId: Q.employeeId })
        .expect(201);
    });

    it('an Article still cannot be a manager', async () => {
      expect(await ids('/api/v1/entities/lead-candidates?role=manager')).not.toContain(
        A.employeeId,
      );
    });
  });

  describe('bulk from the Engagements list', () => {
    const bulk = async (who: Person | string, body: object, status = 201) =>
      (
        await http()
          .post('/api/v1/engagements/people/bulk')
          .set(await as(who))
          .send(body)
          .expect(status)
      ).body;

    it('the Managing Partner gives two engagements a manager and an article', async () => {
      const res = await bulk(MP, {
        engagementIds: [e1, e2],
        engagementManagerId: M.employeeId,
        addMembers: [{ employeeId: A.employeeId, roleOnEngagement: 'member' }],
        reason: 'Season allocation',
      });
      expect(res).toEqual({ updated: 2, unchanged: 0, skipped: [] });
      for (const id of [e1, e2]) {
        const d = await detail(id);
        expect(d.engagementManagerId).toBe(M.employeeId);
        expect(d.team.map((m) => m.employeeId)).toContain(A.employeeId);
      }
    });

    it('doing it again changes nothing', async () => {
      const res = await bulk(MP, {
        engagementIds: [e1, e2],
        engagementManagerId: M.employeeId,
        addMembers: [{ employeeId: A.employeeId, roleOnEngagement: 'member' }],
      });
      expect(res).toEqual({ updated: 0, unchanged: 2, skipped: [] });
    });

    it('the Managing Partner can set a multi-role person as Engagement Partner in bulk', async () => {
      const res = await bulk(MP, {
        engagementIds: [e2],
        engagementPartnerId: partnerManager.employeeId,
      });
      expect(res).toEqual({ updated: 1, unchanged: 0, skipped: [] });
      expect((await detail(e2)).engagementPartnerId).toBe(partnerManager.employeeId);
    });

    it('only the Managing Partner or an administrator changes the partner', async () => {
      await bulk(P, { engagementIds: [e1], engagementPartnerId: Q.employeeId }, 403);
    });

    it('a client partner changes the manager on their engagements; the others are skipped', async () => {
      const res = await bulk(P, { engagementIds: [e1, eQ], engagementManagerId: M2.employeeId });
      expect(res.updated).toBe(1);
      expect(res.skipped).toHaveLength(1);
      expect(res.skipped[0].engagementId).toBe(eQ);
      expect(typeof res.skipped[0].reason).toBe('string');
      expect((await detail(e1)).engagementManagerId).toBe(M2.employeeId);
      expect((await detail(eQ)).engagementManagerId).not.toBe(M2.employeeId);
    });

    it('an Article cannot be made the manager', async () => {
      await bulk(MP, { engagementIds: [e1], engagementManagerId: A.employeeId }, 400);
    });

    it('asks for something to assign', async () => {
      await bulk(MP, { engagementIds: [e1] }, 400);
    });
  });

  describe('a team member’s role', () => {
    it('the Managing Partner makes the article the reviewer', async () => {
      await http()
        .patch(`/api/v1/engagements/${e1}/team/${A.employeeId}`)
        .set(await as(MP))
        .send({ roleOnEngagement: 'reviewer' })
        .expect(200);
      const d = await detail(e1);
      expect(d.team.find((m) => m.employeeId === A.employeeId)?.roleOnEngagement).toBe('reviewer');
    });

    it('the engagement’s manager may too; the article may not', async () => {
      await http()
        .patch(`/api/v1/engagements/${e1}/team/${A.employeeId}`)
        .set(await as(M2))
        .send({ roleOnEngagement: 'in_charge' })
        .expect(200);
      await http()
        .patch(`/api/v1/engagements/${e1}/team/${A.employeeId}`)
        .set(await as(A))
        .send({ roleOnEngagement: 'member' })
        .expect(403);
    });

    it('someone not on the team is a 404', async () => {
      await http()
        .patch(`/api/v1/engagements/${e1}/team/${Q.employeeId}`)
        .set(await as(MP))
        .send({ roleOnEngagement: 'member' })
        .expect(404);
    });
  });
});
