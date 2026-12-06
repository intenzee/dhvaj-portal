import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client } from 'pg';
import type { EngagementTabs } from '@hsdg/contracts';
import { seedIdentityFixtures } from './seed.helper';
import { createTestApp } from './create-test-app';
import { freshClient } from './fresh-client.helper';

/**
 * Change list 1–4 and 7 (2026-12-07).
 *
 *  1. Engagement Manager = a Manager-role holder only (grade no longer counts).
 *  2. A login's name and its staff record's name follow each other, audited.
 *  3. Grade follows the highest role, up and down; a stream lead must hold the
 *     Manager, Partner or Managing Partner role.
 *  4. Stream leads in bulk from the Engagements list (MP / admin only).
 *  7. Home's Overdue / Due-soon count the caller's own engagements; the MP may
 *     switch to the whole firm; the compliance list's ?mine=true matches.
 */
describe('Roles decide leads, grades and names; Home counts my filings (e2e)', () => {
  let app: INestApplication;
  let su: Client;
  const tag = Date.now().toString().slice(-7);
  let seq = 0;

  type Person = { employeeId: string; email: string; userId: string };
  let partnerOnly: Person, partnerManager: Person, managerGrade: Person, mgr: Person;
  let senior: Person, article: Person, roleless: Person;
  let withGst: string, withoutGst: string;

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
  const ADMIN = 'admin@dhvaj.in';
  const as = async (who: Person | string) => ({
    Authorization: `Bearer ${await token(typeof who === 'string' ? who : who.email)}`,
  });

  /** A login and its staff record, straight into the tables (no role sync). */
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
      [`CL${tag}${++seq}`, name, grade, userId],
    );
    return { employeeId: e.rows[0]!.id, email, userId };
  }

  const gradeOf = async (p: Person): Promise<string> =>
    (
      await su.query<{ slug: string }>(
        `SELECT g.slug FROM hsdg.employees e JOIN hsdg.grades g ON g.id = e.grade_id
          WHERE e.id = $1`,
        [p.employeeId],
      )
    ).rows[0]!.slug;

  const tabs = async (eng: string) =>
    (
      await http()
        .get(`/api/v1/engagements/${eng}/tabs`)
        .set(await as(MP))
        .expect(200)
    ).body as EngagementTabs;
  const gstLead = async (eng: string) =>
    (await tabs(eng)).streams.find((s) => s.stream === 'gst')?.leadEmployeeId ?? null;

  async function engagement(entityId: string, streams: string[], manager: Person) {
    return (
      await http()
        .post('/api/v1/engagements')
        .set(await as(MP))
        .send({
          kind: 'compliance',
          entityId,
          status: 'accepted',
          engagementPartnerEmployeeId: partnerManager.employeeId,
          engagementManagerEmployeeId: manager.employeeId,
          engagementType: 'recurring_compliance',
          financialYear: '2026-27',
          streams,
          years: [{ financialYear: '2026-27' }],
        })
        .expect(201)
    ).body.id as string;
  }

  beforeAll(async () => {
    await seedIdentityFixtures();
    app = await createTestApp();
    su = new Client({ connectionString: process.env.DATABASE_SUPERUSER_URL });
    await su.connect();

    partnerOnly = await person(`CL Partner Only ${tag}`, ['partner'], 'partner');
    partnerManager = await person(`CL Partner Manager ${tag}`, ['partner', 'manager'], 'partner');
    managerGrade = await person(`CL Manager Grade Senior ${tag}`, ['senior'], 'manager');
    mgr = await person(`CL Manager ${tag}`, ['manager'], 'manager');
    senior = await person(`CL Senior ${tag}`, ['senior'], 'senior');
    article = await person(`CL Article ${tag}`, ['article'], 'article');
    roleless = await person(`CL Role Changer ${tag}`, ['article'], 'article');

    const acme = (
      (
        await http()
          .get('/api/v1/entities?search=Acme&limit=10')
          .set(await as(MP))
          .expect(200)
      ).body.items as { id: string }[]
    )[0]!.id;
    withGst = await engagement(await freshClient(acme), ['income_tax', 'gst'], mgr);
    withoutGst = await engagement(await freshClient(acme), ['income_tax'], mgr);
  });

  afterAll(async () => {
    await su?.end();
    await app?.close();
  });

  describe('1 · the Engagement Manager holds the Manager role', () => {
    const reassign = async (eng: string, who: Person, status: number) =>
      http()
        .post(`/api/v1/engagements/${eng}/reassign-manager`)
        .set(await as(MP))
        .send({ engagementManagerEmployeeId: who.employeeId, reason: 'change list 1' })
        .expect(status);

    it('refuses a Partner without the Manager role, and a Manager-grade Senior', async () => {
      for (const who of [partnerOnly, managerGrade]) {
        const r = await reassign(withoutGst, who, 400);
        expect(String(r.body.message)).toMatch(/Manager role/);
      }
    });

    it('accepts a Partner who also holds the Manager role', async () => {
      await reassign(withoutGst, partnerManager, 201);
      await reassign(withoutGst, mgr, 201);
    });

    it('the leads list carries roles and who may manage or lead a stream', async () => {
      const leads = (
        await http()
          .get('/api/v1/employees/leads')
          .set(await as(MP))
          .expect(200)
      ).body as {
        id: string;
        roles: string[];
        isPartner: boolean;
        canManage: boolean;
        canLeadStream: boolean;
      }[];
      const find = (p: Person) => leads.find((l) => l.id === p.employeeId);
      expect(find(partnerOnly)).toMatchObject({
        roles: ['partner'],
        isPartner: true,
        canManage: false,
        canLeadStream: true,
      });
      expect(find(partnerManager)).toMatchObject({ canManage: true, canLeadStream: true });
      expect(find(mgr)).toMatchObject({ isPartner: false, canManage: true, canLeadStream: true });
      // A Senior (whatever the grade) and an Article lead nothing.
      expect(find(managerGrade)).toBeUndefined();
      expect(find(article)).toBeUndefined();
    });
  });

  describe('3 · a stream lead holds Manager, Partner or Managing Partner', () => {
    const setLead = async (eng: string, who: Person | null, status: number) => {
      const line = (await tabs(eng)).streams.find((s) => s.stream === 'gst')!.engagementServiceId!;
      return http()
        .put(`/api/v1/engagements/${eng}/service-lines/${line}/lead`)
        .set(await as(MP))
        .send({ employeeId: who?.employeeId ?? null })
        .expect(status);
    };

    it('refuses a Senior and an Article, naming the rule', async () => {
      for (const who of [senior, article]) {
        const r = await setLead(withGst, who, 400);
        expect(r.body.message).toBe(
          'A stream lead must hold the Manager, Partner or Managing Partner role.',
        );
      }
    });

    it('accepts a Partner without the Manager role, and a Manager', async () => {
      await setLead(withGst, partnerOnly, 200);
      expect(await gstLead(withGst)).toBe(partnerOnly.employeeId);
      await setLead(withGst, mgr, 200);
      expect(await gstLead(withGst)).toBe(mgr.employeeId);
    });

    it('a lead set before the rule stays until it is changed', async () => {
      // As if chosen before the rule: written past the trigger's role check.
      const line = (await tabs(withGst)).streams.find(
        (s) => s.stream === 'gst',
      )!.engagementServiceId!;
      await su.query(
        `ALTER TABLE hsdg.engagement_services DISABLE TRIGGER engagement_services_stream_lead`,
      );
      try {
        await su.query(`UPDATE hsdg.engagement_services SET lead_employee_id = $1 WHERE id = $2`, [
          senior.employeeId,
          line,
        ]);
      } finally {
        await su.query(
          `ALTER TABLE hsdg.engagement_services ENABLE TRIGGER engagement_services_stream_lead`,
        );
      }
      // Writing the same lead again (no change) does not trip the rule.
      await su.query(
        `UPDATE hsdg.engagement_services SET lead_employee_id = lead_employee_id WHERE id = $1`,
        [line],
      );
      expect(await gstLead(withGst)).toBe(senior.employeeId);
      await setLead(withGst, mgr, 200);
    });
  });

  describe('4 · stream leads in bulk', () => {
    const bulk = async (who: Person | string, body: object, status = 201) =>
      (
        await http()
          .post('/api/v1/engagements/people/bulk')
          .set(await as(who))
          .send(body)
          .expect(status)
      ).body;

    it('the Managing Partner sets the GST lead; an engagement without GST is skipped with a reason', async () => {
      const res = await bulk(MP, {
        engagementIds: [withGst, withoutGst],
        streamLeads: [{ stream: 'gst', employeeId: partnerManager.employeeId }],
        reason: 'change list 4',
      });
      expect(res.updated).toBe(1);
      expect(res.skipped).toEqual([
        {
          engagementId: withoutGst,
          engagementCode: expect.any(String),
          reason: expect.stringMatching(/GST/),
        },
      ]);
      expect(await gstLead(withGst)).toBe(partnerManager.employeeId);
      const audit = await su.query<{ n: string }>(
        `SELECT count(*) AS n FROM hsdg.audit_events
          WHERE action = 'engagement_service.lead_changed'
            AND after_state->>'leadEmployeeId' = $1`,
        [partnerManager.employeeId],
      );
      expect(Number(audit.rows[0]!.n)).toBeGreaterThanOrEqual(1);
    });

    it('setting the same lead again changes nothing; "No lead" clears it', async () => {
      const same = await bulk(MP, {
        engagementIds: [withGst],
        streamLeads: [{ stream: 'gst', employeeId: partnerManager.employeeId }],
      });
      expect(same).toEqual({ updated: 0, unchanged: 1, skipped: [] });
      const cleared = await bulk(ADMIN, {
        engagementIds: [withGst],
        streamLeads: [{ stream: 'gst', employeeId: null }],
      });
      expect(cleared.updated).toBe(1);
      expect(await gstLead(withGst)).toBeNull();
    });

    it('refuses a Senior as lead, a repeated stream, and anyone but the MP or admin', async () => {
      await bulk(
        MP,
        {
          engagementIds: [withGst],
          streamLeads: [{ stream: 'gst', employeeId: senior.employeeId }],
        },
        400,
      );
      await bulk(
        MP,
        {
          engagementIds: [withGst],
          streamLeads: [
            { stream: 'gst', employeeId: mgr.employeeId },
            { stream: 'gst', employeeId: partnerManager.employeeId },
          ],
        },
        400,
      );
      await bulk(
        partnerManager,
        { engagementIds: [withGst], streamLeads: [{ stream: 'gst', employeeId: mgr.employeeId }] },
        403,
      );
    });
  });

  describe('3 · grade follows the highest role, up and down', () => {
    const setRoles = async (p: Person, roles: string[]) =>
      http()
        .put(`/api/v1/users/${p.userId}/roles`)
        .set(await as(ADMIN))
        .send({ roles })
        .expect(200);

    it('Article → Manager → Senior → HR only, the grade follows each time', async () => {
      expect(await gradeOf(roleless)).toBe('article');
      await setRoles(roleless, ['manager']);
      expect(await gradeOf(roleless)).toBe('manager');
      await setRoles(roleless, ['senior']);
      expect(await gradeOf(roleless)).toBe('senior');
      await setRoles(roleless, ['hr']);
      expect(await gradeOf(roleless)).toBe('staff');
      await setRoles(roleless, ['partner', 'article']);
      expect(await gradeOf(roleless)).toBe('partner');
    });
  });

  describe('2 · names follow each other', () => {
    const nameOf = async (p: Person) =>
      (
        await su.query<{ display_name: string; full_name: string }>(
          `SELECT u.display_name, e.full_name FROM hsdg.users u
             JOIN hsdg.employees e ON e.user_id = u.id WHERE u.id = $1`,
          [p.userId],
        )
      ).rows[0]!;

    it('renaming the login renames the staff record, audited', async () => {
      const name = `CL Renamed Login ${tag}`;
      await http()
        .patch(`/api/v1/users/${article.userId}`)
        .set(await as(ADMIN))
        .send({ displayName: name })
        .expect(200);
      expect(await nameOf(article)).toEqual({ display_name: name, full_name: name });
      const a = await su.query(
        `SELECT 1 FROM hsdg.audit_events WHERE action = 'employee.renamed' AND object_id = $1::text`,
        [article.employeeId],
      );
      expect(a.rowCount).toBeGreaterThanOrEqual(1);
    });

    it('renaming the staff record renames the login, audited', async () => {
      const name = `CL Renamed Staff ${tag}`;
      await http()
        .patch(`/api/v1/employees/${senior.employeeId}`)
        .set(await as(ADMIN))
        .send({ fullName: name })
        .expect(200);
      expect(await nameOf(senior)).toEqual({ display_name: name, full_name: name });
      const a = await su.query(
        `SELECT 1 FROM hsdg.audit_events WHERE action = 'user.renamed' AND object_id = $1::text`,
        [senior.userId],
      );
      expect(a.rowCount).toBeGreaterThanOrEqual(1);
    });
  });

  describe('7 · Home counts the filings on my own engagements', () => {
    type Summary = {
      overdueCompliance: number;
      dueSoonCompliance: number;
      myOverdueTasks: number;
      filingScope: 'mine' | 'firm';
      canSeeFirm: boolean;
    };
    const summary = async (who: Person | string, scope?: string) =>
      (
        await http()
          .get(`/api/v1/dashboard/summary${scope ? `?scope=${scope}` : ''}`)
          .set(await as(who))
          .expect(200)
      ).body as Summary;
    const overdueList = async (who: Person | string, mine: boolean) =>
      (
        await http()
          .get(
            `/api/v1/compliance?status=open&overdueOnly=true&limit=100${mine ? '&mine=true' : ''}`,
          )
          .set(await as(who))
          .expect(200)
      ).body as { total: number; items: { engagementId: string }[] };

    beforeAll(async () => {
      // An overdue GST filing on the engagement Manager `mgr` runs.
      await su.query(
        `UPDATE hsdg.compliance_instances
            SET statutory_deadline = CURRENT_DATE - 10, statutory_deadline_override = NULL
          WHERE id = (SELECT id FROM hsdg.compliance_instances
                       WHERE engagement_id = $1 AND status = 'open'
                       ORDER BY statutory_deadline LIMIT 1)`,
        [withGst],
      );
    });

    it('the Managing Partner sees their own by default and may switch to the whole firm', async () => {
      const mine = await summary(MP);
      expect(mine).toMatchObject({ filingScope: 'mine', canSeeFirm: true });
      const firm = await summary(MP, 'firm');
      expect(firm.filingScope).toBe('firm');
      expect(firm.overdueCompliance).toBeGreaterThanOrEqual(mine.overdueCompliance);
      expect(firm.overdueCompliance).toBeGreaterThanOrEqual(1);
      expect(firm.overdueCompliance).toBe((await overdueList(MP, false)).total);
      expect(mine.overdueCompliance).toBe((await overdueList(MP, true)).total);
    });

    it('a Manager counts the overdue filing on their engagement, and the list matches', async () => {
      const s = await summary(mgr);
      expect(s).toMatchObject({ filingScope: 'mine', canSeeFirm: false });
      const list = await overdueList(mgr, true);
      expect(s.overdueCompliance).toBe(list.total);
      expect(list.items.map((i) => i.engagementId)).toContain(withGst);
    });

    it('a Manager asking for the whole firm still gets their own; a bad scope is refused', async () => {
      const s = await summary(mgr, 'firm');
      expect(s.filingScope).toBe('mine');
      await http()
        .get('/api/v1/dashboard/summary?scope=everyone')
        .set(await as(mgr))
        .expect(400);
    });

    it('someone on none of those engagements counts none of them', async () => {
      const list = await overdueList(partnerOnly, true);
      expect(list.items.map((i) => i.engagementId)).not.toContain(withGst);
      expect((await summary(partnerOnly)).overdueCompliance).toBe(list.total);
    });

    it('My overdue tasks matches the overdue task list', async () => {
      const s = await summary(mgr);
      const tasks = (
        await http()
          .get('/api/v1/work/tasks?overdueOnly=true&limit=100')
          .set(await as(mgr))
          .expect(200)
      ).body as { total: number };
      expect(s.myOverdueTasks).toBe(tasks.total);
    });
  });
});
