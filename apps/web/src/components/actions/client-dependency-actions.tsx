'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PERMISSION } from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { engagementPeople } from '@/lib/engagement-people';
import { can } from '@/lib/principal';
import { useToast } from '@/lib/toast';
import type { EngagementDetail, MyClientDependency } from '@/lib/types';
import { Button } from '@/components/ui';
import { Field, Select } from '@/components/form';
import { Modal } from '@/components/modal';

/** Who is chasing an open client dependency, and hand over / receive / waive. */
export function ClientDependencyActions({ dep }: { dep: MyClientDependency }): JSX.Element | null {
  const qc = useQueryClient();
  const toast = useToast();
  const { principal } = useAuth();
  const [handing, setHanding] = useState(false);

  const invalidate = (): void => {
    qc.invalidateQueries({ queryKey: ['work'] });
    qc.invalidateQueries({ queryKey: ['client-dependencies'] });
    qc.invalidateQueries({ queryKey: ['engagement', dep.engagementId] });
    qc.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const receive = useMutation({
    mutationFn: () =>
      apiFetch(`/engagements/${dep.engagementId}/client-dependencies/${dep.id}/receive`, {
        method: 'POST',
        body: { fully: true, version: dep.version },
      }),
    onSuccess: () => {
      toast('Marked as received.');
      invalidate();
    },
    onError: (err) => toast(err instanceof ApiError ? err.message : 'Could not update.', 'error'),
  });

  const waive = useMutation({
    mutationFn: () =>
      apiFetch(`/engagements/${dep.engagementId}/client-dependencies/${dep.id}/close`, {
        method: 'POST',
        body: { status: 'waived', reason: 'No longer required', version: dep.version },
      }),
    onSuccess: () => {
      toast('Dependency waived.');
      invalidate();
    },
    onError: (err) => toast(err instanceof ApiError ? err.message : 'Could not update.', 'error'),
  });

  if (!dep.isOpen) return null;
  const busy = receive.isPending || waive.isPending;

  return (
    <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      <span className="text-xs text-ink-muted max-md:basis-full">
        {dep.responsibleName ? `Chased by ${dep.responsibleName}` : 'Nobody is chasing it'}
      </span>
      {can(principal, PERMISSION.engagementManage) && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setHanding(true)}>
          {dep.responsibleId ? 'Hand over' : 'Give to…'}
        </Button>
      )}
      <Button size="sm" variant="subtle" disabled={busy} onClick={() => receive.mutate()}>
        Received
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => waive.mutate()}>
        Waive
      </Button>
      {handing && (
        <HandOverDependencyModal dep={dep} onClose={() => setHanding(false)} onDone={invalidate} />
      )}
    </div>
  );
}

/** Give a client follow-up to someone else on the engagement. */
function HandOverDependencyModal({
  dep,
  onClose,
  onDone,
}: {
  dep: MyClientDependency;
  onClose: () => void;
  onDone: () => void;
}): JSX.Element {
  const toast = useToast();
  const [to, setTo] = useState('');
  const engagement = useQuery({
    queryKey: ['engagement', dep.engagementId],
    queryFn: () => apiFetch<EngagementDetail>(`/engagements/${dep.engagementId}`),
  });
  const people = engagementPeople(engagement.data, engagement.data?.team ?? [], dep.responsibleId);

  const save = useMutation({
    mutationFn: () =>
      apiFetch(`/engagements/${dep.engagementId}/client-dependencies/${dep.id}`, {
        method: 'PATCH',
        body: { responsibleEmployeeId: to, version: dep.version },
      }),
    onSuccess: () => {
      toast('Follow-up handed over.');
      onDone();
      onClose();
    },
    onError: (err) => toast(err instanceof ApiError ? err.message : 'Could not update.', 'error'),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="Hand over this follow-up"
      description={`${dep.requestedInfo} · ${dep.entityName}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!to || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Handing over…' : 'Hand over'}
          </Button>
        </>
      }
    >
      <Field label="Who chases the client now" required>
        <Select value={to} disabled={!engagement.data} onChange={(e) => setTo(e.target.value)}>
          <option value="">{engagement.isLoading ? 'Loading…' : 'Select a person…'}</option>
          {[...people].map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      {engagement.isError && (
        <p className="text-sm text-danger-600">Could not load the people on this engagement.</p>
      )}
    </Modal>
  );
}
