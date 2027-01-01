'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CheckCircle2,
  CircleDashed,
  CircleDot,
  ClipboardCheck,
  ClipboardList,
  Users,
  AlertTriangle,
  RefreshCw,
  type LucideIcon,
} from 'lucide-react';
import {
  AUDIT_AREAS_SECTION,
  type AuditPhaseState,
  type StatutoryAuditWorkflow,
} from '@hsdg/contracts';
import { apiFetch } from '@/lib/api';
import { Card } from '@/components/ui';
import { ExpandToggle } from '@/components/inline-panel';
import { UndoControls } from './undo-controls';

/**
 * The Work-tab left audit-file navigation (Audit Spec §8, §10) — the versioned
 * workflow shell's ten phases with professional state. It is an expandable
 * professional-file tree, NOT a flat task list. Renders nothing when the
 * engagement carries no statutory-audit service, so non-audit engagements are
 * unaffected.
 *
 * Every phase has a +/− toggle at its side: `+` opens the phase's workspace
 * directly under its row, `−` collapses it again. Work happens in place in
 * the file tree — never in a pop-up.
 */

const STATE_META: Record<AuditPhaseState, { icon: LucideIcon; className: string; label: string }> =
  {
    complete: { icon: CheckCircle2, className: 'text-emerald-600', label: 'Complete' },
    in_progress: { icon: CircleDot, className: 'text-primary-600', label: 'In Progress' },
    not_started: { icon: CircleDashed, className: 'text-ink-faint', label: 'Not Started' },
    needs_attention: { icon: AlertTriangle, className: 'text-amber-600', label: 'Needs Attention' },
    // Nothing is locked any more; a legacy `locked` row reads as not started.
    locked: { icon: CircleDashed, className: 'text-ink-faint', label: 'Not Started' },
  };

const OPEN_PHASE_EVENT = 'audit-file:open-phase';

export interface OpenAuditPhaseDetail {
  phaseKey: string;
  /** A place inside the phase (`id="audit-anchor-<anchor>"`) to scroll to. */
  anchor?: string;
}

/**
 * Open a phase of the audit file from anywhere inside it (e.g. a completion
 * item's "Open audit work" link) and scroll to it — or to a place inside it.
 */
export function openAuditPhase(phaseKey: string, anchor?: string): void {
  pendingAnchor = anchor ? { phaseKey, anchor, at: Date.now() } : null;
  window.dispatchEvent(
    new CustomEvent<OpenAuditPhaseDetail>(OPEN_PHASE_EVENT, { detail: { phaseKey, anchor } }),
  );
}

/** The last "Go to" target, for a panel that mounts just after the link opened it. */
let pendingAnchor: { phaseKey: string; anchor: string; at: number } | null = null;

/**
 * Let a panel act on a "Go to" link aimed inside it (e.g. select the segment
 * the link names) — whether the panel was already open or opens because of it.
 */
export function useAuditAnchor(phaseKey: string, onAnchor: (anchor: string) => void): void {
  const handler = useRef(onAnchor);
  handler.current = onAnchor;
  useEffect(() => {
    if (pendingAnchor?.phaseKey === phaseKey && Date.now() - pendingAnchor.at < 3000) {
      handler.current(pendingAnchor.anchor);
      pendingAnchor = null;
    }
    const on = (e: Event): void => {
      const d = (e as CustomEvent<OpenAuditPhaseDetail>).detail;
      if (d.phaseKey === phaseKey && d.anchor) handler.current(d.anchor);
    };
    window.addEventListener(OPEN_PHASE_EVENT, on);
    return () => window.removeEventListener(OPEN_PHASE_EVENT, on);
  }, [phaseKey]);
}

/** Scroll to the anchor once the opened phase has rendered it (else the phase row). */
function scrollToTarget(phaseKey: string, anchor: string | undefined, tries = 20): void {
  const el = anchor ? document.getElementById(`audit-anchor-${anchor}`) : null;
  if (!el && anchor && tries > 0) {
    setTimeout(() => scrollToTarget(phaseKey, anchor, tries - 1), 100);
    return;
  }
  const target = el ?? document.getElementById(`audit-phase-${phaseKey}`);
  target?.scrollIntoView?.({ behavior: 'smooth', block: el ? 'center' : 'start' });
  if (el) {
    el.classList.add('ring-2', 'ring-primary-400', 'rounded-lg');
    setTimeout(() => el.classList.remove('ring-2', 'ring-primary-400'), 1600);
  }
}

/** Distinct legend entries in professional-file order. */
const LEGEND: AuditPhaseState[] = ['complete', 'in_progress', 'not_started', 'needs_attention'];

/**
 * What a work link opens in the audit file: `?phase=` (a section) and/or
 * `?area=` (an area, which lives in the audit-areas section). Null when the
 * link names neither. Pure — tested.
 */
export function auditFileTarget(
  phase: string | null,
  area: string | null,
  panelKeys: readonly string[],
): OpenAuditPhaseDetail | null {
  if (area) return { phaseKey: AUDIT_AREAS_SECTION, anchor: `area-${area}` };
  if (phase && panelKeys.includes(phase)) return { phaseKey: phase };
  return null;
}

