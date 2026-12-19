/**
 * Change 5 / 6 — the filing workspace behind the GST, TDS, Income Tax and ROC
 * tabs: the stream tree (registration → year → period → section) and one
 * filing's workspace (checklist, document slots, figures, lodge, corrections).
 */
import type { FilingStatus, PeriodSection, Stream } from './engagement-restructure';
import type { LateChargeEstimate } from './roc-mca';

export const CHECKLIST_ITEM_STATUS = {
  open: 'open',
  done: 'done',
  notApplicable: 'not_applicable',
} as const;
export type ChecklistItemStatus =
  (typeof CHECKLIST_ITEM_STATUS)[keyof typeof CHECKLIST_ITEM_STATUS];
export const CHECKLIST_ITEM_STATUSES: ChecklistItemStatus[] = Object.values(CHECKLIST_ITEM_STATUS);

/**
 * 'event': ticks when the compliance event it waits on is recorded (AOC-4's AGM held).
 * 'meetings': ticks when the FY's board-meeting items are all recorded (MGT-7's "Meetings").
 */
export type ChecklistAutoTick = 'document' | 'figure' | 'review' | 'lodge' | 'event' | 'meetings';
/** Who may tick a line by hand: 'partner' lines need a partner and a note (the UDIN). */
export type ChecklistTickedBy = 'partner';

export const FILING_REFERENCE_KIND = {
  arn: 'arn',
  srn: 'srn',
  token: 'token',
  ack: 'ack',
  challan: 'challan',
  internal: 'internal',
} as const;
export type FilingReferenceKind =
  (typeof FILING_REFERENCE_KIND)[keyof typeof FILING_REFERENCE_KIND];
export const FILING_REFERENCE_KINDS: FilingReferenceKind[] = Object.values(FILING_REFERENCE_KIND);

/** A lead may undo a lodge within this many hours; after that only a partner. */
export const LODGE_UNDO_LEAD_HOURS = 24;
/** While the firm's undo check is off, anyone on the filing may undo it within this many days. */
export const LODGE_UNDO_TEAM_DAYS = 7;

export interface ChecklistItem {
  id: string;
  itemCode: string;
  label: string;
  slotCode: string | null;
  required: boolean;
  sequence: number;
  autoTick: ChecklistAutoTick | null;
  /** 'partner': only a partner ticks it, with the UDIN in the note. */
  tickedBy: ChecklistTickedBy | null;
  note: string | null;
  status: ChecklistItemStatus;
  doneByName: string | null;
  doneAt: string | null;
  /** The note given on ticking (the UDIN on a partner's certification). */
  doneNote: string | null;
  naReason: string | null;
  documentId: string | null;
  clientDependencyId: string | null;
  version: number;
  /** A 'meetings' line: the FY's board meetings — held-on dates, of how many. */
  boardMeetings?: { financialYear: string | null; heldOn: string[]; total: number } | null;
  /** WF-303: the template marks this line as one that starts from last period's answer. */
  carriesOver?: boolean;
  /** WF-303: last period's answer, pre-filled for the preparer to confirm (open lines only). */
  carried?: CarriedAnswer | null;
}

/** WF-303: last period's answer on a line that carries over, awaiting confirmation. */
export interface CarriedAnswer {
  status: 'done' | 'not_applicable';
  note: string | null;
  naReason: string | null;
  instanceId: string;
  periodKey: string | null;
  /** "Aug 2026", "Q1 2026-27" … */
  periodLabel: string;
}

export interface SlotDocument {
  id: string;
  title: string;
  filename: string | null;
  uploadedAt: string;
  uploadedByName: string | null;
  /** Uploaded by the client through a secure link. */
  fromClient: boolean;
}

export interface WorkspaceSlot {
  slotCode: string;
  label: string;
  required: boolean;
  documents: SlotDocument[];
  /** The open client request for this slot, if any. */
  openRequest: {
    dependencyId: string;
    requestedAt: string;
    escalationDate: string | null;
    /** An upload link was created (a request raised with the checklist has none yet). */
    hasLink?: boolean;
  } | null;
}

/**
 * Change list 8 — one document per filing. The "Filing document" box holds a
 * single file (PDF / JPG / PNG); a re-upload replaces it and the earlier file
 * moves to `earlier` (nothing is deleted). Lodging uses this document, and the
 * client's upload link puts its one file here.
 */
export const FILING_DOCUMENT_SLOT = 'FILING_DOC';
export const FILING_DOCUMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
export const FILING_DOCUMENT_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png'] as const;

/** A PDF / JPG / PNG by its name or content type. */
export function isFilingDocumentFile(filename: string, contentType?: string | null): boolean {
  const ext = filename.toLowerCase().split('.').pop() ?? '';
  if ((FILING_DOCUMENT_EXTENSIONS as readonly string[]).includes(ext)) return true;
  return !!contentType && (FILING_DOCUMENT_TYPES as readonly string[]).includes(contentType);
}

export interface FilingDocumentBox {
  /** The filing's document — the newest upload. */
  current: SlotDocument | null;
  /** Earlier versions, newest first, with who uploaded them and when. */
  earlier: SlotDocument[];
  /** The open request to the client for it (one per filing). */
  openRequest: WorkspaceSlot['openRequest'];
  canUpload: boolean;
  canRequest: boolean;
}

