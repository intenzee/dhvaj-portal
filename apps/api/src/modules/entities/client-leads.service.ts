import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import {
  isBusinessFirmwide,
  type BulkClientLeadsInput,
  type BulkClientLeadsResult,
  type ClientLeadCandidate,
  type UpdateClientLeadsInput,
} from '@hsdg/contracts';
import { DatabaseService } from '../../database/database.service';
import type { RlsContext } from '../../database/rls-context';
import { AuditService } from '../audit/audit.service';
import { EntitiesService, translatePgError } from './entities.service';
import type { EntityDetail } from './entities.types';

export type ClientLeadRole = 'partner' | 'manager';

/**
 * May this person hold the lead? RBAC-2: any role they hold counts — someone
 * who is both Partner and Manager is offered for both.
 */
const mayHold = (p: LeadPersonRow, role: ClientLeadRole): boolean =>
  role === 'partner' ? p.can_partner : p.can_manager;

interface LeadPersonRow {
  id: string;
  full_name: string;
  grade_slug: string;
  grade_name: string;
  is_partner_grade: boolean;
  office_code: string;
  is_active: boolean;
  main_role: string | null;
  /** Holds Partner / Managing Partner (hsdg.can_be_engagement_partner). */
  can_partner: boolean;
  /** Holds the Manager role (hsdg.can_be_engagement_manager). */
  can_manager: boolean;
  role_slugs: string[];
}

interface LeadsRow {
  id: string;
  legal_name: string;
  version: number;
  client_partner_id: string | null;
  client_manager_id: string | null;
  /** The caller was given every client, so may hand any to another manager. */
  sees_all: boolean;
}

/**
 * RBAC-1 · Who a client belongs to. The Managing Partner (or an administrator)
 * gives a client its partner; the partner — or the Managing Partner — hands it
 * to a manager. Under strict access those two links are how anyone below the
 * Managing Partner sees the client and its engagements (RLS does the seeing;
 * this service decides who may change the links). Audited as
 * `entity.leads_changed`.
 */
