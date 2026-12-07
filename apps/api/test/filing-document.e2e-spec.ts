// Client upload on (the filing document's request mints a link) — before the app is built.
import './client-upload-env';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Client } from 'pg';
import { STRICT_FIRM_CHECKS } from '@hsdg/contracts';
import { seedIdentityFixtures } from './seed.helper';
import { createTestApp } from './create-test-app';
import { freshClient } from './fresh-client.helper';

/**
 * Change list 8 — one document per filing. A single "Filing document" box (PDF
 * / JPG / PNG); a re-upload replaces it and the earlier file stays as an
 * earlier version; lodging uses it; one client request per filing, whose link
 * uploads into the box; uploads no longer tick checklist steps.
 */
describe('One document per filing (e2e)', () => {
  let app: INestApplication;
  let su: Client;
  let mp: string;
  let pa: string;
  let mx: string;
  let sy: string;

  const http = () => request(app.getHttpServer());
  const token = async (email: string): Promise<string> => {
    const res = await http().post('/api/v1/auth/dev-token').send({ email }).expect(201);
    return res.body.accessToken as string;
  };
  const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
  const unique = (): string => `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const b64 = (s: string) => Buffer.from(s).toString('base64');
  const employeeId = async (code: string): Promise<string> => {
    const r = await su.query<{ id: string }>(
      `SELECT id FROM hsdg.employees WHERE employee_code = $1`,
      [code],
    );
    return r.rows[0]!.id;
  };

  /** An engagement (EP partner A, manager X, Senior Y on the team) with one 3B filing. */
  const setup = async (): Promise<{
    eng: string;
    inst: string;
    task: string;
    reg: string;
    entityId: string;
  }> => {
    // One standing Compliance engagement per client, so each setup gets its own.
    const entityId = await freshClient(
      (await http().get('/api/v1/entities?search=Bharat&limit=100').set(bearer(mp))).body.items[0]
        .id as string,
    );
    // Partner A is the client's partner, so strict "assigned clients only" lets them open it.
    await su.query(`UPDATE hsdg.entities SET client_partner_id = $2 WHERE id = $1`, [
      entityId,
      await employeeId('EMP003'),
    ]);
    const serviceId = (
      await http().get('/api/v1/services?search=ITR_FILING&limit=100').set(bearer(mp))
    ).body.items[0].id as string;
    const created = await http()
      .post('/api/v1/engagements')
      .set(bearer(pa))
      .send({
        entityId,
        serviceId,
        financialYear: '2026-27',
        periodLabel: `FW${unique()}`,
        status: 'accepted',
      })
      .expect(201);
    const eng = created.body.id as string;
    await http()
      .patch(`/api/v1/engagements/${eng}`)
      .set(bearer(mp))
      .send({ engagementManagerEmployeeId: await employeeId('EMP005') })
      .expect(200);
    await http()
      .post(`/api/v1/engagements/${eng}/team`)
      .set(bearer(await token('mp@dhvaj.in')))
      .send({ employeeId: await employeeId('EMP006'), roleOnEngagement: 'in_charge' })
      .expect(201);

    const code = `GST_GSTR3B_${unique()}`;
    const rule = await http()
      .post('/api/v1/compliance-rules')
      .set(bearer(mp))
      .send({ code, name: 'GSTR-3B', dueDateCategory: 'STATUTORY_RULE' })
      .expect(201);
    await http()
      .post(`/api/v1/compliance-rules/${rule.body.id}/versions`)
      .set(bearer(mp))
      .send({
        effectiveFrom: '2017-04-01',
        calculationBasis: 'period_end',
        offsetDays: 20,
        workingDayAdjustment: 'none',
      })
      .expect(201);
    const gen = await http()
      .post(`/api/v1/engagements/${eng}/compliance`)
      .set(bearer(pa))
      .send({ complianceRuleCode: code, referenceDate: '2026-09-30' })
      .expect(201);
    const inst = gen.body.id as string;

    // Shape it as a GST summary filing for September on a GSTIN (the
    // calendar generator does this on main; here the superuser stands in).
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
    await su.query(
      `UPDATE hsdg.compliance_instances
          SET registration_id = $2, section = 'summary', financial_year = '2026-27', period_key = '2026-09',
              period_start = '2026-09-01', period_end = '2026-09-30', statutory_deadline = '2026-10-20'
        WHERE id = $1`,
      [inst, reg.rows[0]!.id],
    );
    const t = await su.query<{ id: string }>(
      `UPDATE hsdg.tasks SET assigned_to_employee_id = $2, reviewer_employee_id = $3
        WHERE source_compliance_instance_id = $1 RETURNING id`,
      [inst, await employeeId('EMP006'), await employeeId('EMP005')],
    );
    return { eng, inst, task: t.rows[0]!.id, reg: reg.rows[0]!.id, entityId };
  };

  const ws = (t: string, inst: string) =>
    http().get(`/api/v1/compliance-instances/${inst}`).set(bearer(t));
  // Change list 8: a document no longer ticks its step — the step is ticked by hand.
  const tick = async (t: string, inst: string, itemCode: string, status = 200) => {
    const cur = (await ws(t, inst).expect(200)).body;
    const item = cur.checklist.find((c: { itemCode: string }) => c.itemCode === itemCode);
    return (
      await http()
        .patch(`/api/v1/compliance-instances/${inst}/items/${item.id}`)
        .set(bearer(t))
        .send({ status: 'done', version: item.version })
        .expect(status)
    ).body;
  };
  const act = (t: string, eng: string, task: string, action: string, body: object = {}) =>
    http().post(`/api/v1/engagements/${eng}/tasks/${task}/${action}`).set(bearer(t)).send(body);

  const fullFigures = Object.fromEntries(
    ['output', 'itc', 'cash'].flatMap((p) =>
      ['igst', 'cgst', 'sgst', 'cess'].map((h) => [`${p}_${h}`, 100]),
    ),
  );

  beforeAll(async () => {
    await seedIdentityFixtures();
    app = await createTestApp();
    su = new Client({ connectionString: process.env.DATABASE_SUPERUSER_URL });
    await su.connect();
    mp = await token('mp@dhvaj.in');
    pa = await token('partner.a@dhvaj.in');
    mx = await token('manager.x@dhvaj.in');
    sy = await token('senior.y@dhvaj.in');
  });

  const putDoc = (t: string, inst: string, filename: string, contentType: string) =>
    http()
      .post(`/api/v1/compliance-instances/${inst}/filing-document`)
      .set(bearer(t))
      .send({ filename, contentType, contentBase64: b64(`${filename} bytes`) });

  afterAll(async () => {
    await su?.query(`UPDATE hsdg.firm_settings SET strict_checks = $1::jsonb`, [
      JSON.stringify(STRICT_FIRM_CHECKS),
    ]);
    await su?.end();
    await app?.close();
  });

  it('keeps one document per filing, replaces it with history, and lodges with it', async () => {
    const { eng, inst, task } = await setup();
    const first = (await ws(sy, inst).expect(200)).body;
    expect(first.filingDocument).toMatchObject({
      current: null,
      earlier: [],
      openRequest: null,
      canUpload: true,
      canRequest: true,
    });
    // The box is not a slot.
    expect(first.slots.map((s: { slotCode: string }) => s.slotCode)).not.toContain('FILING_DOC');

    // Only a PDF, JPG or PNG.
    await putDoc(sy, inst, 'sales.xlsx', 'application/vnd.ms-excel').expect(400);

    const v1 = (await putDoc(sy, inst, 'gstr3b-sep.pdf', 'application/pdf').expect(201)).body;
    expect(v1.filingDocument.current).toMatchObject({
      filename: 'gstr3b-sep.pdf',
      uploadedByName: 'Senior Y',
      fromClient: false,
    });
    const v2 = (await putDoc(mx, inst, 'gstr3b-sep-signed.png', 'image/png').expect(201)).body;
    expect(v2.filingDocument.current).toMatchObject({
      filename: 'gstr3b-sep-signed.png',
      uploadedByName: 'Manager X',
    });
    expect(v2.filingDocument.earlier).toHaveLength(1);
    expect(v2.filingDocument.earlier[0]).toMatchObject({
      id: v1.filingDocument.current.id,
      filename: 'gstr3b-sep.pdf',
      uploadedByName: 'Senior Y',
      uploadedAt: expect.any(String),
    });
    // Nothing deleted: both files are live documents on the filing.
    const live = await su.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM hsdg.documents
        WHERE compliance_instance_id = $1 AND slot_code = 'FILING_DOC' AND status = 'active'
          AND deleted_at IS NULL`,
      [inst],
    );
    expect(live.rows[0]!.n).toBe(2);
    const audit = await su.query<{ after_state: { replaced: string | null } }>(
      `SELECT after_state FROM hsdg.audit_events
        WHERE action = 'filing.document_uploaded' AND object_id = $1 ORDER BY occurred_at`,
      [inst],
    );
    expect(audit.rows.map((r) => r.after_state.replaced)).toEqual([
      null,
      v1.filingDocument.current.id,
    ]);

    // Uploading no longer ticks a step: the client approval is ticked by hand.
    await http()
      .post(`/api/v1/compliance-instances/${inst}/slots/CLIENT_APPROVAL/documents`)
      .set(bearer(sy))
      .send({ filename: 'approval.pdf', contentType: 'application/pdf', contentBase64: b64('a') })
      .expect(201);
    const afterUpload = (await ws(sy, inst).expect(200)).body;
    expect(
      afterUpload.checklist.find((c: { itemCode: string }) => c.itemCode === 'CLIENT_APPROVAL'),
    ).toMatchObject({ status: 'open', autoTick: null });

    // Walk it to Ready to file and lodge without naming a document: the box's is used.
    await act(sy, eng, task, 'start').expect(201);
    await act(sy, eng, task, 'send-for-review').expect(201);
    await act(mx, eng, task, 'start-review').expect(201);
    await act(mx, eng, task, 'approve').expect(201);
    const ready = await tick(sy, inst, 'CLIENT_APPROVAL');
    expect(ready.instance.workflowStatus).toBe('ready_to_file');
    await http()
      .put(`/api/v1/compliance-instances/${inst}/figures`)
      .set(bearer(sy))
      .send({ figures: fullFigures })
      .expect(200);
    const lodged = (
      await http()
        .post(`/api/v1/compliance-instances/${inst}/lodge`)
        .set(bearer(sy))
        .send({ referenceNo: 'AA1909261234567', filedOn: '2026-10-10' })
        .expect(201)
    ).body;
    expect(lodged.filing.ackDocumentId).toBe(v2.filingDocument.current.id);
    expect(lodged.filingDocument).toMatchObject({ canRequest: false });

    // After the lodge: only a lead replaces the document it was lodged with.
    await putDoc(sy, inst, 'gstr3b-sep-v3.pdf', 'application/pdf').expect(403);
    const replaced = (await putDoc(mx, inst, 'gstr3b-sep-v3.pdf', 'application/pdf').expect(201))
      .body;
    expect(replaced.filing.ackDocumentId).toBe(replaced.filingDocument.current.id);
    expect(replaced.filingDocument.earlier).toHaveLength(2);
  });

  it('needs the filing document to lodge while the firm requires it', async () => {
    const { eng, inst, task } = await setup();
    await act(sy, eng, task, 'start').expect(201);
    await act(sy, eng, task, 'send-for-review').expect(201);
    await act(mx, eng, task, 'start-review').expect(201);
    await act(mx, eng, task, 'approve').expect(201);
    await tick(sy, inst, 'CLIENT_APPROVAL');
    await http()
      .put(`/api/v1/compliance-instances/${inst}/figures`)
      .set(bearer(sy))
      .send({ figures: fullFigures })
      .expect(200);
    const refused = await http()
      .post(`/api/v1/compliance-instances/${inst}/lodge`)
      .set(bearer(sy))
      .send({ referenceNo: 'AA1909261234567', filedOn: '2026-10-10' })
      .expect(400);
    expect(refused.body.message).toBe('Upload the filing document before lodging.');
  });

  it('raises one client request per filing; the link uploads one file into the box', async () => {
    const { inst } = await setup();
    const asked = await http()
      .post(`/api/v1/compliance-instances/${inst}/filing-document/request`)
      .set(bearer(sy))
      .send({})
      .expect(201);
    expect(asked.body.workspace.filingDocument.openRequest).toMatchObject({ hasLink: true });
    expect(asked.body.workspace.filingDocument.canRequest).toBe(false);
    const token = asked.body.link.token as string;
    // One request per filing.
    await http()
      .post(`/api/v1/compliance-instances/${inst}/filing-document/request`)
      .set(bearer(sy))
      .send({})
      .expect(409);
    const deps = await su.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM hsdg.client_dependencies
        WHERE compliance_instance_id = $1 AND slot_code = 'FILING_DOC'`,
      [inst],
    );
    expect(deps.rows[0]!.n).toBe(1);

    const info = await http().get(`/api/v1/client-upload/${token}`).expect(200);
    expect(info.body).toMatchObject({ valid: true, uploadsRemaining: 1 });
    await http()
      .post(`/api/v1/client-upload/${token}`)
      .send({
        filename: 'gstr3b-from-client.pdf',
        contentType: 'application/pdf',
        contentBase64: b64('client pdf'),
      })
      .expect(201);
    // One file: the link is used up.
    expect((await http().get(`/api/v1/client-upload/${token}`).expect(200)).body).toMatchObject({
      uploadsRemaining: 0,
    });
    await http()
      .post(`/api/v1/client-upload/${token}`)
      .send({ filename: 'again.pdf', contentType: 'application/pdf', contentBase64: b64('x') })
      .expect(400);
    const after = (await ws(sy, inst).expect(200)).body;
    expect(after.filingDocument.current).toMatchObject({
      filename: 'gstr3b-from-client.pdf',
      fromClient: true,
    });
    // The request is received and closed.
    expect(after.filingDocument.openRequest).toBeNull();
  });
});
