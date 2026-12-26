'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { UserCog, UserRoundCheck } from 'lucide-react';
import {
  ROLE,
  isBusinessFirmwide,
  type BulkClientLeadsResult,
  type ClientLeadCandidate,
  type ClientLeadFilters,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { actsOnAllClients, type Principal } from '@/lib/principal';
import { leadRolesLabel } from '@/lib/lead-people';
import { useToast } from '@/lib/toast';
import type { EntityDetail, EntityRow } from '@/lib/types';
import { Select } from '@/components/form';
import { Modal } from '@/components/modal';
import { Button } from '@/components/ui';

export type LeadRole = 'partner' | 'manager';

const selectClass =
  'rounded-md border border-line-strong bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500';

/**
 * Who may hand clients out (strict access): the Managing Partner and admins set
 * the client partner; they, partners and managers given every client set the
 * client manager. The server
 * still checks each client. Pure — tested.
 */
export function leadAbilities(principal: Principal | null): {
  canAssignPartner: boolean;
  canAssignManager: boolean;
} {
  const roles = principal?.roles ?? [];
  const firmwide = !!principal && isBusinessFirmwide(principal.effectiveRole, roles);
  return {
    canAssignPartner: firmwide,
    canAssignManager: firmwide || holds(principal, ROLE.partner) || actsOnAllClients(principal),
  };
}

/** Holds any of these roles (effective or held); tolerant of a principal without a role list. */
function holds(principal: Principal | null, ...want: string[]): boolean {
  if (!principal) return false;
  const roles: readonly string[] = principal.roles ?? [];
  return want.some((r) => principal.effectiveRole === r || roles.includes(r));
}

/**
 * The one "Partner / manager" filter's value → the list query. Values: '' (all),
 * 'mine', 'no-partner', 'p:<id>' (that partner's clients), 'm:<id>'. Pure — tested.
 */
export function leadFilterParams(value: string): ClientLeadFilters {
  if (value === 'mine') return { mine: 'any' };
  if (value === 'no-partner') return { noPartner: true };
  if (value.startsWith('p:')) return { clientPartnerId: value.slice(2) };
  if (value.startsWith('m:')) return { clientManagerId: value.slice(2) };
  return {};
}

/** A toast line for POST /entities/leads/bulk. Pure — tested. */
export function bulkLeadsMessage(r: BulkClientLeadsResult, role: LeadRole): string {
  const who = role === 'partner' ? 'partner' : 'manager';
  const done = `${r.updated} client${r.updated === 1 ? '' : 's'} given the new ${who}`;
  if (r.skipped.length === 0) return `${done}.`;
  const first = r.skipped[0]!.reason;
  return `${done}; ${r.skipped.length} skipped (${first}).`;
}

export function useLeadCandidates(role: LeadRole, enabled = true) {
  return useQuery({
    queryKey: ['entities', 'lead-candidates', role],
    queryFn: () => apiFetch<ClientLeadCandidate[]>(`/entities/lead-candidates?role=${role}`),
    enabled,
    staleTime: 60_000,
  });
}

/**
 * Strict access on the clients list: Partner and Manager columns, the
 * "Partner / manager" filter, and bulk "Assign partner… / Assign to manager…"
 * buttons for the selected rows.
 */
export function useClientListLeads(onFilterChange: () => void) {
  const { principal } = useAuth();
  const { canAssignPartner, canAssignManager } = leadAbilities(principal);
  const isLead =
    holds(principal, ROLE.partner, ROLE.managingPartner, ROLE.admin) || actsOnAllClients(principal);
  const partners = useLeadCandidates('partner', isLead);
  const managers = useLeadCandidates('manager', isLead);
  const [value, setValue] = useState('');
  const [assigning, setAssigning] = useState<LeadRole | null>(null);

  const columns: ColumnDef<EntityRow, unknown>[] = [
    {
      id: 'clientPartner',
      header: 'Partner',
      cell: ({ row }) =>
        row.original.clientPartner?.fullName ?? <span className="text-ink-faint">—</span>,
    },
    {
      id: 'clientManager',
      header: 'Manager',
      cell: ({ row }) =>
        row.original.clientManager?.fullName ?? <span className="text-ink-faint">—</span>,
    },
  ];

  const filter = (
    <select
      aria-label="Partner / manager"
      value={value}
      onChange={(e) => {
        setValue(e.target.value);
        onFilterChange();
      }}
      className={selectClass}
    >
      <option value="">All partners &amp; managers</option>
      <option value="mine">My clients</option>
      {canAssignPartner && <option value="no-partner">No partner yet</option>}
      {(partners.data ?? []).length > 0 && (
        <optgroup label="Partner">
          {partners.data!.map((p) => (
            <option key={p.id} value={`p:${p.id}`}>
              {p.fullName}
            </option>
          ))}
        </optgroup>
      )}
      {(managers.data ?? []).length > 0 && (
        <optgroup label="Manager">
          {managers.data!.map((p) => (
            <option key={p.id} value={`m:${p.id}`}>
              {p.fullName}
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );

  const canAssign = canAssignPartner || canAssignManager;
  const bulkActions = (entityIds: string[], done: () => void) => (
    <>
      {canAssignManager && (
        <Button size="sm" variant="secondary" onClick={() => setAssigning('manager')}>
          <UserCog className="h-4 w-4" /> Assign to manager…
        </Button>
      )}
      {canAssignPartner && (
        <Button size="sm" variant="secondary" onClick={() => setAssigning('partner')}>
          <UserRoundCheck className="h-4 w-4" /> Assign partner…
        </Button>
      )}
      {assigning && (
        <AssignLeadModal
          role={assigning}
          entityIds={entityIds}
          onClose={() => setAssigning(null)}
          onDone={() => {
            setAssigning(null);
            done();
          }}
        />
      )}
    </>
  );

  return {
    /** For the list query. */
    leads: leadFilterParams(value),
    filter,
    columns,
    /** May this user select rows to hand out? */
    canAssign,
    bulkActions,
  };
}

function AssignLeadModal({
  role,
  entityIds,
  onClose,
  onDone,
}: {
  role: LeadRole;
  entityIds: string[];
  onClose: () => void;
  onDone: () => void;
}): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const candidates = useLeadCandidates(role);
  const [personId, setPersonId] = useState('');
  const n = entityIds.length;
  const assign = useMutation({
    mutationFn: () =>
      apiFetch<BulkClientLeadsResult>('/entities/leads/bulk', {
        method: 'POST',
        body: {
          entityIds,
          ...(role === 'partner'
            ? { clientPartnerId: personId || null }
            : { clientManagerId: personId || null }),
        },
      }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['entities'] });
      qc.invalidateQueries({ queryKey: ['entity'] });
      toast(bulkLeadsMessage(r, role), r.skipped.length ? 'error' : 'success');
      onDone();
    },
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not assign the clients.', 'error'),
  });
  const title = role === 'partner' ? 'Assign partner' : 'Assign to manager';
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      description={
        role === 'partner'
          ? `${n} client${n === 1 ? '' : 's'}. The partner sees them and hands them to a manager.`
          : `${n} client${n === 1 ? '' : 's'}. The manager sees them and assigns the engagements to the team.`
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={assign.isPending} onClick={() => assign.mutate()}>
            {personId ? 'Assign' : 'Remove'}
          </Button>
        </>
      }
    >
      <Select
        value={personId}
        onChange={(e) => setPersonId(e.target.value)}
        aria-label={role === 'partner' ? 'Partner' : 'Manager'}
      >
        <option value="">{role === 'partner' ? 'No partner' : 'No manager'}</option>
        {(candidates.data ?? []).map((p) => (
          <option key={p.id} value={p.id}>
            {p.fullName} — {leadRolesLabel(p.roles, p.gradeName)}
            {p.officeCode ? ` (${p.officeCode})` : ''}
          </option>
        ))}
      </Select>
    </Modal>
  );
}

/**
 * Client 360 header: "Partner: … · Manager: …", each with an inline Change for
 * whoever may set it (canSetPartner / canSetManager from the API).
 */
export function ClientLeadsLine({
  entity,
}: {
  entity: Pick<
    EntityDetail,
    'id' | 'version' | 'clientPartner' | 'clientManager' | 'canSetPartner' | 'canSetManager'
  >;
}): JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-ink-muted">
      <LeadField entity={entity} role="partner" />
      <LeadField entity={entity} role="manager" />
    </div>
  );
}