export type FigureKind = 'amount' | 'integer' | 'text' | 'date';

export interface FigureField {
  key: string;
  label: string;
  kind: FigureKind;
  required: boolean;
  /** Column heading for by-head groups (IGST / CGST / SGST / Cess). */
  group?: string;
}

export interface FilingRecordView {
  id: string;
  referenceKind: FilingReferenceKind;
  /** Null while the reference is still to be added (the firm's check is off). */
  referenceNo: string | null;
  filedOn: string;
  filedById: string | null;
  filedByName: string | null;
  isNil: boolean;
  figures: Record<string, string | number | null>;
  lateFeePaid: number | null;
  interestPaid: number | null;
  /** ROC: the normal filing fee (the additional fee is lateFeePaid). */
  normalFeePaid: number | null;
  /** Null while the acknowledgement is still to be added (the firm's check is off). */
  ackDocumentId: string | null;
  remarks: string | null;
  recordedAt: string;
  /** Filed after the statutory date (as extended). Not a status. */
  isLate: boolean;
  /** AU-02: days after the due date it was filed (by the filed date), else null. */
  daysLate: number | null;
  /** AU-01: days after filing it was recorded in the portal, when more than one. */
  recordedDaysAfter: number | null;
  undoneAt: string | null;
  undoneByName: string | null;
  undoReason: string | null;
}

export interface FilingCorrectionView {
  id: string;
  correctedInInstanceId: string | null;
  correctedInLabel: string | null;
  note: string;
  createdByName: string | null;
  createdAt: string;
}

export interface CrossCheckWarning {
  code:
    | 'gstr3b_before_gstr1'
    | 'outward_tax_mismatch'
    | 'itc_exceeds_2b'
    | 'lut_missing'
    | 'required_open'
    | 'dsc_expiring'
    // A lodge recorded while the firm's checks are off, still to tidy up.
    | 'ack_missing'
    | 'reference_missing'
    | 'reference_format'
    | 'filed_date'
    | 'figures_missing'
    // The tax audit report and the ITR that waits on it (F-8).
    | 'tax_audit_pending';
  message: string;
}

export interface WorkspaceInstance {
  id: string;
  engagementId: string;
  ruleCode: string;
  ruleName: string;
  formLabel: string | null;
  stream: Stream | null;
  section: PeriodSection | null;
  financialYear: string | null;
  periodKey: string | null;
  /** "Sep 2026" — from the period key, else (a filing added by hand) its reference month. */
  periodLabel: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  statutoryDueDate: string;
  internalDate: string;
  daysLeft: number;
  workflowStatus: FilingStatus;
  isProvisional: boolean;
  verify: boolean;
  registrationId: string | null;
  registrationNumber: string | null;
  /** Slots, items and figures are read-only (filed, or the month's 3B filed). */
  isLocked: boolean;
  lockedReason: string | null;
  /** The rule's late-fee note (Verify rules carry a caution). */
  lateFeeNote: string | null;
  /**
   * Indicative late fee (and GST interest) — a hint, never posted. GST: while
   * past due and unfiled. ROC: ₹100/day forms and normal-fee slabs, against the
   * filing date once lodged so it can be compared with the fee paid.
   */
  lateCharges: LateChargeEstimate | null;
  /** Not applicable: the reason recorded. */
  notApplicableReason: string | null;
  /**
   * CHG-1 while unfiled (roc-mca P2-3): due 30 days from the charge, then a
   * further 60 days with the additional fee, then beyond the window.
   */
  chargeWindow?: {
    status: 'on_time' | 'fee_window' | 'beyond_window';
    feeWindowEnds: string;
    day: number;
  } | null;
  /** A government extension in force: statutoryDueDate is the revised date. */
  extension?: { reference: string; originalDueDate: string; notes: string | null } | null;
  /**
   * AOC-4 when the firm is also the statutory auditor (roc-mca §5.3): the audit
   * report date from the Statutory Audit file for the same entity and FY (null
   * while unsigned). Read-only; it never blocks. Null when there is no such
   * audit (or it is not visible to you).
   */
  statutoryAudit?: { engagementId: string; reportDate: string | null } | null;
}

/**
 * The client dependency code for the director's DSC (roc-mca Decision 5): it
 * has no upload slot; the item shows Awaiting data until it is received.
 */
export const DSC_REQUEST_CODE = 'DSC';

/** An open client request on the filing (a slot's, or one with no slot such as the DSC). */
export interface WorkspaceClientRequest {
  dependencyId: string;
  /** The slot it fills, or DSC_REQUEST_CODE; null for a free-text request. */
  slotCode: string | null;
  requestedInfo: string;
  requestedAt: string;
  escalationDate: string | null;
}

export interface WorkspaceTask {
  id: string;
  title: string;
  status: string;
  assigneeId: string | null;
  assigneeName: string | null;
  reviewerId: string | null;
  reviewerName: string | null;
  reviewStartedAt?: string | null;
  version: number;
  /** Everyone's time on the filing's task so far (task clock and logged rows). */
  timeSeconds?: number;
}