export function AuditFileNav({
  engagementId,
  panelKeys = [],
  renderPhase,
  link,
}: {
  engagementId: string;
  /** Phase / tracker keys that have a workspace to expand. */
  panelKeys?: readonly string[];
  /** The section and area a work link names (`?phase=`, `?area=`): opened once the file loads. */
  link?: { phase: string | null; area: string | null };
  /** The workspace for an expanded phase, rendered directly under its row. */
  renderPhase?: (phaseKey: string) => ReactNode;
}): JSX.Element | null {
  const query = useQuery({
    queryKey: ['engagement', engagementId, 'statutory-audit'],
    queryFn: () =>
      apiFetch<StatutoryAuditWorkflow[]>(`/engagements/${engagementId}/statutory-audit`),
  });
  // Several phases may be open at once; each collapses independently.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  useEffect(() => {
    const onOpen = (e: Event): void => {
      const { phaseKey: key, anchor } = (e as CustomEvent<OpenAuditPhaseDetail>).detail;
      if (!panelKeys.includes(key)) return;
      setOpen((prev) => new Set(prev).add(key));
      requestAnimationFrame(() => scrollToTarget(key, anchor));
    };
    window.addEventListener(OPEN_PHASE_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PHASE_EVENT, onOpen);
  }, [panelKeys]);

  // A work link to a section or an area: open it once the file has loaded, and
  // again only when the link changes.
  const loaded = Boolean(query.data?.length);
  const target = auditFileTarget(link?.phase ?? null, link?.area ?? null, panelKeys);
  const targetKey = target ? `${target.phaseKey}:${target.anchor ?? ''}` : null;
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!loaded || !target || opened.current === targetKey) return;
    opened.current = targetKey;
    openAuditPhase(target.phaseKey, target.anchor);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on targetKey
  }, [loaded, targetKey]);

  // Silent when there is no audit file — this section is additive to Work.
  if (!query.data || query.data.length === 0) return null;

  const row = (
    key: string,
    label: ReactNode,
    lead: ReactNode,
    icon: ReactNode,
    title: string,
  ): JSX.Element => {
    const expandable = Boolean(renderPhase) && panelKeys.includes(key);
    const isOpen = expandable && open.has(key);
    return (
      <li key={key} id={`audit-phase-${key}`}>
        <button
          type="button"
          disabled={!expandable}
          aria-expanded={expandable ? isOpen : undefined}
          onClick={expandable ? () => toggle(key) : undefined}
          className={`group flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm transition ${
            isOpen ? 'bg-surface-sunken' : 'bg-transparent'
          } ${expandable ? 'hover:bg-surface-sunken' : 'cursor-default'}`}
          title={title}
        >
          {lead}
          {icon}
          <span className="flex-1 text-ink">{label}</span>
          {expandable && <ExpandToggle open={isOpen} />}
        </button>
        {isOpen && (
          <div className="border-t border-line bg-surface px-4 py-4 max-md:px-2.5 max-md:py-3">{renderPhase!(key)}</div>
        )}
      </li>
    );
  };

  const TRACKERS: Array<[string, string, LucideIcon, string]> = [
    ['pbc', 'PBC — Client Information', ClipboardList, 'PBC — Client Information Tracker'],
    ['review', 'Review', ClipboardCheck, 'Review — pending reviews and review notes'],
    ['team', 'Team', Users, 'Team — people, workload and time'],
    ['reassessment', 'Reassessment', RefreshCw, 'Change impact & reassessment'],
  ];

  return (
    <>
      {query.data.map((wf, index) => (
        <Card key={wf.workflowInstanceId} className="mb-4 overflow-hidden p-0">
          <div className="flex items-center justify-between border-b border-line bg-surface-raised/70 px-4 py-2.5">
            <div>
              <h2 className="text-sm font-semibold text-ink">Audit File</h2>
              <p className="text-[11px] uppercase tracking-wide text-ink-faint">
                Statutory Audit · {wf.templateVersion}
              </p>
            </div>
            {/* One undo history per engagement, shown on the first file. */}
            {index === 0 && <UndoControls engagementId={engagementId} />}
          </div>

          <ol className="divide-y divide-line">
            {wf.phases.map((phase) => {
              const meta = STATE_META[phase.state];
              const Icon = meta.icon;
              return row(
                phase.phaseKey,
                phase.title,
                <span className="w-6 shrink-0 font-mono text-xs text-ink-faint">
                  {String(phase.phaseNo).padStart(2, '0')}
                </span>,
                <Icon className={`h-4 w-4 shrink-0 ${meta.className}`} aria-hidden />,
                meta.label,
              );
            })}
          </ol>

          {/* PBC (§16), Review (§25), Team (§24) and Reassessment are
              cross-cutting layers over the whole file, not one of the ten file
              phases; they expand the same way below the phase tree. */}
          {renderPhase && (
            <ol className="divide-y divide-line border-t border-line">
              {TRACKERS.map(([key, label, TrackerIcon, title]) =>
                row(
                  key,
                  label,
                  <span className="w-6 shrink-0" />,
                  <TrackerIcon className="h-4 w-4 shrink-0 text-primary-600" aria-hidden />,
                  title,
                ),
              )}
            </ol>
          )}

          <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line bg-surface-raised/40 px-4 py-2 text-[11px] text-ink-faint">
            {LEGEND.map((state) => {
              const meta = STATE_META[state];
              const Icon = meta.icon;
              return (
                <span key={state} className="inline-flex items-center gap-1">
                  <Icon className={`h-3 w-3 ${meta.className}`} aria-hidden />
                  {meta.label}
                </span>
              );
            })}
          </div>
        </Card>
      ))}
    </>
  );
}