function LeadField({
  entity,
  role,
}: {
  entity: Pick<
    EntityDetail,
    'id' | 'version' | 'clientPartner' | 'clientManager' | 'canSetPartner' | 'canSetManager'
  >;
  role: LeadRole;
}): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const current = role === 'partner' ? entity.clientPartner : entity.clientManager;
  const canSet = role === 'partner' ? entity.canSetPartner : entity.canSetManager;
  const [editing, setEditing] = useState(false);
  const [personId, setPersonId] = useState(current?.id ?? '');
  const candidates = useLeadCandidates(role, editing);
  const save = useMutation({
    mutationFn: () =>
      apiFetch(`/entities/${entity.id}/leads`, {
        method: 'PATCH',
        body: {
          version: entity.version,
          ...(role === 'partner'
            ? { clientPartnerId: personId || null }
            : { clientManagerId: personId || null }),
        },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['entity', entity.id] });
      qc.invalidateQueries({ queryKey: ['entities'] });
      toast(role === 'partner' ? 'Client partner saved.' : 'Client manager saved.', 'success');
      setEditing(false);
    },
    onError: (err) => toast(err instanceof ApiError ? err.message : 'Could not save.', 'error'),
  });
  const label = role === 'partner' ? 'Partner' : 'Manager';
  return (
    <span className="flex flex-wrap items-center gap-2">
      {role === 'partner' ? (
        <UserRoundCheck className="h-4 w-4 text-ink-faint" aria-hidden />
      ) : (
        <UserCog className="h-4 w-4 text-ink-faint" aria-hidden />
      )}
      <span>
        {label}:{' '}
        <span className={current ? 'font-medium text-ink' : 'text-ink-faint'}>
          {current?.fullName ?? 'not assigned'}
        </span>
      </span>
      {canSet && !editing && (
        <button
          type="button"
          className="text-xs font-medium text-primary-600 hover:underline"
          onClick={() => {
            setPersonId(current?.id ?? '');
            setEditing(true);
          }}
        >
          + {current ? 'Change' : 'Assign'}
        </button>
      )}
      {editing && (
        <>
          <Select
            aria-label={`Client ${label.toLowerCase()}`}
            value={personId}
            onChange={(e) => setPersonId(e.target.value)}
            className="w-56"
          >
            <option value="">No {label.toLowerCase()}</option>
            {/* The current lead stays shown, marked, even if they no longer qualify. */}
            {current && !(candidates.data ?? []).some((p) => p.id === current.id) && (
              <option value={current.id} disabled>
                {current.fullName} (current)
              </option>
            )}
            {(candidates.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.fullName} — {leadRolesLabel(p.roles, p.gradeName)}
                {p.id === current?.id ? ' (current)' : ''}
              </option>
            ))}
          </Select>
          <Button
            size="sm"
            disabled={save.isPending || personId === (current?.id ?? '')}
            onClick={() => save.mutate()}
          >
            Save
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setEditing(false)}>
            − Cancel
          </Button>
        </>
      )}
    </span>
  );
}
