'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { UsersRound } from 'lucide-react';
import {
  BULK_ENGAGEMENT_PEOPLE_MAX,
  PERMISSION,
  ROLE,
  TEAM_ROLES,
  type BulkEngagementPeopleInput,
  type BulkEngagementPeopleResult,
  type TeamRole,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useActiveEmployees } from '@/lib/employees';
import { humanize } from '@/lib/format';
import { can, type Principal } from '@/lib/principal';
import { useToast } from '@/lib/toast';
import type { EngagementLeadRow, EngagementRow } from '@/lib/types';
import { Field, Input, Select } from '@/components/form';
import { Modal } from '@/components/modal';
import { Button } from '@/components/ui';

const LEAD_ROLES: readonly string[] = [
  ROLE.managingPartner,
  ROLE.admin,
  ROLE.partner,
  ROLE.manager,
];

/**
 * Who gets the bulk "Assign people" bar on the Engagements list: anyone who
 * reads engagements and leads work (engagement.assign, or holds Managing
 * Partner / admin / Partner / Manager). The API still checks each engagement.
 * Pure — tested.
 */
export function mayBulkAssignPeople(principal: Principal | null): boolean {
  if (!principal || !can(principal, PERMISSION.engagementRead)) return false;
  if (can(principal, PERMISSION.engagementAssign)) return true;
  const held: readonly string[] = [
    ...(principal.roles ?? []),
    ...(principal.effectiveRole ? [principal.effectiveRole] : []),
  ];
  return held.some((r) => LEAD_ROLES.includes(r));
}

export interface BulkPeopleForm {
  partnerId: string;
  managerId: string;
  memberIds: readonly string[];
  memberRole: TeamRole;
  reason: string;
}

/** The POST body, or null while nothing would change. Pure — tested. */
export function bulkPeopleBody(
  engagementIds: readonly string[],
  f: BulkPeopleForm,
): BulkEngagementPeopleInput | null {
  if (!f.partnerId && !f.managerId && f.memberIds.length === 0) return null;
  return {
    engagementIds: [...engagementIds],
    ...(f.partnerId ? { engagementPartnerId: f.partnerId } : {}),
    ...(f.managerId ? { engagementManagerId: f.managerId } : {}),
    ...(f.memberIds.length
      ? {
          addMembers: f.memberIds.map((employeeId) => ({
            employeeId,
            roleOnEngagement: f.memberRole,
          })),
        }
      : {}),
    ...(f.reason.trim() ? { reason: f.reason.trim() } : {}),
  };
}

/** "Updated 3 · unchanged 1 · skipped 1" and one line per skip. Pure — tested. */
export function bulkPeopleSummary(r: BulkEngagementPeopleResult): {
  headline: string;
  skips: string[];
} {
  return {
    headline: `Updated ${r.updated} · unchanged ${r.unchanged} · skipped ${r.skipped.length}`,
    skips: r.skipped.map((s) => `${s.engagementCode ?? 'An engagement'}: ${s.reason}`),
  };
}

/**
 * RBAC-2 · the Engagements list's row selection and bulk "Assign people" bar,
 * in one hook (as the Clients page's team pieces): a select column first, and
 * the bar above the table while rows are ticked.
 */
export function useEngagementBulkPeople() {
  const { principal } = useAuth();
  const enabled = mayBulkAssignPeople(principal);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [assigning, setAssigning] = useState(false);

  const toggle = (id: string): void =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const withSelectColumn = (
    columns: ColumnDef<EngagementRow, unknown>[],
    rows: EngagementRow[],
  ): ColumnDef<EngagementRow, unknown>[] => {
    if (!enabled) return columns;
    const allOnPage = rows.length > 0 && rows.every((r) => selected.has(r.id));
    const select: ColumnDef<EngagementRow, unknown> = {
      id: 'select',
      header: () => (
        <input
          type="checkbox"
          aria-label="Select all on this page"
          checked={allOnPage}
          onChange={() =>
            setSelected((s) => {
              const n = new Set(s);
              for (const r of rows) {
                if (allOnPage) n.delete(r.id);
                else n.add(r.id);
              }
              return n;
            })
          }
        />
      ),
      cell: ({ row }) => (
        // Ticking a box must not open the engagement (the row is clickable).
        <span onClick={(ev) => ev.stopPropagation()}>
          <input
            type="checkbox"
            aria-label={`Select ${row.original.engagementCode}`}
            checked={selected.has(row.original.id)}
            onChange={() => toggle(row.original.id)}
          />
        </span>
      ),
    };
    return [select, ...columns];
  };

  const tooMany = selected.size > BULK_ENGAGEMENT_PEOPLE_MAX;
  const bulkBar =
    enabled && selected.size > 0 ? (
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-primary-200 bg-primary-50 px-4 py-2 text-sm text-primary-700">
        <span>
          {selected.size} selected
          {tooMany ? ` (at most ${BULK_ENGAGEMENT_PEOPLE_MAX} at a time)` : ''}
        </span>
        <Button size="sm" disabled={tooMany} onClick={() => setAssigning(true)}>
          <UsersRound className="h-4 w-4" /> Assign people…
        </Button>
        <button
          type="button"
          className="text-xs hover:underline"
          onClick={() => setSelected(new Set())}
        >
          Clear
        </button>
        {assigning && (
          <AssignPeopleModal
            engagementIds={[...selected]}
            onClose={() => setAssigning(false)}
            onDone={() => setSelected(new Set())}
          />
        )}
      </div>
    ) : null;

  return { withSelectColumn, bulkBar };
}

