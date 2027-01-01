'use client';

import { Fragment, useState } from 'react';
import Link from 'next/link';
import { ChangeLogLink } from '@/components/change-log-link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { FolderOpen } from 'lucide-react';
import {
  ENGAGEMENT_KIND,
  FEATURE_FLAG,
  PERMISSION,
  ROLE,
  STREAM_LABEL,
  STREAMS,
  TASK_STATUS,
  type EngagementTabs,
  type Paginated,
  type Stream,
} from '@hsdg/contracts';
import { apiFetch, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { can, hasRole } from '@/lib/principal';
import { useFeatureFlags } from '@/lib/feature-flags';
import { OpenNoticesWidget } from '@/components/notices/open-notices-widget';
import { planningTeam, taskContextFor } from '@/lib/engagement-context';
import { useFirmChecks } from '@/lib/firm-checks';
import { useUrlState } from '@/lib/url-state';
import { useWorkLinkFocus } from '@/lib/work-focus';
import type { TaskActionContext } from '@/lib/work-types';
import { StreamTab } from '@/components/filing/stream-tab';
import { TaxAuditTab } from '@/components/tax-audit/tax-audit-tab';
import { WorkList } from '@/components/tasks/work-list';
import { ActivityTab } from '@/components/engagement/activity-tab';
import { BillFromTime } from '@/components/engagement/bill-from-time';
import { EngagementBudgetCard } from '@/components/timesheet/engagement-budget';
import { DocumentsTab } from '@/components/engagement/documents-tab';
import { CertificatesTab } from '@/components/certificates/certificates-tab';
import {
  OverviewWidgets,
  ScopeByYearCard,
  StreamLeadsCard,
  useEngagementTabs,
} from '@/components/engagement/overview-widgets';
import { engagementAbilities } from '@/lib/engagement-permissions';
import { formatDate, humanize } from '@/lib/format';
import type {
  EngagementDetail,
  EntityDetail,
  MyTask,
  ComplianceRow,
  MyClientDependency,
} from '@/lib/types';
import {
  PageHeader,
  Spinner,
  Card,
  CardHeader,
  CardTitle,
  CardBody,
  Badge,
  Button,
  EmptyState,
} from '@/components/ui';
import { NextUpStrip } from '@/components/today/next-up';
import { EngagementQuickTasks } from '@/components/quick-tasks/engagement-quick-tasks';
import { StatusBadge, PriorityBadge } from '@/components/status-badge';
import { LifecycleActions } from '@/components/actions/lifecycle-actions';
import { ReviewActions } from '@/components/actions/review-actions';
import { SignOffPanel } from '@/components/reviews/sign-off-panel';
import { SIGN_OFF_TAB, SIGN_OFF_TAB_DEF, canSeeSignOffTab } from '@/lib/sign-off';
import { CreateTaskModal } from '@/components/actions/create-task-modal';
import { RequestDependencyModal } from '@/components/actions/request-dependency-modal';
import { TaskStatusControl } from '@/components/actions/task-status-control';
import { ClientDependencyActions } from '@/components/actions/client-dependency-actions';
import { LeadsCard, TeamSection } from '@/components/actions/team-section';
import { ServicesSection } from '@/components/actions/services-section';
import { ScopePerYearEditor } from '@/components/engagement-kinds/scope-per-year-editor';
import { CoveredEntitiesSection } from '@/components/actions/covered-entities-section';
import { ComponentWorkSection } from '@/components/actions/component-work-section';
import { DocumentsSection } from '@/components/actions/documents-section';
import { DocumentsPanel } from '@/components/documents/documents-panel';
import { ExpandToggle, InlinePanel } from '@/components/inline-panel';
import { ClientUploadLinkModal } from '@/components/actions/client-upload-link-modal';
import { CompletionBar } from '@/components/completion';
import { AuditFileNav } from '@/components/statutory-audit/audit-file-nav';
import { AcceptancePanel } from '@/components/statutory-audit/acceptance-panel';
import { FrameworkPanel } from '@/components/statutory-audit/framework-panel';
import { WorkAreasPanel } from '@/components/statutory-audit/work-areas-panel';
import { PlanningPanel } from '@/components/statutory-audit/planning-panel';
import { RiskPanel } from '@/components/statutory-audit/risk-panel';
import { PbcPanel } from '@/components/statutory-audit/pbc-panel';
import { ReviewPanel } from '@/components/statutory-audit/review-panel';
import { TeamPanel } from '@/components/statutory-audit/team-panel';
import { CompletionPanel } from '@/components/statutory-audit/completion-panel';
import { ReassessmentPanel } from '@/components/statutory-audit/reassessment-panel';

/** Whether the secure client upload portal is turned on for this deployment. */
const CLIENT_UPLOAD_ENABLED = process.env.NEXT_PUBLIC_CLIENT_UPLOAD_ENABLED === 'true';
import { TimeSection } from '@/components/actions/time-section';
import { InvoicesSection } from '@/components/actions/invoices-section';
import { NotesSection } from '@/components/actions/notes-section';
import { GenerateComplianceButton } from '@/components/actions/generate-compliance-button';
import { RecordEventButton } from '@/components/compliance/record-event-modal';
import { ObligationExtensionActions } from '@/components/compliance/extension-modals';
import { DeadlineLayersModal } from '@/components/compliance/deadline-layers-modal';
import { ScrollTabs, TableCards } from '@/components/phone';

type TabKey = string;

/** Each tab with one plain line on what it's for — shown under the tab bar. */
const TABS: { key: TabKey; label: string; hint: string }[] = [
  {
    key: 'overview',
    label: 'Overview',
    hint: 'Who is responsible, where things stand and the key details.',
  },
  {
    key: 'services',
    label: 'Services',
    hint: 'The services in this engagement and the entities they cover.',
  },
  { key: 'work', label: 'Work', hint: 'Tasks to do, and what we are waiting on from the client.' },
  {
    key: 'compliance',
    label: 'Compliance',
    hint: 'Returns and filings for this engagement, with their due dates.',
  },
  {
    key: 'documents',
    label: 'Documents',
    hint: 'Working papers and client files — upload, open and edit here.',
  },
  { key: 'team', label: 'Team', hint: 'Who is on this engagement and in what role.' },
  {
    key: 'time',
    label: 'Time',
    hint: 'Log your hours, or start a timer, against this engagement.',
  },
  {
    key: 'activity',
    label: 'Activity',
    hint: 'History of status changes — who did what, and when.',
  },
  { key: 'invoices', label: 'Invoices', hint: 'Raise invoices and record payments received.' },
  { key: 'notes', label: 'Notes', hint: 'Internal notes for the team.' },
];

const STREAM_HINT: Record<Stream, string> = {
  mis: 'Monthly MIS packs for the client.',
  bookkeeping: 'Bookkeeping by period — data in, books closed.',
  gst: 'GST month by month: Outward, Inward and Summary, each worked and lodged here.',
  tds: 'TDS deposits and quarterly returns.',
  payroll: 'PF, ESI and Professional Tax returns, month by month, on each registration.',
  income_tax: 'Advance tax, the return and assessments.',
  tax_audit: 'One tax audit a year (s.44AB): stage, signing partner, UDIN and filing.',
  roc: 'ROC / MCA annual filings and event forms.',
};

const STREAM_ORDER: Stream[] = STREAMS;

/** Change 3 — the 12 Compliance tabs (stream tabs only when in scope for the year). */
function complianceTabs(
  tabs: EngagementTabs,
  fy: string | null,
): { key: TabKey; label: string; hint: string }[] {
  const inScope = new Set(
    tabs.streams.filter((s) => !fy || s.financialYears.includes(fy)).map((s) => s.stream),
  );
  return [
    {
      key: 'overview',
      label: 'Overview',
      hint: 'What is due, overdue and waiting on the client; hours and fees.',
    },
    { key: 'services', label: 'Services', hint: 'Scope by year, and all work across the streams.' },
    ...STREAM_ORDER.filter((s) => inScope.has(s)).map((s) => ({
      key: s,
      label: STREAM_LABEL[s],
      hint: STREAM_HINT[s],
    })),
    {
      key: 'documents',
      label: 'Documents',
      hint: 'Every paper, filterable by stream, year, period and GSTIN.',
    },
    { key: 'team', label: 'Team', hint: 'Who is on this engagement and who leads each stream.' },
    {
      key: 'activity',
      label: 'Activity',
      hint: 'Everything that happened, and comments.',
    },
    {
      key: 'invoices',
      label: 'Invoices',
      hint: 'Raise invoices (or bill from time) and record payments.',
    },
  ];
}

/** Change 3 — the six Statutory Audit tabs. */
/** PS-402: an Assignment engagement's certificates, after Documents. */
const CERTIFICATES_TAB = {
  key: 'certificates',
  label: 'Certificates',
  hint: 'Certificates on this assignment: fill the template, review, sign with the UDIN, issue.',
};
const TABS_WITH_CERTIFICATES = TABS.flatMap((t) =>
  t.key === 'documents' ? [t, CERTIFICATES_TAB] : [t],
);

const AUDIT_TABS: { key: TabKey; label: string; hint: string }[] = [
  {
    key: 'overview',
    label: 'Overview',
    hint: 'Who is responsible, where things stand and the key details.',
  },
  {
    key: 'audit_file',
    label: 'Audit file',
    hint: 'The audit file, its tasks and what the client owes.',
  },
  {
    key: 'documents',
    label: 'Documents',
    hint: 'Working papers and client files — upload, open and edit here.',
  },
  { key: 'team', label: 'Team', hint: 'Who is on this engagement and in what role.' },
  {
    key: 'activity',
    label: 'Activity',
    hint: 'Everything that happened, and comments.',
  },
  { key: 'invoices', label: 'Invoices', hint: 'Raise invoices and record payments received.' },
];

/** Audit-file phases (and cross-cutting trackers) that expand a workspace inline. */
const AUDIT_PHASE_PANELS = [
  'acceptance',
  'framework',
  'planning',
  'risk',
  'controls',
  'audit_areas',
  'pbc',
  'review',
  'team',
  'reassessment',
  'completion',
  'reporting',
  'sign_off',
  'archiving',
];

interface ActivityRecord {
  id: string;
  action: string;
  fromStatus: string;
  toStatus: string;
  actorRole: string | null;
  reason: string | null;
  createdAt: string;
}

export default function EngagementDetailPage(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const { principal } = useAuth();
  const checks = useFirmChecks();
  const url = useUrlState();
  const { isOn, isLoading: flagsLoading } = useFeatureFlags();
  const tabsQ = useEngagementTabs(id);
  const kind = tabsQ.data?.kind ?? null;
  // Layout by kind and flags; the legacy tabs until ff_compliance_tabs is on.
  const layout: 'compliance' | 'audit' | 'legacy' =
    kind === ENGAGEMENT_KIND.compliance && isOn(FEATURE_FLAG.complianceTabs)
      ? 'compliance'
      : kind === ENGAGEMENT_KIND.statutoryAudit && isOn(FEATURE_FLAG.complianceTabs)
        ? 'audit'
        : 'legacy';
  const eng = useQuery({
    queryKey: ['engagement', id],
    queryFn: () => apiFetch<EngagementDetail>(`/engagements/${id}`),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 1,
  });
  // Strict access: the client's partner sees the sign-off tab too (EP and firm-wide always do).
  const engPartnerId = eng.data?.engagementPartnerId ?? null;
  const signOffNeedsClient =
    !!eng.data &&
    layout !== 'audit' &&
    !canSeeSignOffTab(principal, { engagementPartnerId: engPartnerId }, null);
  // RBAC-2: the client's partner / manager may also staff the engagement while
  // it is open — look them up on the Team tab unless the caller already may.
  const teamNeedsClient =
    !!eng.data &&
    url.get('tab') === 'team' &&
    !can(principal, PERMISSION.engagementAssign) &&
    (!principal?.employeeId || engPartnerId !== principal.employeeId);
  const clientQ = useQuery({
    queryKey: ['entity', eng.data?.entityId],
    queryFn: () => apiFetch<EntityDetail>(`/entities/${eng.data!.entityId}`),
    enabled: signOffNeedsClient || teamNeedsClient,
  });
  const showSignOff =
    !!eng.data &&
    layout !== 'audit' &&
    canSeeSignOffTab(
      principal,
      { engagementPartnerId: engPartnerId },
      clientQ.data?.clientPartner?.id,
    );
  const pageFy = url.get('fy') ?? tabsQ.data?.financialYear ?? null;
  const layoutTabs =
    layout === 'compliance' && tabsQ.data
      ? complianceTabs(tabsQ.data, pageFy)
      : layout === 'audit'
        ? AUDIT_TABS
        : kind === ENGAGEMENT_KIND.assignment && isOn(FEATURE_FLAG.certificates)
          ? TABS_WITH_CERTIFICATES
          : TABS;
  // The audit layout has its own completion and sign-off in the audit file.
  const visibleTabs = showSignOff ? [...layoutTabs, SIGN_OFF_TAB_DEF] : layoutTabs;
  const requested = url.get('tab') ?? 'overview';
  const tab: TabKey = visibleTabs.some((t) => t.key === requested) ? requested : 'overview';
  // A link to a tab this engagement doesn't have (a stream that was ended, say)
  // lands on Overview with a notice — once the tabs are known, not while loading.
  const tabsSettled =
    !flagsLoading &&
    !clientQ.isLoading &&
    (layout === 'legacy' ? !tabsQ.isLoading : Boolean(tabsQ.data));
  const missingTab = tabsSettled && requested !== tab ? requested : null;
  const setTab = (key: TabKey) =>
    url.set({
      tab: key === 'overview' ? null : key,
      m: null,
      p: null,
      part: null,
      task: null,
      request: null,
      phase: null,
      area: null,
    });
  useWorkLinkFocus();
  const gstOn = isOn(FEATURE_FLAG.gstTab);
  const [deadlinesFor, setDeadlinesFor] = useState<ComplianceRow | null>(null);
  // Tasks open their work inline under their row; several can be open at once.
  const [openTasks, setOpenTasks] = useState<ReadonlySet<string>>(new Set());
  const toggleTask = (id: string) =>
    setOpenTasks((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const [linkForDep, setLinkForDep] = useState<MyClientDependency | null>(null);
  // Audit-file phase open in the workspace pop-up (null ⇒ none open).

  const tasks = useQuery({
    queryKey: ['engagement', id, 'tasks'],
    queryFn: () => apiFetch<Paginated<MyTask>>(`/engagements/${id}/tasks?limit=50`),
    enabled: tab === 'work' || tab === 'audit_file',
  });
  const deps = useQuery({
    queryKey: ['engagement', id, 'client-dependencies'],
    queryFn: () =>
      apiFetch<Paginated<MyClientDependency>>(`/engagements/${id}/client-dependencies?limit=50`),
    enabled: tab === 'work' || tab === 'audit_file',
  });
  const compliance = useQuery({
    queryKey: ['engagement', id, 'compliance'],
    queryFn: () => apiFetch<Paginated<ComplianceRow>>(`/engagements/${id}/compliance?limit=50`),
    enabled: tab === 'compliance' || (tab === 'gst' && !gstOn),
  });
  const activity = useQuery({
    queryKey: ['engagement', id, 'lifecycle-history'],
    queryFn: () =>
      apiFetch<Paginated<ActivityRecord>>(`/engagements/${id}/lifecycle-history?limit=50`),
    enabled: tab === 'activity' && layout === 'legacy',
  });

  if (eng.isLoading) return <Spinner label="Loading engagement…" />;
  if (eng.isError || !eng.data)
    return <EmptyState>Engagement not found, or you don&rsquo;t have access to it.</EmptyState>;

  const e = eng.data;
  const people = engagementAbilities(principal, e, {
    clientPartnerId: clientQ.data?.clientPartner?.id,
    clientManagerId: clientQ.data?.clientManager?.id,
  });
  const ctx: TaskActionContext = taskContextFor(principal, e, checks);
  const tabs = tabsQ.data;
  const leadsTeam = planningTeam(e);

  return (
    <div>
      <PageHeader
        back={{ href: '/engagements', label: 'Engagements' }}
        title={`${e.engagementCode} · ${e.entityName}`}
        subtitle={`${e.serviceName} · ${e.financialYear} ${e.periodLabel} · ${e.officeCode}`}
        actions={
          <div className="flex items-center gap-2">
            <ChangeLogLink engagementId={e.id} />
            {hasRole(principal, ROLE.admin) && (
              <Link
                href={`/admin?purge=${encodeURIComponent(e.engagementCode)}`}
                className="rounded-lg px-3 py-2 text-sm font-medium text-danger-700 hover:bg-danger-50"
              >
                Delete permanently…
              </Link>
            )}
            <Link
              href={`/entities/${e.entityId}`}
              className="rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm font-medium text-ink hover:bg-surface-raised"
            >
              Client 360 →
            </Link>
          </div>
        }
      />
      <NextUpStrip engagementId={e.id} />

      {/* Action bar — always visible */}
      <Card className="mb-4">
        <CardBody className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium uppercase tracking-wide text-ink-faint">
              Status
            </span>
            <StatusBadge status={e.status} />
          </div>
          {engagementAbilities(principal, e).canManage ? (
            <div className="flex flex-wrap items-center gap-2">
              <ReviewActions engagement={e} />
              <LifecycleActions engagement={e} />
            </div>
          ) : (
            <p className="text-xs text-ink-muted">
              Reviews, sign-off and status changes are made by the engagement partner or manager.
            </p>
          )}
        </CardBody>
      </Card>

      {/* Tab bar */}
      <ScrollTabs
        className="flex gap-1 overflow-x-auto border-b border-line-strong max-md:sticky max-md:top-14 max-md:z-10 max-md:bg-canvas"
        role="tablist"
      >
        {visibleTabs.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            title={t.hint}
            onClick={() => setTab(t.key)}
            className={`shrink-0 border-b-2 px-3.5 py-2 text-sm font-medium transition ${
              tab === t.key
                ? 'border-primary-600 text-ink'
                : 'border-transparent text-ink-muted hover:text-ink'
            }`}
          >
            {t.label}
          </button>
        ))}
      </ScrollTabs>
      <EngagementQuickTasks
        engagement={{
          id: e.id,
          label: e.engagementCode,
          client: { id: e.entityId, label: e.entityName },
        }}
      />
      <p className="mb-4 mt-2 text-xs text-ink-muted">
        {visibleTabs.find((t) => t.key === tab)?.hint}
      </p>
      {missingTab && (
        <p
          role="status"
          className="mb-4 rounded-md border border-warning-500/30 bg-warning-50 px-3 py-2 text-xs text-warning-700"
        >
          This engagement has no {STREAM_LABEL[missingTab as Stream] ?? humanize(missingTab)} tab
          {layout === 'compliance' && pageFy ? ` in FY ${pageFy}` : ''}, so the link opened
          Overview.
        </p>
      )}

      {/* ── Overview ─────────────────────────────────────────────────────── */}
      {tab === 'overview' && (
        <div className="space-y-4">
          <OpenNoticesWidget engagementId={e.id} />
          {layout !== 'legacy' && tabs && <OverviewWidgets engagementId={e.id} tabs={tabs} />}
          {layout === 'compliance' && tabs && <StreamLeadsCard tabs={tabs} engagementId={e.id} />}
          <Card>
            <CardHeader>
              <CardTitle>Overview</CardTitle>
            </CardHeader>
            <CardBody className="grid grid-cols-2 gap-y-3 text-sm sm:grid-cols-3">
              <Fact label="Engagement Partner" value={e.engagementPartnerName} />
              <Fact label="Manager" value={e.engagementManagerName} />
              <Fact label="Review model" value={e.effectiveReviewModel.name} />
              <Fact
                label="Signed off"
                value={e.isSignedOff ? (e.signedOffByName ?? 'Yes') : 'No'}
              />
              <Fact label="Open review points" value={String(e.openReviewPointCount)} />
              <Fact label="Open tasks" value={String(e.openTaskCount)} />
            </CardBody>
            <CardBody className="grid grid-cols-2 gap-y-3 border-t border-line text-sm sm:grid-cols-3">
              <Fact label="Type" value={humanize(e.engagementType)} />
              <Fact label="Priority" value={humanize(e.priority)} />
              <Fact label="Confidentiality" value={humanize(e.confidentiality)} />
              <Fact label="Billing model" value={e.billingModel ? humanize(e.billingModel) : '—'} />
              <Fact label="Currency" value={e.currency} />
              <Fact
                label="Mandate letter"
                value={
                  e.mandateLetterReference
                    ? `${e.mandateLetterReference}${e.mandateLetterDate ? ` · ${formatDate(e.mandateLetterDate)}` : ''}${e.mandateLetterValidUntil ? ` · valid until ${formatDate(e.mandateLetterValidUntil)}` : ''}`
                    : e.mandateLetterValidUntil
                      ? `Valid until ${formatDate(e.mandateLetterValidUntil)}`
                      : '—'
                }
              />
            </CardBody>
            <CardBody className="flex flex-wrap gap-2 border-t border-line pt-3">
              {e.isWaitingForClient && <Badge tone="warn">Waiting for client</Badge>}
              {e.internallyOverdueTaskCount > 0 && (
                <Badge tone="danger">{e.internallyOverdueTaskCount} internally overdue</Badge>
              )}
              {e.clientOverdueCount > 0 && (
                <Badge tone="danger">{e.clientOverdueCount} client overdue</Badge>
              )}
              {e.effectiveReviewModel.requiresEpSignoff && !e.isSignedOff && (
                <Badge tone="info">EP sign-off required</Badge>
              )}
              {!e.isWaitingForClient &&
                e.internallyOverdueTaskCount === 0 &&
                e.clientOverdueCount === 0 && <Badge tone="success">On track</Badge>}
            </CardBody>
          </Card>
          <CoveredEntitiesSection engagementId={e.id} entities={e.coveredEntities} />
          <EngagementBudgetCard engagementId={e.id} />
        </div>
      )}

      {/* ── Services (multi-service + components + work) ──────────────────── */}
      {tab === 'services' && (
        <div>
          {layout === 'compliance' &&
            (e.kind === 'compliance' ? (
              <ScopePerYearEditor
                engagementId={e.id}
                entityId={e.entityId}
                canManage={engagementAbilities(principal, e).canManage}
              />
            ) : (
              tabs && <ScopeByYearCard tabs={tabs} />
            ))}
          <ServicesSection engagementId={e.id} services={e.services} />
          <ComponentWorkSection engagementId={e.id} />
          {layout === 'compliance' && (
            <Card className="mt-4">
              <CardHeader className="flex items-center justify-between">
                <CardTitle>All work</CardTitle>
                <CreateTaskModal engagementId={e.id} team={e.team} />
              </CardHeader>
              <CardBody>
                <WorkList engagementId={e.id} ctx={ctx} team={leadsTeam} showFilters />
              </CardBody>
            </Card>
          )}
        </div>
      )}

      {/* ── Tax Audit (F-1): the yearly audits, above the stream's filing ──── */}
      {layout === 'compliance' && tab === 'tax_audit' && (
        <div className="mb-6">
          <TaxAuditTab engagementId={e.id} />
        </div>
      )}

      {/* ── Stream tabs (Change 5/6): MIS, Bookkeeping, GST, TDS, IT, TA, ROC ── */}
      {layout === 'compliance' &&
        STREAM_ORDER.includes(tab as Stream) &&
        !(tab === 'gst' && !gstOn) && (
          <StreamTab
            key={tab}
            engagementId={e.id}
            stream={tab as Stream}
            clientName={e.entityName}
            ctx={ctx}
            defaultFy={pageFy}
            team={leadsTeam}
          />
        )}

      {/* ── Work (digital audit file + tasks + client dependencies) ──────── */}
      {(tab === 'work' || tab === 'audit_file') && (
        <div>
          {/* Statutory Audit file navigation (§8, §10) — renders only when the
              engagement carries a statutory-audit service. */}
          {/* Each phase expands its workspace directly under its row (+ / −),
              so the audit file is worked in place — no pop-up. */}
          <AuditFileNav
            engagementId={e.id}
            panelKeys={AUDIT_PHASE_PANELS}
            link={{ phase: url.get('phase'), area: url.get('area') }}
            renderPhase={(key) => (
              <>
                {key === 'acceptance' && (
                  <AcceptancePanel engagementId={e.id} entityId={e.entityId} />
                )}
                {key === 'framework' && <FrameworkPanel engagementId={e.id} />}
                {key === 'planning' && <PlanningPanel engagementId={e.id} team={planningTeam(e)} />}
                {key === 'risk' && <RiskPanel engagementId={e.id} team={e.team} />}
                {key === 'controls' && (
                  <WorkAreasPanel
                    engagementId={e.id}
                    team={e.team}
                    only={['ifc', 'internal_audit_reliance']}
                  />
                )}
                {key === 'audit_areas' && <WorkAreasPanel engagementId={e.id} team={e.team} />}
                {key === 'pbc' && <PbcPanel engagementId={e.id} />}
                {key === 'review' && <ReviewPanel engagementId={e.id} />}
                {key === 'team' && <TeamPanel engagementId={e.id} />}
                {key === 'reassessment' && <ReassessmentPanel engagementId={e.id} />}
                {['completion', 'reporting', 'sign_off', 'archiving'].includes(key) && (
                  <CompletionPanel engagementId={e.id} />
                )}
              </>
            )}
          />
          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-semibold text-ink">Tasks</h2>
                {tasks.data && tasks.data.items.length > 0 && (
                  <CompletionBar
                    done={tasks.data.items.filter((t) => t.status === TASK_STATUS.done).length}
                    total={
                      tasks.data.items.filter((t) => t.status !== TASK_STATUS.cancelled).length
                    }
                  />
                )}
              </div>
              <CreateTaskModal engagementId={e.id} team={e.team} />
            </div>
            <Card className="overflow-hidden p-0">
              {tasks.data && tasks.data.items.length === 0 && (
                <div className="p-5">
                  <EmptyState>No tasks on this engagement yet.</EmptyState>
                </div>
              )}
              {tasks.data && tasks.data.items.length > 0 && (
                <TableCards className="md:overflow-visible">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line bg-surface-raised/70 text-left text-[11px] uppercase tracking-wide text-ink-faint">
                        <th className="px-4 py-2.5 font-semibold">Task</th>
                        <th className="px-4 py-2.5 font-semibold">Assignee</th>
                        <th className="px-4 py-2.5 font-semibold">Priority</th>
                        <th className="px-4 py-2.5 font-semibold">Due</th>
                        <th className="px-4 py-2.5 font-semibold">Status</th>
                        <th className="px-4 py-2.5" />
                      </tr>
                    </thead>
                    <tbody>
                      {tasks.data.items.map((t) => {
                        const isOpen = openTasks.has(t.id);
                        return (
                          <Fragment key={t.id}>
                            <tr
                              data-task-id={t.id}
                              className={`border-b border-line last:border-0 ${isOpen ? 'bg-surface-sunken/60' : ''}`}
                            >
                              <td className="px-4 py-2.5">
                                <button
                                  type="button"
                                  aria-expanded={isOpen}
                                  onClick={() => toggleTask(t.id)}
                                  className="group flex items-center gap-2 text-left font-medium text-primary-700 hover:underline"
                                  title={isOpen ? 'Collapse this task' : 'Open this task'}
                                >
                                  <ExpandToggle open={isOpen} />
                                  {t.title}
                                </button>
                              </td>
                              <td className="px-4 py-2.5 text-ink-muted">
                                {t.assignedToName ?? 'Unassigned'}
                              </td>
                              <td className="px-4 py-2.5">
                                <PriorityBadge priority={t.priority} />
                              </td>
                              <td className="px-4 py-2.5 text-ink-muted">
                                {t.dueDate ? formatDate(t.dueDate) : '—'}
                              </td>
                              <td className="px-4 py-2.5">
                                <TaskStatusControl task={t} />
                              </td>
                              <td className="px-4 py-2.5 text-right">
                                <button
                                  type="button"
                                  onClick={() => toggleTask(t.id)}
                                  className="inline-flex items-center gap-1 rounded p-1.5 text-ink-muted hover:bg-surface-sunken hover:text-primary-600"
                                  title={isOpen ? 'Hide documents' : 'Documents'}
                                >
                                  <FolderOpen className="h-4 w-4" />
                                </button>
                              </td>
                            </tr>
                            {isOpen && (
                              <tr className="border-b border-line last:border-0">
                                <td colSpan={6} className="px-4 pb-4">
                                  {/* The task's own files, worked in place under its row. */}
                                  <InlinePanel
                                    open
                                    onClose={() => toggleTask(t.id)}
                                    title={t.title}
                                    description={[
                                      'Task documents',
                                      t.isOverdue ? 'Overdue' : null,
                                      t.blockedByOpenCount > 0
                                        ? `Blocked by ${t.blockedByOpenCount} open task(s)`
                                        : null,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  >
                                    <DocumentsPanel
                                      engagementId={e.id}
                                      scope={{ taskId: t.id }}
                                      scopeLabel={t.title}
                                    />
                                  </InlinePanel>
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </TableCards>
              )}
            </Card>
          </section>

          <section className="mt-4">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Client dependencies</h2>
              <RequestDependencyModal engagementId={e.id} />
            </div>
            <Card className="overflow-hidden p-0">
              {deps.data && deps.data.items.length === 0 && (
                <div className="p-5">
                  <EmptyState>No information requested from the client.</EmptyState>
                </div>
              )}
              {deps.data && deps.data.items.length > 0 && (
                <TableCards className="md:overflow-visible">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line bg-surface-raised/70 text-left text-[11px] uppercase tracking-wide text-ink-faint">
                        <th className="px-4 py-2.5 font-semibold">Requested</th>
                        <th className="px-4 py-2.5 font-semibold">Status</th>
                        <th className="px-4 py-2.5 font-semibold">Escalation</th>
                        <th className="px-4 py-2.5" />
                      </tr>
                    </thead>
                    <tbody>
                      {deps.data.items.map((d) => (
                        <tr
                          key={d.id}
                          data-request-id={d.id}
                          className="border-b border-line last:border-0"
                        >
                          <td className="px-4 py-2.5 text-ink">{d.requestedInfo}</td>
                          <td className="px-4 py-2.5">
                            <StatusBadge status={d.status} />
                          </td>
                          <td className="px-4 py-2.5 text-ink-muted">
                            {d.escalationDate ? formatDate(d.escalationDate) : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="flex items-center justify-end gap-2">
                              {CLIENT_UPLOAD_ENABLED && (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setLinkForDep(d)}
                                  title="Create a secure upload link for the client"
                                >
                                  Upload link
                                </Button>
                              )}
                              <ClientDependencyActions dep={d} />
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableCards>
              )}
            </Card>
          </section>
        </div>
      )}

      {/* ── Compliance ───────────────────────────────────────────────────── */}
      {(tab === 'compliance' || (tab === 'gst' && !gstOn)) && (
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink">Compliance obligations</h2>
            <div className="flex gap-2">
              <RecordEventButton engagementId={e.id} />
              <GenerateComplianceButton engagementId={e.id} />
            </div>
          </div>
          <Card className="overflow-hidden p-0">
            {compliance.data && compliance.data.items.length === 0 && (
              <div className="p-5">
                <EmptyState>No compliance obligations generated.</EmptyState>
              </div>
            )}
            {compliance.data && compliance.data.items.length > 0 && (
              <TableCards className="md:overflow-visible">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line bg-surface-raised/70 text-left text-[11px] uppercase tracking-wide text-ink-faint">
                      <th className="px-4 py-2.5 font-semibold">Obligation</th>
                      <th className="px-4 py-2.5 font-semibold">Category</th>
                      <th className="px-4 py-2.5 font-semibold">Statutory</th>
                      <th className="px-4 py-2.5 font-semibold">Internal SLA</th>
                      <th className="px-4 py-2.5 font-semibold">Status</th>
                      <th className="px-4 py-2.5 font-semibold">Deadlines</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Extension</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compliance.data.items.map((c) => (
                      <tr key={c.id} className="border-b border-line last:border-0">
                        <td className="px-4 py-2.5 text-ink">{c.complianceRuleName}</td>
                        <td className="px-4 py-2.5">
                          {c.dueDateCategory ? (
                            <Badge tone="neutral">{humanize(c.dueDateCategory)}</Badge>
                          ) : null}
                        </td>
                        <td
                          className={`px-4 py-2.5 ${c.isStatutoryOverdue ? 'font-medium text-danger-600' : 'text-ink-muted'}`}
                        >
                          {formatDate(c.effectiveStatutoryDeadline)}
                          {c.isExtended && (
                            <span
                              className="ml-1 text-xs font-medium text-secondary-600"
                              title={
                                c.revisedStatutoryDeadline
                                  ? `Government extension — revised from ${formatDate(c.statutoryDeadline)}`
                                  : 'Government extension applied'
                              }
                            >
                              · Extended
                            </span>
                          )}
                        </td>
                        <td
                          className={`px-4 py-2.5 ${c.isInternallyOverdue ? 'font-medium text-warning-700' : 'text-ink-muted'}`}
                        >
                          {formatDate(c.effectiveInternalSlaDate)}
                        </td>
                        <td className="px-4 py-2.5">
                          <StatusBadge status={c.status} />
                        </td>
                        <td className="px-4 py-2.5">
                          <button
                            onClick={() => setDeadlinesFor(c)}
                            className="text-xs font-medium text-primary-600 hover:underline"
                          >
                            Manage layers
                          </button>
                        </td>
                        <td className="px-4 py-2.5">
                          <ObligationExtensionActions engagementId={e.id} obligation={c} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableCards>
            )}
          </Card>
          {deadlinesFor && (
            <DeadlineLayersModal
              engagementId={e.id}
              obligation={deadlinesFor}
              onClose={() => setDeadlinesFor(null)}
            />
          )}
        </section>
      )}

      {/* ── Documents ────────────────────────────────────────────────────── */}
      {tab === 'documents' &&
        (layout === 'compliance' ? (
          <DocumentsTab engagementId={e.id} financialYears={tabs?.financialYears ?? []} />
        ) : (
          <DocumentsSection engagementId={e.id} />
        ))}

      {/* Secure client upload link (opened from the client dependencies table). */}
      {linkForDep && (
        <ClientUploadLinkModal
          engagementId={e.id}
          dependencyId={linkForDep.id}
          requestedInfo={linkForDep.requestedInfo}
          onClose={() => setLinkForDep(null)}
        />
      )}

      {/* ── Team ─────────────────────────────────────────────────────────── */}
      {tab === 'team' && (
        <>
          {layout === 'compliance' && tabs && <StreamLeadsCard tabs={tabs} engagementId={e.id} />}
          <LeadsCard
            engagement={e}
            canChangePartner={people.canChangePartner}
            canChangeManager={people.canChangeManager}
          />
          <TeamSection
            engagementId={e.id}
            team={e.team}
            canChange={people.canChangeTeam}
            leads={e}
          />
        </>
      )}

      {/* ── Time (manual stopwatch + per-person totals) ──────────────────── */}
      {tab === 'time' && <TimeSection engagementId={e.id} />}

      {/* ── Activity (lifecycle history) ─────────────────────────────────── */}
      {tab === 'certificates' && <CertificatesTab engagementId={e.id} />}

      {tab === 'activity' && layout !== 'legacy' && (
        <ActivityTab engagementId={e.id} team={leadsTeam} isLead={ctx.isLead} />
      )}
      {tab === 'activity' && layout === 'legacy' && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-ink">Activity</h2>
          <Card className="overflow-hidden p-0">
            {activity.isLoading && <div className="p-5 text-sm text-ink-faint">Loading…</div>}
            {activity.data && activity.data.items.length === 0 && (
              <div className="p-5">
                <EmptyState>No lifecycle activity yet.</EmptyState>
              </div>
            )}
            {activity.data && activity.data.items.length > 0 && (
              <ul className="divide-y divide-line">
                {activity.data.items.map((a) => (
                  <li key={a.id} className="flex items-start gap-3 px-4 py-3 text-sm">
                    <span className="mt-0.5">
                      <StatusBadge status={a.toStatus} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-ink">
                        {humanize(a.action)}
                        <span className="text-ink-faint">
                          {' '}
                          · {humanize(a.fromStatus)} → {humanize(a.toStatus)}
                        </span>
                      </div>
                      {a.reason && <div className="text-ink-muted">{a.reason}</div>}
                      <div className="text-xs text-ink-faint">
                        {a.actorRole ? `${humanize(a.actorRole)} · ` : ''}
                        {formatDate(a.createdAt)}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </section>
      )}

      {/* ── Commercial & Billing (§31) ───────────────────────────────────── */}
      {tab === 'invoices' && (
        <>
          {layout === 'compliance' && <BillFromTime engagementId={e.id} />}
          <InvoicesSection engagementId={e.id} />
        </>
      )}

      {/* ── Notes (§26) ──────────────────────────────────────────────────── */}
      {tab === 'notes' && <NotesSection engagementId={e.id} />}

      {/* ── Review & sign-off (partners; legacy and compliance layouts) ─── */}
      {tab === SIGN_OFF_TAB && (
        <SignOffPanel engagement={e} tabKeys={visibleTabs.map((t) => t.key)} onOpenTab={setTab} />
      )}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string | null }): JSX.Element {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-ink-faint">{label}</div>
      <div className="text-ink">{value ?? '—'}</div>
    </div>
  );
}
