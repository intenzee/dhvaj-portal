'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import {
  Plus,
  Trash2,
  FileText,
  Send,
  CheckCircle2,
  Ban,
  Download,
  Wallet,
  UserCheck,
  Pencil,
  Check,
  X,
} from 'lucide-react';
import {
  BILLING_FREQUENCIES,
  FEATURE_FLAG,
  GST_RATES,
  INVOICE_STATUS,
  PERMISSION,
  gstSplit,
  type EngagementCommercial,
  type InvoiceDetail,
  type InvoiceIssueRequest,
  type InvoiceRecord,
  type InvoiceStatus,
  type Paginated,
} from '@hsdg/contracts';
import { apiFetch, ApiError, downloadFile } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useFeatureFlags } from '@/lib/feature-flags';
import { formatDate, humanize } from '@/lib/format';
import { useToast } from '@/lib/toast';
import { TableCards } from '@/components/phone';
import { Card, EmptyState, Button, Spinner } from '@/components/ui';
import { StatusBadge } from '@/components/status-badge';
import { Modal } from '@/components/modal';
import { Field, Input, Select, Textarea } from '@/components/form';
import { GstTypePicker } from '@/components/billing/gst-type-picker';
import {
  STATE_NOT_PICKED,
  commonRate,
  gstTypeOf,
  invoiceActions,
  invoiceNumberLabel,
  lineRateLabel,
  stateLabel,
  taxRows,
  useBillingSettings,
  useInvoiceGstDefault,
} from '@/components/billing/invoice-gst';
import { InvoiceAdjustments } from '@/components/billing/invoice-adjustments';
import { InvoiceReminders } from '@/components/billing/invoice-reminders';
import { FeeMilestones } from '@/components/billing/fee-milestones';
import { InvoiceSend } from '@/components/billing/invoice-send';
import { MonthlyInvoices } from '@/components/billing/monthly-invoices';
import { QuickInvoiceRow } from '@/components/billing/quick-invoice-row';
import { can } from '@/lib/principal';
import {
  AskReversal,
  PendingReversal,
  mayAskReversal,
  usePendingReversals,
} from '@/components/billing/reversal-request';

/** Format a decimal-string amount as money in the invoice's currency. */
function money(amount: string | null | undefined, currency = 'INR'): string {
  const n = Number(amount ?? 0);
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(n);
  } catch {
    return `${currency} ${n.toFixed(2)}`;
  }
}

interface DraftLine {
  description: string;
  quantity: string;
  unitAmount: string;
  /** PS-201: GST rate, used once the firm's GST state is set. */
  gstRate: string;
}

/** The API's rule code when an ad-hoc line needs a partner to issue it. */
const AD_HOC_RULE = 'AD_HOC_ISSUE_NEEDS_PARTNER';

const blankLine = (): DraftLine => ({ description: '', quantity: '1', unitAmount: '0', gstRate: '18' });