export interface InstanceWorkspace {
  instance: WorkspaceInstance;
  task: WorkspaceTask | null;
  checklist: ChecklistItem[];
  /**
   * Documents filed per slot before change list 8 (and data the client sent
   * against a monthly request): shown read-only as "Earlier documents".
   */
  slots: WorkspaceSlot[];
  /** Change list 8: the one document per filing. */
  filingDocument: FilingDocumentBox;
  figureSchema: FigureField[];
  figures: Record<string, string | number | null>;
  figuresVersion: number;
  /** Figures must be entered to lodge (GSTR-3B, PMT-06, CMP-08). */
  figuresRequiredToLodge: boolean;
  filing: FilingRecordView | null;
  filingHistory: FilingRecordView[];
  corrections: FilingCorrectionView[];
  warnings: CrossCheckWarning[];
  /** Open client requests (roc-mca §10: MGT-8, MR-3, the director's DSC …). */
  clientRequests?: WorkspaceClientRequest[];
  /** certify: tick a partner's line (CERT, with the UDIN). */
  can: {
    lodge: boolean;
    undo: boolean;
    waive: boolean;
    edit: boolean;
    certify: boolean;
    /** Add the acknowledgement or reference a lodge was recorded without. */
    complete: boolean;
  };
}

/** One filing in the stream tree. */
export interface TreeItem {
  instanceId: string;
  ruleCode: string;
  label: string;
  section: PeriodSection | null;
  dueDate: string;
  workflowStatus: FilingStatus;
  filedOn: string | null;
  isLate: boolean;
  isOverdue: boolean;
  isProvisional: boolean;
  verify: boolean;
  /** Checklist progress, e.g. 3 of 8 required items done. */
  requiredDone: number;
  requiredTotal: number;
  /** WF-203: its open task is mine to prepare or review (the stream tab opens on its period). */
  mine: boolean;
  /** Taken off the portal by "Remove this month" / Start fresh (Restore brings it back). */
  removed?: boolean;
  /** ROC: a director's DSC lapses before the due date ("DSC of A Kumar expires 12 Nov 2026"). */
  dscWarning?: string | null;
  /** Filed, but the acknowledgement or the reference number is still to be added. */
  ackMissing?: boolean;
  referenceMissing?: boolean;
}

export interface TreePeriod {
  periodKey: string;
  label: string;
  /** For QRMP: the quarter a month belongs to (Q1 …), else null. */
  quarter: string | null;
  sections: Partial<Record<PeriodSection, TreeItem[]>>;
  /** Items with no section (TDS / IT / ROC). */
  items: TreeItem[];
  nextAction: string | null;
}

export interface TreeRegistration {
  id: string;
  number: string;
  type: string;
  stateCode: string | null;
  label: string;
  gstScheme: string | null;
  qrmpCategory: string | null;
}

export interface StreamTree {
  stream: Stream;
  registrations: TreeRegistration[];
  registrationId: string | null;
  /** Filings here wait on a registration the client has not given yet (no GSTIN). */
  registrationPending: boolean;
  financialYears: string[];
  financialYear: string | null;
  annual: TreeItem[];
  periods: TreePeriod[];
}

/**
 * Staff Workflow WF-303 — last period beside this one: the same return for the
 * client's previous period (same rule, registration and section), read-only.
 */
export interface LastPeriodView {
  /** Null for the first period, or when the previous one is not visible to you. */
  previous: {
    instanceId: string;
    engagementId: string;
    formLabel: string | null;
    ruleName: string;
    financialYear: string | null;
    periodKey: string | null;
    /** "Sep 2026", "Q2", "FY 2025-26" … */
    periodLabel: string;
    statutoryDueDate: string;
    workflowStatus: FilingStatus;
    /** The filed reference (the latest lodge not undone). */
    filing: {
      referenceKind: FilingReferenceKind;
      referenceNo: string | null;
      filedOn: string;
      filedByName: string | null;
      isNil: boolean;
      ackDocumentId: string | null;
    } | null;
    checklist: {
      itemCode: string;
      label: string;
      status: ChecklistItemStatus;
      doneNote: string | null;
      naReason: string | null;
      doneByName: string | null;
      doneAt: string | null;
    }[];
    /** Uploads by slot, in checklist order; slots with none are left out. */
    slots: { slotCode: string; label: string; documents: SlotDocument[] }[];
    /** The review points given each time the filing's task was returned. */
    reviewPoints: { at: string; byName: string | null; note: string }[];
  } | null;
}

/**
 * Removing old filings from the portal: a period ("Remove this month") or,
 * firm-wide, every overdue filing for a period that ended before a date
 * ("Start fresh"). Nothing is deleted — open filings are waived (shown Not
 * applicable), their open tasks cancelled and their open client requests
 * waived; a removed period can be restored.
 */
export interface FilingCleanupResult {
  filings: number;
  tasks: number;
  requests: number;
  /** Start fresh only: true when nothing was changed (a preview). */
  dryRun?: boolean;
  /** Start fresh only: the first day kept; periods ending before it went. */
  from?: string;
}
