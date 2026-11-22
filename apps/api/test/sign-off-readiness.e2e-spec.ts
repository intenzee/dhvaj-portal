import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client } from 'pg';
import { seedIdentityFixtures } from './seed.helper';
import { createTestApp } from './create-test-app';
import { freshClient } from './fresh-client.helper';

/**
 * GET /engagements/:id/sign-off-readiness — the partner's Review & sign-off
 * checklist, under the caller's RLS: blocks (open tasks, open review points)
 * stop sign-off; the rest only warn; the signer follows the review model.
 */
describe('Sign-off readiness (e2e)', () => {
  let app: INestApplication;
  let mp: string;

  const token = async (email: string): Promise<string> => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/dev-token')
      .send({ email })
      .expect(201);
    return res.body.accessToken as string;
  };
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const uniquePeriod = (): string => `SR${Date.now()}${Math.floor(Math.random() * 1000)}`;

  const firstId = async (path: string): Promise<string> => {
    const res = await request(app.getHttpServer()).get(path).set(bearer(mp)).expect(200);
    return res.body.items[0].id as string;
  };
  const employeeId = async (code: string): Promise<string> => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/employees?limit=100')
      .set(bearer(mp));
    return (res.body.items as Array<{ employeeCode: string; id: string }>).find(
      (e) => e.employeeCode === code,
    )!.id;
  };

  /** An active engagement with partner.a as EP and manager.x as manager. */
  const activeEngagement = async (pa: string, serviceCode: string): Promise<string> => {
    const entityId = await freshClient(await firstId('/api/v1/entities?search=Bharat&limit=100'));
    const serviceId = await firstId(`/api/v1/services?search=${serviceCode}&limit=100`);
    const created = await request(app.getHttpServer())
      .post('/api/v1/engagements')
      .set(bearer(pa))
      .send({
        entityId,
        serviceId,
        financialYear: '2024-25',
        periodLabel: uniquePeriod(),
        status: 'accepted',
      })
      .expect(201);
    const id = created.body.id as string;
    const patched = await request(app.getHttpServer())
      .patch(`/api/v1/engagements/${id}`)
      .set(bearer(mp))
      .send({ engagementManagerEmployeeId: await employeeId('EMP005') })
      .expect(200);
    await request(app.getHttpServer())
      .post(`/api/v1/engagements/${id}/start`)
      .set(bearer(pa))
      .send({ version: patched.body.version })
      .expect(201);
    return id;
  };

  const readiness = async (t: string, id: string) =>
    (
      await request(app.getHttpServer())
        .get(`/api/v1/engagements/${id}/sign-off-readiness`)
        .set(bearer(t))
        .expect(200)
    ).body as {
      isSigner: boolean;
      canSignOff: boolean;
      isSignedOff: boolean;
      requiresEpSignoff: boolean;
      checks: Array<{ key: string; status: string; detail: string; count?: number }>;
    };
  const check = (r: Awaited<ReturnType<typeof readiness>>, key: string) =>
    r.checks.find((c) => c.key === key)!;

  beforeAll(async () => {
    await seedIdentityFixtures();
    app = await createTestApp();
    mp = await token('mp@dhvaj.in');
  });

  afterAll(async () => {
    await app?.close();
  });

  it('lists every check; a manager-review model lets either lead sign off', async () => {
    const pa = await token('partner.a@dhvaj.in');
    const id = await activeEngagement(pa, 'ITR_FILING');
    const r = await readiness(pa, id);
    expect(r.checks.map((c) => c.key)).toEqual([
      'open_tasks',
      'review_points',
      'client_items',
      'filings',
      'documents',
      'time',
      'team',
      'invoice',
    ]);
    expect(r).toMatchObject({ isSigner: true, isSignedOff: false, requiresEpSignoff: false });
    // A fresh engagement: nothing on file, no hours, no invoice — warnings only.
    expect(check(r, 'documents').status).toBe('warn');
    expect(check(r, 'time').status).toBe('warn');
    expect(check(r, 'invoice').status).toBe('warn');
    const blocked = r.checks.some((c) => c.status === 'block');
    expect(r.canSignOff).toBe(!blocked);

    const mx = await readiness(await token('manager.x@dhvaj.in'), id);
    expect(mx.isSigner).toBe(true);
  });

  it('an open review point blocks; resolving it clears the block', async () => {
    const pa = await token('partner.a@dhvaj.in');
    const id = await activeEngagement(pa, 'ITR_FILING');
    const reviewed = await request(app.getHttpServer())
      .post(`/api/v1/engagements/${id}/reviews`)
      .set(bearer(pa))
      .send({
        reviewType: 'manager_review',
        outcome: 'returned',
        reviewPoints: [{ matter: 'Reconcile the 26AS difference' }],
      })
      .expect(201);
    expect(reviewed.body.openReviewPointCount).toBe(1);

    const r = await readiness(pa, id);
    expect(check(r, 'review_points')).toMatchObject({
      status: 'block',
      count: 1,
      detail: '1 review point still open',
    });
    expect(r.canSignOff).toBe(false);

    const list = await request(app.getHttpServer())
      .get(`/api/v1/engagements/${id}/reviews`)
      .set(bearer(pa))
      .expect(200);
    const pointId = list.body.items[0].points[0].id as string;
    await request(app.getHttpServer())
      .post(`/api/v1/engagements/${id}/review-points/${pointId}/resolve`)
      .set(bearer(pa))
      .send({ resolution: 'Matched to the bank statement' })
      .expect(201);
    expect(check(await readiness(pa, id), 'review_points').status).toBe('ok');
  });

  it('an EP-required model: the manager reads it but is not the signer', async () => {
    const pa = await token('partner.a@dhvaj.in');
    const id = await activeEngagement(pa, 'STAT_AUDIT');
    expect(await readiness(pa, id)).toMatchObject({ requiresEpSignoff: true, isSigner: true });
    const mx = await readiness(await token('manager.x@dhvaj.in'), id);
    expect(mx).toMatchObject({ isSigner: false, canSignOff: false });
  });

  it('time logged clears the Time warning', async () => {
    const pa = await token('partner.a@dhvaj.in');
    const id = await activeEngagement(pa, 'ITR_FILING');
    // A finished 90-minute entry (the API only runs live timers).
    const db = new Client({ connectionString: process.env.DATABASE_SUPERUSER_URL });
    await db.connect();
    try {
      await db.query(
        `INSERT INTO hsdg.engagement_time_entries
           (engagement_id, employee_id, started_at, ended_at, duration_seconds, stopped_reason)
         SELECT e.id, e.engagement_partner_id, '2025-01-10T04:30:00Z', '2025-01-10T06:00:00Z', 5400, 'manual'
         FROM hsdg.engagements e WHERE e.id = $1`,
        [id],
      );
    } finally {
      await db.end();
    }
    expect(check(await readiness(pa, id), 'time')).toMatchObject({
      status: 'ok',
      detail: '1.5 hours logged',
    });
  });

  it('is hidden from someone who cannot see the engagement (404)', async () => {
    const pa = await token('partner.a@dhvaj.in');
    const id = await activeEngagement(pa, 'ITR_FILING');
    await request(app.getHttpServer())
      .get(`/api/v1/engagements/${id}/sign-off-readiness`)
      .set(bearer(await token('partner.b@dhvaj.in')))
      .expect(404);
    await request(app.getHttpServer())
      .get('/api/v1/engagements/00000000-0000-4000-8000-000000000000/sign-off-readiness')
      .set(bearer(pa))
      .expect(404);
  });
});