export function InvoicesSection({ engagementId }: { engagementId: string }): JSX.Element {
  const qc = useQueryClient();
  const [commercialOpen, setCommercialOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [openInvoiceId, setOpenInvoiceId] = useState<string | null>(null);
  const feesV2 = useFeatureFlags().isOn(FEATURE_FLAG.billing);
  const { principal } = useAuth();
  const mayInvoice =
    can(principal, PERMISSION.engagementManage) || can(principal, PERMISSION.billingManage);

  const commercial = useQuery({
    queryKey: ['engagement', engagementId, 'commercial'],
    queryFn: () => apiFetch<EngagementCommercial>(`/engagements/${engagementId}/commercial`),
  });
  const invoices = useQuery({
    queryKey: ['engagement', engagementId, 'invoices'],
    queryFn: () =>
      apiFetch<Paginated<InvoiceRecord>>(`/engagements/${engagementId}/invoices?limit=100`),
  });

  const invalidate = (): void => {
    void qc.invalidateQueries({ queryKey: ['engagement', engagementId, 'invoices'] });
    void qc.invalidateQueries({ queryKey: ['engagement', engagementId, 'commercial'] });
    // The Billing pages (dashboard, receivables, unbilled) read the same invoices.
    void qc.invalidateQueries({ queryKey: ['billing'] });
  };

  const items = invoices.data?.items ?? [];

  return (
    <div className="space-y-6">
      {/* ── Commercial configuration (§31) ─────────────────────────────── */}
      <Card className="p-0">
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-sm font-semibold text-ink">Commercial scope</h2>
          <Button variant="secondary" size="sm" onClick={() => setCommercialOpen(true)}>
            Configure
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
          <Fact label="Billing frequency" value={humanize(commercial.data?.billingFrequency)} />
          <Fact label="Effective" value={formatDate(commercial.data?.effectiveDate)} />
          <Fact label="End" value={formatDate(commercial.data?.endDate)} />
          <Fact
            label="Retainer"
            value={commercial.data?.retainerAmount ? money(commercial.data.retainerAmount) : '—'}
          />
        </div>
        {commercial.data?.scopeNotes && (
          <div className="border-t border-line px-4 py-3 text-sm text-ink-muted">
            {commercial.data.scopeNotes}
          </div>
        )}
      </Card>

      {feesV2 && <FeeMilestones engagementId={engagementId} />}

      {/* ── Invoices (§31) ─────────────────────────────────────────────── */}
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink">Invoices</h2>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" /> New invoice
          </Button>
        </div>
        {mayInvoice && <QuickInvoiceRow engagementId={engagementId} onCreated={invalidate} />}
        <Card className="overflow-hidden p-0">
          {invoices.isLoading && <div className="p-5"><Spinner /></div>}
          {invoices.data && items.length === 0 && (
            <div className="p-5">
              <EmptyState>No invoices yet. Create a draft to start billing this engagement.</EmptyState>
            </div>
          )}
          {items.length > 0 && (
            <TableCards className="md:overflow-visible">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-ink-faint">
                    <th className="px-4 py-2">Number</th>
                    <th className="px-4 py-2">Status</th>
                    <th className="px-4 py-2">Issued</th>
                    <th className="px-4 py-2">Due</th>
                    <th className="px-4 py-2 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((inv) => (
                    <tr
                      key={inv.id}
                      className="cursor-pointer border-b border-line last:border-0 hover:bg-surface-sunken"
                      onClick={() => setOpenInvoiceId(inv.id)}
                    >
                      <td className="px-4 py-2 font-medium text-ink">
                        <FileText className="mr-1.5 inline h-3.5 w-3.5 text-ink-faint" />
                        {inv.invoiceNumber ?? <span className="font-normal italic text-ink-faint">Draft</span>}
                      </td>
                      <td className="px-4 py-2"><StatusBadge status={inv.status} /></td>
                      <td className="px-4 py-2 text-ink-muted">{formatDate(inv.issueDate)}</td>
                      <td className="px-4 py-2 text-ink-muted">{formatDate(inv.dueDate)}</td>
                      <td className="px-4 py-2 text-right font-medium text-ink">
                        {money(inv.total, inv.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableCards>
          )}
        </Card>
      </section>

      <MonthlyInvoices engagementId={engagementId} />

      {commercialOpen && commercial.data && (
        <CommercialModal
          engagementId={engagementId}
          current={commercial.data}
          onClose={() => setCommercialOpen(false)}
          onSaved={() => {
            invalidate();
            setCommercialOpen(false);
          }}
        />
      )}
      {createOpen && (
        <CreateInvoiceModal
          engagementId={engagementId}
          onClose={() => setCreateOpen(false)}
          onCreated={(id) => {
            invalidate();
            setCreateOpen(false);
            setOpenInvoiceId(id);
          }}
        />
      )}
      {openInvoiceId && (
        <InvoiceDetailModal
          engagementId={engagementId}
          invoiceId={openInvoiceId}
          onClose={() => setOpenInvoiceId(null)}
          onChanged={invalidate}
        />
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

function CommercialModal({
  engagementId,
  current,
  onClose,
  onSaved,
}: {
  engagementId: string;
  current: EngagementCommercial;
  onClose: () => void;
  onSaved: () => void;
}): JSX.Element {
  const toast = useToast();
  const [billingFrequency, setBillingFrequency] = useState(current.billingFrequency);
  const [effectiveDate, setEffectiveDate] = useState(current.effectiveDate ?? '');
  const [endDate, setEndDate] = useState(current.endDate ?? '');
  const [retainerAmount, setRetainerAmount] = useState(current.retainerAmount ?? '');
  const [scopeNotes, setScopeNotes] = useState(current.scopeNotes ?? '');

  const save = useMutation({
    mutationFn: () =>
      apiFetch(`/engagements/${engagementId}/commercial`, {
        method: 'PATCH',
        body: {
          billingFrequency,
          effectiveDate: effectiveDate || null,
          endDate: endDate || null,
          retainerAmount: retainerAmount.trim() || null,
          scopeNotes: scopeNotes.trim() || null,
        },
      }),
    onSuccess: () => {
      toast('Commercial scope updated.');
      onSaved();
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not save.', 'error'),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title="Commercial scope"
      description="Billing frequency and the commercial window for this engagement (§31)."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>Save</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Billing frequency">
          <Select value={billingFrequency} onChange={(e) => setBillingFrequency(e.target.value as typeof billingFrequency)}>
            {BILLING_FREQUENCIES.map((f) => (
              <option key={f} value={f}>{humanize(f)}</option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Effective date">
            <Input type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
          </Field>
          <Field label="End date">
            <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </Field>
        </div>
        <Field label="Retainer amount">
          <Input inputMode="decimal" placeholder="e.g. 50000.00" value={retainerAmount} onChange={(e) => setRetainerAmount(e.target.value)} />
        </Field>
        <Field label="Scope notes">
          <Textarea rows={3} value={scopeNotes} onChange={(e) => setScopeNotes(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

export function CreateInvoiceModal({
  engagementId,
  onClose,
  onCreated,
}: {
  engagementId: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}): JSX.Element {
  const toast = useToast();
  const { settings, gstMode } = useBillingSettings();
  const firmState = settings?.stateCode ?? null;
  const { gst, failed } = useInvoiceGstDefault(engagementId, gstMode);
  const [currency, setCurrency] = useState('INR');
  const [dueDate, setDueDate] = useState('');
  const [taxAmount, setTaxAmount] = useState('0');
  const [notes, setNotes] = useState('');
  const [clientGstin, setClientGstin] = useState('');
  const [placeOfSupply, setPlaceOfSupply] = useState('');
  const [reverseCharge, setReverseCharge] = useState(false);
  const [lines, setLines] = useState<DraftLine[]>([blankLine()]);

  const setLine = (i: number, patch: Partial<DraftLine>): void =>
    setLines((ls) => ls.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));

  const create = useMutation({
    mutationFn: () =>
      apiFetch<InvoiceDetail>(`/engagements/${engagementId}/invoices`, {
        method: 'POST',
        body: {
          currency,
          dueDate: dueDate || null,
          ...(gstMode
            ? {
                // Left blank, the server takes the client's only GSTIN.
                ...(clientGstin.trim() ? { clientGstin: clientGstin.trim().toUpperCase() } : {}),
                ...(placeOfSupply ? { placeOfSupplyState: placeOfSupply } : {}),
                isReverseCharge: reverseCharge,
              }
            : { taxAmount: taxAmount.trim() || '0' }),
          notes: notes.trim() || null,
          lines: lines
            .filter((l) => l.description.trim())
            .map((l) => ({
              description: l.description.trim(),
              quantity: l.quantity.trim() || '1',
              unitAmount: l.unitAmount.trim() || '0',
              ...(gstMode ? { gstRate: Number(l.gstRate) } : {}),
            })),
        },
      }),
    onSuccess: (inv) => {
      toast('Draft created. It is numbered when you issue it.');
      onCreated(inv.id);
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not create the invoice.', 'error'),
  });

  const subtotal = lines.reduce((s, l) => s + Number(l.quantity || 0) * Number(l.unitAmount || 0), 0);
  // A GSTIN typed here decides the state; else the client's own on record.
  const typed = clientGstin.trim().length >= 2 ? clientGstin.trim().slice(0, 2) : null;
  const clientState = typed ?? gst?.placeOfSupplyState ?? null;
  const place = placeOfSupply || clientState;
  const typeReady =
    !gstMode ||
    (gst ? !!gstTypeOf(firmState, place) && place !== STATE_NOT_PICKED : failed);
  const preview = gstMode
    ? gstSplit(
        lines.map((l) => ({
          taxableValue: (Number(l.quantity || 0) * Number(l.unitAmount || 0)).toFixed(2),
          gstRate: l.gstRate,
        })),
        firmState,
        place,
      )
    : null;
  const tax = preview ? (reverseCharge ? 0 : Number(preview.tax)) : Number(taxAmount || 0);
  const total = subtotal + tax;

  return (
    <Modal
      open
      onClose={onClose}
      wide
      title="New invoice"
      description="Create a draft invoice. It stays editable until you issue it."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button onClick={() => create.mutate()} disabled={create.isPending || !typeReady}>Create draft</Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-3 gap-3 max-md:grid-cols-1">
          <Field label="Currency">
            <Input value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} maxLength={3} />
          </Field>
          <Field label="Due date">
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
          {!gstMode && (
            <Field label="Tax amount">
              <Input inputMode="decimal" value={taxAmount} onChange={(e) => setTaxAmount(e.target.value)} />
            </Field>
          )}
        </div>
        {gstMode && (
          <div className="grid grid-cols-3 gap-3 max-md:grid-cols-1">
            <Field label="Client GSTIN" hint="Blank: the client's only GSTIN, if it has one.">
              <Input value={clientGstin} maxLength={15} onChange={(e) => setClientGstin(e.target.value)} />
            </Field>
            <label className="mt-6 flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" checked={reverseCharge} onChange={(e) => setReverseCharge(e.target.checked)} />
              Reverse charge
            </label>
            {firmState && gst && (
              <div className="col-span-full">
                <GstTypePicker
                  firmState={firmState}
                  fallback={clientState}
                  from={typed ? 'gstin' : gst.from}
                  rate={commonRate(lines.map((l) => l.gstRate))}
                  value={placeOfSupply}
                  onChange={setPlaceOfSupply}
                />
              </div>
            )}
          </div>
        )}

        <div>
          <div className="mb-1 text-xs font-medium uppercase tracking-wide text-ink-faint">Lines</div>
          <div className="space-y-2">
            {lines.map((l, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input
                  className="flex-1"
                  placeholder="Description"
                  value={l.description}
                  onChange={(e) => setLine(i, { description: e.target.value })}
                />
                <Input
                  className="w-16"
                  inputMode="decimal"
                  aria-label="Quantity"
                  value={l.quantity}
                  onChange={(e) => setLine(i, { quantity: e.target.value })}
                />
                <Input
                  className="w-28"
                  inputMode="decimal"
                  aria-label="Unit amount"
                  value={l.unitAmount}
                  onChange={(e) => setLine(i, { unitAmount: e.target.value })}
                />
                {gstMode && (
                  <Select className="w-20" aria-label="GST rate" value={l.gstRate} onChange={(e) => setLine(i, { gstRate: e.target.value })}>
                    {GST_RATES.map((r) => (
                      <option key={r} value={String(r)}>{r}%</option>
                    ))}
                  </Select>
                )}
                <button
                  type="button"
                  className="rounded p-1.5 text-ink-faint hover:bg-surface-sunken hover:text-danger-600"
                  onClick={() => setLines((ls) => ls.filter((_, idx) => idx !== i))}
                  aria-label="Remove line"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="mt-2 inline-flex items-center gap-1 text-sm text-primary-600 hover:text-primary-700"
            onClick={() => setLines((ls) => [...ls, blankLine()])}
          >
            <Plus className="h-3.5 w-3.5" /> Add line
          </button>
        </div>

        <Field label="Notes">
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>

        <div className="flex justify-end gap-6 border-t border-line pt-3 text-sm">
          <span className="text-ink-muted">Subtotal <span className="ml-2 font-medium text-ink">{money(String(subtotal), currency)}</span></span>
          {preview && (
            <span className="text-ink-muted">
              {preview.intraState ? 'CGST + SGST' : 'IGST'}
              <span className="ml-2 font-medium text-ink">{money(preview.tax, currency)}</span>
            </span>
          )}
          <span className="text-ink-muted">Total <span className="ml-2 font-semibold text-ink">{money(String(total), currency)}</span></span>
        </div>
      </div>
    </Modal>
  );
}

export function InvoiceDetailModal({
  engagementId,
  invoiceId,
  onClose,
  onChanged,
}: {
  engagementId: string;
  invoiceId: string;
  onClose: () => void;
  onChanged: () => void;
}): JSX.Element {
  const qc = useQueryClient();
  const toast = useToast();
  const { principal } = useAuth();
  const { settings, gstMode } = useBillingSettings();
  const firmState = settings?.stateCode ?? null;
  const router = useRouter();
  // PS-202: with ff_billing_v2, payment comes from receipts, not "Mark paid".
  const receipts = useFeatureFlags().isOn(FEATURE_FLAG.billing);
  const [desc, setDesc] = useState('');
  const [qty, setQty] = useState('1');
  const [unit, setUnit] = useState('0');
  const [rate, setRate] = useState('18');
  const [voiding, setVoiding] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [line, setLine] = useState<{
    id: string;
    description: string;
    quantity: string;
    unitAmount: string;
    gstRate: string;
  } | null>(null);
  const [details, setDetails] = useState<{
    dueDate: string;
    clientGstin: string;
    notes: string;
    /** The place of supply when the GST type is changed here; '' = as it stands. */
    place: string;
  } | null>(null);
  // Decision 9.3: an ad-hoc line is a partner's to issue; the rest ask.
  const [asking, setAsking] = useState<string | null>(null);
  const [askNote, setAskNote] = useState('');

  const key = ['engagement', engagementId, 'invoice', invoiceId] as const;
  const invoice = useQuery({
    queryKey: key,
    queryFn: () => apiFetch<InvoiceDetail>(`/engagements/${engagementId}/invoices/${invoiceId}`),
  });
  const refresh = (): void => {
    void qc.invalidateQueries({ queryKey: key });
    onChanged();
  };

  const addLine = useMutation({
    mutationFn: () =>
      apiFetch(`/engagements/${engagementId}/invoices/${invoiceId}/lines`, {
        method: 'POST',
        body: {
          description: desc.trim(),
          quantity: qty.trim() || '1',
          unitAmount: unit.trim() || '0',
          ...(gstMode ? { gstRate: Number(rate) } : {}),
        },
      }),
    onSuccess: () => {
      setDesc('');
      setQty('1');
      setUnit('0');
      refresh();
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not add the line.', 'error'),
  });
  const removeLine = useMutation({
    mutationFn: (lineId: string) =>
      apiFetch(`/engagements/${engagementId}/invoices/${invoiceId}/lines/${lineId}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not remove the line.', 'error'),
  });
  const saveLine = useMutation({
    mutationFn: (l: NonNullable<typeof line>) =>
      apiFetch(`/engagements/${engagementId}/invoices/${invoiceId}/lines/${l.id}`, {
        method: 'PATCH',
        body: {
          description: l.description.trim(),
          quantity: l.quantity.trim() || '1',
          unitAmount: l.unitAmount.trim() || '0',
          ...(gstMode ? { gstRate: Number(l.gstRate) } : {}),
        },
      }),
    onSuccess: () => {
      setLine(null);
      toast(revisedNote);
      refresh();
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not save the line.', 'error'),
  });
  const gstinChanged = (d: NonNullable<typeof details>): boolean => {
    const next = d.clientGstin.trim().toUpperCase();
    return next !== '' && next !== (invoice.data?.clientGstin ?? '');
  };
  const saveDetails = useMutation({
    mutationFn: (d: NonNullable<typeof details>) =>
      apiFetch(`/engagements/${engagementId}/invoices/${invoiceId}`, {
        method: 'PATCH',
        body: {
          version: invoice.data?.version,
          dueDate: d.dueDate || undefined,
          notes: d.notes.trim() || null,
          // Only a changed GSTIN: sending it moves the place of supply to its state.
          ...(gstinChanged(d) ? { clientGstin: d.clientGstin.trim().toUpperCase() } : {}),
          ...(d.place ? { placeOfSupplyState: d.place } : {}),
        },
      }),
    onSuccess: () => {
      setDetails(null);
      toast(revisedNote);
      refresh();
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not save the invoice.', 'error'),
  });
  const deleteInvoice = useMutation({
    mutationFn: () =>
      apiFetch(`/engagements/${engagementId}/invoices/${invoiceId}`, {
        method: 'DELETE',
        body: deleteReason.trim() ? { reason: deleteReason.trim() } : {},
      }),
    onSuccess: () => {
      const number = invoice.data?.invoiceNumber;
      toast(number ? `Deleted ${number}. Its number stays used.` : 'Draft deleted.');
      onChanged();
      onClose();
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not delete the invoice.', 'error'),
  });
  const setStatus = useMutation({
    mutationFn: (v: { status: InvoiceStatus; reason?: string }) =>
      apiFetch<InvoiceDetail>(`/engagements/${engagementId}/invoices/${invoiceId}/status`, {
        method: 'POST',
        body: v,
      }),
    onSuccess: (after, v) => {
      toast(
        v.status === INVOICE_STATUS.issued && after.invoiceNumber
          ? `Issued as ${after.invoiceNumber}.`
          : `Invoice ${humanize(v.status)}.`,
      );
      setVoiding(false);
      setVoidReason('');
      refresh();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.body?.rule === AD_HOC_RULE) {
        setAsking(e.message);
        return;
      }
      toast(e instanceof ApiError ? e.message : 'Could not update the invoice.', 'error');
    },
  });
  const requestIssue = useMutation({
    mutationFn: () =>
      apiFetch<InvoiceIssueRequest>(`/billing/invoices/${invoiceId}/request-issue`, {
        method: 'POST',
        body: askNote.trim() ? { note: askNote.trim() } : {},
      }),
    onSuccess: () => {
      toast('Asked the engagement partner to issue it.');
      setAsking(null);
      setAskNote('');
      void qc.invalidateQueries({ queryKey: ['billing', 'approvals'] });
    },
    onError: (e) => toast(e instanceof ApiError ? e.message : 'Could not send the request.', 'error'),
  });

  const inv = invoice.data;
  const isDraft = inv?.status === INVOICE_STATUS.draft;
  const may = inv ? invoiceActions(inv, principal?.permissions ?? [], receipts) : null;
  // Lines are changed on a draft, or on an issued invoice nothing blocks.
  const editable = !!may?.edit;
  const revisedNote = isDraft
    ? 'Saved.'
    : 'Invoice revised — same number and date, PDF made again. Send it to the client again.';
  const voidable = !!receipts && inv?.status === INVOICE_STATUS.issued;
  const voidAsked = usePendingReversals(voidable).find((q) => q.invoiceId === invoiceId);

  return (
    <Modal
      open
      onClose={onClose}
      wide
      title={inv ? invoiceNumberLabel(inv) : 'Invoice'}
      description={inv ? `${humanize(inv.status)} · ${money(inv.total, inv.currency)}` : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Close</Button>
          {inv?.hasPdf && inv.invoiceNumber && (
            <Button
              variant="secondary"
              onClick={() =>
                void downloadFile(
                  `/engagements/${engagementId}/invoices/${invoiceId}/pdf`,
                  `${inv.invoiceNumber!.replace(/\//g, '-')}.pdf`,
                ).catch(() => toast('Could not download the PDF.', 'error'))
              }
            >
              <Download className="h-4 w-4" /> PDF
            </Button>
          )}
          {may?.voidDraft && (
            <Button variant="secondary" onClick={() => setStatus.mutate({ status: INVOICE_STATUS.void })} disabled={setStatus.isPending}>
              <Ban className="h-4 w-4" /> Discard draft
            </Button>
          )}
          {may?.issue && (
            <Button onClick={() => setStatus.mutate({ status: INVOICE_STATUS.issued })} disabled={setStatus.isPending}>
              <Send className="h-4 w-4" /> Issue
            </Button>
          )}
          {may?.remove && !deleting && (
            <Button variant="secondary" onClick={() => setDeleting(true)}>
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          )}
          {may?.voidIssued && !voiding && !voidAsked && (
            <Button variant="secondary" onClick={() => setVoiding(true)} disabled={setStatus.isPending}>
              <Ban className="h-4 w-4" /> Void
            </Button>
          )}
          {may?.markPaid && (
            <Button onClick={() => setStatus.mutate({ status: INVOICE_STATUS.paid })} disabled={setStatus.isPending}>
              <CheckCircle2 className="h-4 w-4" /> Mark paid
            </Button>
          )}
          {may?.recordReceipt && inv?.clientEntityId && (
            <Button onClick={() => router.push(`/billing/clients/${inv.clientEntityId}`)}>
              <Wallet className="h-4 w-4" /> Record receipt
            </Button>
          )}
        </>
      }
    >
      {invoice.isLoading && <Spinner />}
      {inv && (
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-4 text-sm max-md:grid-cols-2">
            <Fact label="Status" value={humanize(inv.status)} />
            <Fact label="Issued" value={formatDate(inv.issueDate)} />
            <Fact label="Due" value={formatDate(inv.dueDate)} />
            <Fact label="Client GSTIN" value={inv.clientGstin ?? 'Unregistered'} />
            <Fact label="Place of supply" value={stateLabel(inv.placeOfSupplyState)} />
            <Fact label="Reverse charge" value={inv.isReverseCharge ? 'Yes' : 'No'} />
            {receipts && inv.status !== INVOICE_STATUS.draft && inv.status !== INVOICE_STATUS.void && (
              <>
                <Fact label="Received" value={money(inv.amountReceived, inv.currency)} />
                {Number(inv.amountCredited) > 0 && (
                  <Fact label="Credited" value={money(inv.amountCredited, inv.currency)} />
                )}
                {Number(inv.amountWrittenOff) > 0 && (
                  <Fact label="Written off" value={money(inv.amountWrittenOff, inv.currency)} />
                )}
                <Fact label="Balance" value={money(inv.balance, inv.currency)} />
              </>
            )}
          </div>
          {isDraft && !may?.issue && (
            <p className="text-xs text-ink-faint">Issuing needs the billing.manage permission (partners and managers).</p>
          )}
          {inv.status !== INVOICE_STATUS.draft &&
            inv.status !== INVOICE_STATUS.void &&
            inv.editBlockedReason && (
              <p className="text-xs text-ink-faint" data-testid="invoice-edit-blocked">
                Can’t be edited or deleted: {inv.editBlockedReason}
              </p>
            )}
          {inv.revisionCount > 0 && inv.revisedAt && (
            <p className="text-xs text-ink-faint">
              Revised {inv.revisionCount === 1 ? 'once' : `${inv.revisionCount} times`}, last on{' '}
              {formatDate(inv.revisedAt)}.
            </p>
          )}
          {editable && !details && (
            <div className="flex justify-end">
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  setDetails({
                    dueDate: inv.dueDate ?? '',
                    clientGstin: inv.clientGstin ?? '',
                    notes: inv.notes ?? '',
                    place: '',
                  })
                }
              >
                <Pencil className="h-4 w-4" /> Edit details
              </Button>
            </div>
          )}
          {details && (
            <div className="space-y-2 rounded-md border border-line p-3" data-testid="invoice-edit-details">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Due date">
                  <Input
                    type="date"
                    value={details.dueDate}
                    onChange={(e) => setDetails({ ...details, dueDate: e.target.value })}
                  />
                </Field>
                <Field label="Client GSTIN" hint="Leave blank for an unregistered client.">
                  <Input
                    value={details.clientGstin}
                    maxLength={15}
                    onChange={(e) => setDetails({ ...details, clientGstin: e.target.value })}
                  />
                </Field>
              </div>
              {firmState && (
                <GstTypePicker
                  firmState={firmState}
                  fallback={
                    gstinChanged(details)
                      ? details.clientGstin.trim().slice(0, 2)
                      : inv.placeOfSupplyState
                  }
                  from={gstinChanged(details) ? 'gstin' : 'invoice'}
                  rate={commonRate(inv.lines.map((l) => l.gstRate ?? 0))}
                  value={details.place}
                  onChange={(place) => setDetails({ ...details, place })}
                />
              )}
              <Field label="Remarks">
                <Textarea
                  rows={2}
                  maxLength={2000}
                  value={details.notes}
                  onChange={(e) => setDetails({ ...details, notes: e.target.value })}
                />
              </Field>
              {!isDraft && (
                <p className="text-xs text-ink-faint">
                  An issued invoice keeps its number and date; its PDF is made again.
                </p>
              )}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setDetails(null)}>Cancel</Button>
                <Button
                  size="sm"
                  onClick={() => saveDetails.mutate(details)}
                  disabled={saveDetails.isPending || details.place === STATE_NOT_PICKED}
                >
                  Save
                </Button>
              </div>
            </div>
          )}
          {deleting && (
            <div className="flex items-end gap-2 rounded-md border border-danger-200 p-3" data-testid="invoice-delete">
              <div className="flex-1">
                <Field
                  label={`Delete ${inv.invoiceNumber ?? 'this invoice'}?`}
                  hint={
                    inv.invoiceNumber
                      ? 'It leaves the lists and the client’s balance. Its number stays used (GST numbers are never reused); the record is kept for the audit trail.'
                      : 'It leaves the lists. It never had a number; the record is kept for the audit trail.'
                  }
                >
                  <Input
                    autoFocus
                    placeholder="Reason (optional)"
                    value={deleteReason}
                    maxLength={500}
                    onChange={(e) => setDeleteReason(e.target.value)}
                  />
                </Field>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setDeleting(false)}>Cancel</Button>
              <Button size="sm" onClick={() => deleteInvoice.mutate()} disabled={deleteInvoice.isPending}>
                <Trash2 className="h-4 w-4" /> Delete invoice
              </Button>
            </div>
          )}
          {inv.status === INVOICE_STATUS.void && inv.voidedReason && (
            <p className="rounded-md bg-surface-sunken px-3 py-2 text-sm text-ink-muted">
              Voided{inv.voidedByName ? ` by ${inv.voidedByName}` : ''}: {inv.voidedReason}
            </p>
          )}
          {voidable && voidAsked && <PendingReversal request={voidAsked} />}
          {voidable && !voidAsked && mayAskReversal(principal) && (
            <AskReversal kind="invoice_void" targetId={invoiceId} />
          )}
          {asking && isDraft && (
            <div className="space-y-2 rounded-md border border-line p-3">
              <p className="text-sm text-ink-muted">{asking}</p>
              <Field label="Note for the partner" hint="Optional: what the line is for, who agreed it.">
                <Textarea
                  rows={2}
                  maxLength={1000}
                  value={askNote}
                  onChange={(e) => setAskNote(e.target.value)}
                />
              </Field>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setAsking(null)}>Cancel</Button>
                <Button size="sm" onClick={() => requestIssue.mutate()} disabled={requestIssue.isPending}>
                  <UserCheck className="h-4 w-4" /> Request issue
                </Button>
              </div>
            </div>
          )}
          {voiding && (
            <div className="flex items-end gap-2 rounded-md border border-line p-3">
              <div className="flex-1">
                <Field label="Why is this invoice void?" hint="The number stays used; a void invoice cannot be reissued.">
                  <Input autoFocus value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
                </Field>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setVoiding(false)}>Cancel</Button>
              <Button
                size="sm"
                onClick={() => setStatus.mutate({ status: INVOICE_STATUS.void, reason: voidReason.trim() })}
                disabled={!voidReason.trim() || setStatus.isPending}
              >
                Void invoice
              </Button>
            </div>
          )}

          <TableCards className="md:overflow-visible">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-ink-faint">
                  <th className="px-2 py-1.5">Description</th>
                  <th className="px-2 py-1.5">{gstMode ? 'SAC · GST' : 'SAC'}</th>
                  <th className="px-2 py-1.5 text-right">Qty</th>
                  <th className="px-2 py-1.5 text-right">Unit</th>
                  <th className="px-2 py-1.5 text-right">Amount</th>
                  {editable && <th className="px-2 py-1.5" />}
                </tr>
              </thead>
              <tbody>
                {inv.lines.length === 0 && (
                  <tr><td colSpan={6} className="px-2 py-3 text-ink-faint">No lines yet.</td></tr>
                )}
                {inv.lines.map((l) =>
                  line?.id === l.id ? (
                    <tr key={l.id} className="border-b border-line last:border-0" data-testid="invoice-line-edit">
                      <td className="px-2 py-1.5">
                        <Input
                          aria-label="Description"
                          value={line.description}
                          onChange={(e) => setLine({ ...line, description: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        {gstMode ? (
                          <Select
                            className="w-20"
                            aria-label="GST rate"
                            value={line.gstRate}
                            onChange={(e) => setLine({ ...line, gstRate: e.target.value })}
                          >
                            {GST_RATES.map((r) => (
                              <option key={r} value={String(r)}>{r}%</option>
                            ))}
                          </Select>
                        ) : (
                          <span className="text-ink-muted">{l.sacCode ?? '—'}</span>
                        )}
                      </td>
                      <td className="px-2 py-1.5">
                        <Input
                          className="w-16 text-right"
                          aria-label="Quantity"
                          value={line.quantity}
                          onChange={(e) => setLine({ ...line, quantity: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <Input
                          className="w-28 text-right"
                          aria-label="Unit amount"
                          inputMode="decimal"
                          value={line.unitAmount}
                          onChange={(e) => setLine({ ...line, unitAmount: e.target.value })}
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right text-ink-faint">—</td>
                      <td className="whitespace-nowrap px-2 py-1.5 text-right">
                        <button
                          type="button"
                          className="rounded p-1 text-primary-600 hover:text-primary-700 disabled:opacity-50"
                          onClick={() => saveLine.mutate(line)}
                          disabled={!line.description.trim() || saveLine.isPending}
                          aria-label="Save line"
                        >
                          <Check className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          className="rounded p-1 text-ink-faint hover:text-ink"
                          onClick={() => setLine(null)}
                          aria-label="Cancel editing"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  ) : (
                  <tr key={l.id} className="border-b border-line last:border-0">
                    <td className="px-2 py-1.5 text-ink">
                      {l.description}
                      {l.componentName && <span className="ml-2 text-xs text-ink-faint">· {l.componentName}</span>}
                    </td>
                    <td className="px-2 py-1.5 text-ink-muted">
                      {l.sacCode ?? '—'}
                      {lineRateLabel(l.gstRate) && ` · ${lineRateLabel(l.gstRate)}`}
                    </td>
                    <td className="px-2 py-1.5 text-right text-ink-muted">{l.quantity}</td>
                    <td className="px-2 py-1.5 text-right text-ink-muted">{money(l.unitAmount, inv.currency)}</td>
                    <td className="px-2 py-1.5 text-right font-medium text-ink">{money(l.amount, inv.currency)}</td>
                    {editable && (
                      <td className="whitespace-nowrap px-2 py-1.5 text-right">
                        <button
                          type="button"
                          className="rounded p-1 text-ink-faint hover:text-ink"
                          onClick={() =>
                            setLine({
                              id: l.id,
                              description: l.description,
                              quantity: String(Number(l.quantity)),
                              unitAmount: String(Number(l.unitAmount)),
                              gstRate: String(Number(l.gstRate ?? 0)),
                            })
                          }
                          aria-label="Edit line"
                        >
                          <Pencil className="h-4 w-4" />
                        </button>
                        {(isDraft || inv.lines.length > 1) && (
                          <button
                            type="button"
                            className="rounded p-1 text-ink-faint hover:text-danger-600"
                            onClick={() => removeLine.mutate(l.id)}
                            aria-label="Remove line"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                  ),
                )}
              </tbody>
              <tfoot>
                <tr className="text-sm">
                  <td className="px-2 pt-2 text-right text-ink-muted" colSpan={editable ? 5 : 4}>Subtotal</td>
                  <td className="px-2 pt-2 text-right text-ink">{money(inv.subtotal, inv.currency)}</td>
                </tr>
                {taxRows(inv).map((t) => (
                  <tr key={t.label} className="text-sm">
                    <td className="px-2 text-right text-ink-muted" colSpan={editable ? 5 : 4}>{t.label}</td>
                    <td className="px-2 text-right text-ink">{money(t.amount, inv.currency)}</td>
                  </tr>
                ))}
                <tr className="text-sm font-semibold">
                  <td className="px-2 pb-1 text-right text-ink" colSpan={editable ? 5 : 4}>Total</td>
                  <td className="px-2 pb-1 text-right text-ink">{money(inv.total, inv.currency)}</td>
                </tr>
              </tfoot>
            </table>
          </TableCards>

          {inv.hasPdf && inv.invoiceNumber && inv.status !== INVOICE_STATUS.draft && inv.status !== INVOICE_STATUS.void && (
            <div className="border-t border-line pt-3">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-faint">Send to the client</p>
              <InvoiceSend engagementId={engagementId} invoiceId={inv.id} invoiceNumber={inv.invoiceNumber} />
            </div>
          )}
          {receipts && inv.status !== INVOICE_STATUS.draft && inv.status !== INVOICE_STATUS.void && (
            <InvoiceAdjustments invoice={inv} onChanged={refresh} />
          )}
          {receipts && inv.status !== INVOICE_STATUS.draft && inv.status !== INVOICE_STATUS.void && (
            <InvoiceReminders invoice={inv} />
          )}

          {editable && (
            <div className="flex items-end gap-2 border-t border-line pt-3">
              <div className="flex-1">
                <Field label="Add line">
                  <Input placeholder="Description" value={desc} onChange={(e) => setDesc(e.target.value)} />
                </Field>
              </div>
              <Input className="w-16" aria-label="Quantity" value={qty} onChange={(e) => setQty(e.target.value)} />
              <Input className="w-28" aria-label="Unit amount" value={unit} onChange={(e) => setUnit(e.target.value)} />
              {gstMode && (
                <Select className="w-20" aria-label="GST rate" value={rate} onChange={(e) => setRate(e.target.value)}>
                  {GST_RATES.map((r) => (
                    <option key={r} value={String(r)}>{r}%</option>
                  ))}
                </Select>
              )}
              <Button size="sm" onClick={() => addLine.mutate()} disabled={!desc.trim() || addLine.isPending}>
                <Plus className="h-4 w-4" /> Add
              </Button>
            </div>
          )}
          {editable && !gstMode && (
            <p className="text-xs text-ink-faint">
              No GST is charged: the firm’s GSTIN isn’t set. Set it on Billing → Settings to charge GST.
            </p>
          )}
          {inv.amountInWords && inv.status !== INVOICE_STATUS.draft && (
            <p className="text-sm font-medium text-ink">{inv.amountInWords}</p>
          )}
          {inv.notes && <p className="text-sm text-ink-muted">{inv.notes}</p>}
        </div>
      )}
    </Modal>
  );
}