@Injectable()
export class ClientLeadsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
    private readonly entities: EntitiesService,
  ) {}

  /** People who may be made a client's partner or manager (active, by name). */
  async candidates(ctx: RlsContext, role: ClientLeadRole): Promise<ClientLeadCandidate[]> {
    return this.db.withRlsContext(ctx, async (client) => {
      const people = await this.people(client);
      return [...people.values()]
        .filter((p) => p.is_active && mayHold(p, role))
        .map((p) => ({
          id: p.id,
          fullName: p.full_name,
          gradeSlug: p.grade_slug,
          gradeName: p.grade_name,
          isPartner: p.is_partner_grade,
          officeCode: p.office_code,
          active: p.is_active,
          roles: p.role_slugs ?? [],
        }));
    });
  }

  /** PATCH /entities/:id/leads */
  async update(ctx: RlsContext, id: string, input: UpdateClientLeadsInput): Promise<EntityDetail> {
    return this.db.withRlsContext(ctx, async (client) => {
      const before = await this.row(client, id);
      if (!before) throw new NotFoundException('Client not found.');
      const people = await this.people(client);
      this.checkPeople(people, input);
      const refusal = this.refusal(ctx, before, input);
      if (refusal) throw new ForbiddenException(refusal);
      if (before.version !== input.version) {
        throw new ConflictException(
          'This client was changed by someone else. Refresh and try again.',
        );
      }
      await this.write(client, ctx, before, input);
      const after = await this.entities.detailWith(client, id);
      return after!;
    });
  }

  /** POST /entities/leads/bulk — each client on its own; the rest still go through. */
  async bulk(ctx: RlsContext, input: BulkClientLeadsInput): Promise<BulkClientLeadsResult> {
    if (input.clientPartnerId === undefined && input.clientManagerId === undefined) {
      throw new BadRequestException('Pick a partner or a manager to give the clients to.');
    }
    return this.db.withRlsContext(ctx, async (client) => {
      const people = await this.people(client);
      this.checkPeople(people, input);
      const result: BulkClientLeadsResult = { updated: 0, skipped: [] };
      for (const entityId of [...new Set(input.entityIds)]) {
        const before = await this.row(client, entityId);
        if (!before) {
          result.skipped.push({ entityId, reason: 'Not found, or you cannot see it.' });
          continue;
        }
        const refusal = this.refusal(ctx, before, input);
        if (refusal) {
          result.skipped.push({ entityId, reason: refusal });
          continue;
        }
        if (await this.write(client, ctx, before, input)) result.updated += 1;
      }
      return result;
    });
  }

  // ── internals ──────────────────────────────────────────────────────────

  private async row(client: PoolClient, id: string): Promise<LeadsRow | null> {
    const { rows } = await client.query<LeadsRow>(
      `SELECT id, legal_name, version, client_partner_id, client_manager_id,
              hsdg.ctx_sees_all_clients() AS sees_all
         FROM hsdg.entities WHERE id = $1 AND merged_into_id IS NULL`,
      [id],
    );
    return rows[0] ?? null;
  }

  private async people(client: PoolClient): Promise<Map<string, LeadPersonRow>> {
    const { rows } = await client.query<LeadPersonRow>(`SELECT * FROM hsdg.client_lead_people()`);
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** The people named must exist, be with the firm, and hold the right role. */
  private checkPeople(
    people: Map<string, LeadPersonRow>,
    input: { clientPartnerId?: string | null; clientManagerId?: string | null },
  ): void {
    const check = (id: string | null | undefined, role: ClientLeadRole): void => {
      if (!id) return;
      const p = people.get(id);
      if (!p) throw new BadRequestException('That person was not found.');
      if (!p.is_active) throw new BadRequestException(`${p.full_name} has left the firm.`);
      if (!mayHold(p, role)) {
        throw new BadRequestException(
          role === 'partner'
            ? `${p.full_name} is not a Partner. A client's partner must be a Partner or the Managing Partner.`
            : `${p.full_name} is not a Manager. A client's manager must be a Manager or above.`,
        );
      }
    };
    check(input.clientPartnerId, 'partner');
    check(input.clientManagerId, 'manager');
  }

  /** Why the caller may not make this change, or null when they may. */
  private refusal(
    ctx: RlsContext,
    before: LeadsRow,
    input: { clientPartnerId?: string | null; clientManagerId?: string | null },
  ): string | null {
    const firmwide = isBusinessFirmwide(ctx.role, ctx.roles);
    const partnerChanges =
      input.clientPartnerId !== undefined && input.clientPartnerId !== before.client_partner_id;
    const managerChanges =
      input.clientManagerId !== undefined && input.clientManagerId !== before.client_manager_id;
    if (partnerChanges && !firmwide) {
      return "Only the Managing Partner or an administrator can change a client's partner.";
    }
    const isClientPartner = !!ctx.employeeId && before.client_partner_id === ctx.employeeId;
    if (managerChanges && !firmwide && !isClientPartner && !before.sees_all) {
      return "Only the client's partner, the Managing Partner or an administrator can change its manager.";
    }
    return null;
  }

  /** Write the change and audit it; false when nothing changed. */
  private async write(
    client: PoolClient,
    ctx: RlsContext,
    before: LeadsRow,
    input: { clientPartnerId?: string | null; clientManagerId?: string | null },
  ): Promise<boolean> {
    const partner =
      input.clientPartnerId !== undefined ? input.clientPartnerId : before.client_partner_id;
    const manager =
      input.clientManagerId !== undefined ? input.clientManagerId : before.client_manager_id;
    if (partner === before.client_partner_id && manager === before.client_manager_id) {
      return false;
    }
    let updated: number;
    try {
      const res = await client.query(
        `UPDATE hsdg.entities
            SET client_partner_id = $2, client_manager_id = $3, version = version + 1
          WHERE id = $1 AND version = $4`,
        [before.id, partner, manager, before.version],
      );
      updated = res.rowCount ?? 0;
    } catch (err) {
      throw translatePgError(err);
    }
    if (updated === 0) {
      throw new ConflictException(
        `${before.legal_name} was changed by someone else. Refresh and try again.`,
      );
    }
    await this.audit.recordWith(client, ctx, {
      action: 'entity.leads_changed',
      objectType: 'entity',
      objectId: before.id,
      before: {
        clientPartnerId: before.client_partner_id,
        clientManagerId: before.client_manager_id,
      },
      after: { clientPartnerId: partner, clientManagerId: manager },
    });
    return true;
  }
}