export function AssignPeopleModal({
  engagementIds,
  onClose,
  onDone,
}: {
  engagementIds: string[];
  onClose: () => void;
  /** After a request went through (clears the selection). */
  onDone: () => void;
}): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const { principal } = useAuth();
  const canSetPartner = can(principal, PERMISSION.engagementAssign);
  const leads = useQuery({
    queryKey: ['employees', 'leads'],
    queryFn: () => apiFetch<EngagementLeadRow[]>('/employees/leads'),
  });
  const staff = useActiveEmployees();
  const [form, setForm] = useState<BulkPeopleForm>({
    partnerId: '',
    managerId: '',
    memberIds: [],
    memberRole: 'member',
    reason: '',
  });
  const [filter, setFilter] = useState('');
  const [result, setResult] = useState<BulkEngagementPeopleResult | null>(null);
  const set = (patch: Partial<BulkPeopleForm>): void => setForm((f) => ({ ...f, ...patch }));
  const body = bulkPeopleBody(engagementIds, form);
  const n = engagementIds.length;

  const save = useMutation({
    mutationFn: (b: BulkEngagementPeopleInput) =>
      apiFetch<BulkEngagementPeopleResult>('/engagements/people/bulk', {
        method: 'POST',
        body: b,
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['engagements'] });
      void qc.invalidateQueries({ queryKey: ['engagement'] });
      const summary = bulkPeopleSummary(r);
      toast(summary.headline, r.skipped.length ? 'error' : 'success');
      onDone();
      // Keep the modal open to show why any were skipped.
      if (r.skipped.length) setResult(r);
      else onClose();
    },
    onError: (err) =>
      toast(err instanceof ApiError ? err.message : 'Could not assign the people.', 'error'),
  });

  if (result) {
    const summary = bulkPeopleSummary(result);
    return (
      <Modal
        open
        onClose={onClose}
        title="Assign people"
        description={summary.headline}
        footer={<Button onClick={onClose}>Done</Button>}
      >
        <p className="mb-2 text-sm text-ink">Skipped:</p>
        <ul className="list-disc space-y-1 pl-5 text-sm text-ink-muted" aria-label="Skipped">
          {summary.skips.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </ul>
      </Modal>
    );
  }

  const memberSet = new Set(form.memberIds);
  const needle = filter.trim().toLowerCase();
  const staffShown = (staff.data ?? []).filter(
    (p) => memberSet.has(p.id) || !needle || p.fullName.toLowerCase().includes(needle),
  );

  return (
    <Modal
      open
      onClose={onClose}
      title="Assign people"
      description={`${n} engagement${n === 1 ? '' : 's'}. Leave a field empty to keep what each has. Each engagement is checked on its own.`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!body || save.isPending} onClick={() => body && save.mutate(body)}>
            {save.isPending ? 'Saving…' : 'Assign'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {canSetPartner && (
          <Field label="Engagement Partner">
            <Select value={form.partnerId} onChange={(ev) => set({ partnerId: ev.target.value })}>
              <option value="">Keep as is</option>
              {(leads.data ?? [])
                .filter((p) => p.isPartner)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.fullName} — {p.gradeName} ({p.officeCode})
                  </option>
                ))}
            </Select>
          </Field>
        )}
        <Field label="Manager">
          <Select value={form.managerId} onChange={(ev) => set({ managerId: ev.target.value })}>
            <option value="">Keep as is</option>
            {(leads.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.fullName} — {p.gradeName} ({p.officeCode})
              </option>
            ))}
          </Select>
        </Field>
        <fieldset>
          <legend className="mb-1 block text-sm font-medium text-ink">
            Add team members
            {form.memberIds.length ? ` (${form.memberIds.length})` : ''}
          </legend>
          <Input
            aria-label="Filter staff"
            placeholder="Type a name…"
            value={filter}
            onChange={(ev) => setFilter(ev.target.value)}
          />
          <div
            className="mt-2 max-h-48 space-y-1 overflow-y-auto rounded-md border border-line p-2"
            aria-label="Staff"
          >
            {staff.isLoading && <p className="text-xs text-ink-faint">Loading staff…</p>}
            {staffShown.map((p) => (
              <label key={p.id} className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={memberSet.has(p.id)}
                  onChange={() =>
                    set({
                      memberIds: memberSet.has(p.id)
                        ? form.memberIds.filter((id) => id !== p.id)
                        : [...form.memberIds, p.id],
                    })
                  }
                />
                <span className="text-ink">{p.fullName}</span>
                <span className="text-xs text-ink-faint">
                  {p.gradeName} · {p.officeCode}
                </span>
              </label>
            ))}
          </div>
          {form.memberIds.length > 0 && (
            <div className="mt-2">
              <Field label="Their role on each engagement">
                <Select
                  value={form.memberRole}
                  onChange={(ev) => set({ memberRole: ev.target.value as TeamRole })}
                >
                  {TEAM_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {humanize(r)}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
        </fieldset>
        <Field label="Reason" hint="Recorded on the audit trail with each change.">
          <Input value={form.reason} onChange={(ev) => set({ reason: ev.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}
