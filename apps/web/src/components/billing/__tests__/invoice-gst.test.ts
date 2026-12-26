import { PERMISSION, type BillingSettings } from '@hsdg/contracts';
import {
  STATE_NOT_PICKED,
  commonRate,
  gstTypeHint,
  gstTypeLabel,
  gstTypeOf,
  invoiceActions,
  invoiceNumberLabel,
  lineRateLabel,
  stateLabel,
  taxRows,
} from '../invoice-gst';
import { isMonthEnd, settingsChanges } from '../billing-settings';

const zero = { cgst: '0.00', sgst: '0.00', igst: '0.00', isReverseCharge: false };

describe('invoiceNumberLabel', () => {
  it('shows the number, or that a draft is numbered at issue', () => {
    expect(invoiceNumberLabel({ invoiceNumber: '202627/11/07' })).toBe('202627/11/07');
    expect(invoiceNumberLabel({ invoiceNumber: null })).toBe('Draft (numbered at issue)');
  });
});

describe('stateLabel', () => {
  it('names a GST state code', () => {
    expect(stateLabel('07')).toBe('Delhi (07)');
    expect(stateLabel('99x')).toBe('99x');
    expect(stateLabel(null)).toBe('—');
  });
});

describe('lineRateLabel', () => {
  it('names the rate only when GST is charged', () => {
    expect(lineRateLabel('18.00')).toBe('18%');
    expect(lineRateLabel('0.00')).toBe('');
    expect(lineRateLabel(null)).toBe('');
  });
});

describe('taxRows', () => {
  it('shows no tax line when none is charged', () => {
    expect(taxRows({ ...zero, taxAmount: '0.00' })).toEqual([]);
  });

  it('keeps the single hand-entered tax on legacy invoices', () => {
    expect(taxRows({ ...zero, taxAmount: '180.00' })).toEqual([{ label: 'Tax', amount: '180.00' }]);
  });

  it('splits CGST and SGST intra-state', () => {
    expect(taxRows({ ...zero, cgst: '90.00', sgst: '90.00', taxAmount: '180.00' })).toEqual([
      { label: 'CGST', amount: '90.00' },
      { label: 'SGST', amount: '90.00' },
    ]);
  });

  it('shows IGST inter-state and marks reverse charge', () => {
    expect(taxRows({ ...zero, igst: '180.00', isReverseCharge: true, taxAmount: '0.00' })).toEqual([
      { label: 'IGST (reverse charge, payable by the client)', amount: '180.00' },
    ]);
  });
});

describe('GST type', () => {
  it('is CGST + SGST in our own state, IGST anywhere else, unknown without a state', () => {
    expect(gstTypeOf('07', '07')).toBe('intra');
    expect(gstTypeOf('07', '27')).toBe('inter');
    expect(gstTypeOf('07', STATE_NOT_PICKED)).toBe('inter');
    expect(gstTypeOf('07', null)).toBeNull();
    expect(gstTypeOf(null, '07')).toBeNull();
  });

  it('halves the rate between CGST and SGST; IGST carries it whole', () => {
    expect(gstTypeLabel('intra', 18)).toBe('CGST 9% + SGST 9%');
    expect(gstTypeLabel('intra', 5)).toBe('CGST 2.5% + SGST 2.5%');
    expect(gstTypeLabel('inter', 18)).toBe('IGST 18%');
    expect(gstTypeLabel('intra', null)).toBe('CGST + SGST');
    expect(gstTypeLabel('inter', null)).toBe('IGST');
  });

  it('names one rate only when every line has it', () => {
    expect(commonRate(['18.00', 18])).toBe(18);
    expect(commonRate(['18', '5'])).toBeNull();
    expect(commonRate([])).toBeNull();
  });

  it('says what decided the type', () => {
    expect(gstTypeHint('', '27', 'gstin')).toContain('Maharashtra (27), from the GSTIN');
    expect(gstTypeHint('', '07', 'address')).toContain('Delhi (07), from the address');
    expect(gstTypeHint('', '07', 'firm')).toContain('our own state');
    expect(gstTypeHint('', null, null)).toContain('pick one');
    expect(gstTypeHint('07', '27', 'gstin')).toContain('Changed by you');
  });
});

describe('invoiceActions', () => {
  const manage = [PERMISSION.billingManage];
  const approve = [PERMISSION.billingManage, PERMISSION.billingApprove];

  it('lets billing.manage issue a draft; anyone may discard one', () => {
    expect(invoiceActions({ status: 'draft' }, manage)).toEqual({
      issue: true,
      voidDraft: true,
      voidIssued: false,
      markPaid: false,
      recordReceipt: false,
      edit: true,
      remove: false,
    });
    expect(invoiceActions({ status: 'draft' }, []).issue).toBe(false);
  });

  it('keeps voiding an issued invoice to billing.approve', () => {
    expect(invoiceActions({ status: 'issued' }, manage).voidIssued).toBe(false);
    expect(invoiceActions({ status: 'issued' }, approve)).toEqual({
      issue: false,
      voidDraft: false,
      voidIssued: true,
      markPaid: true,
      recordReceipt: false,
      edit: true,
      remove: true,
    });
  });

  it('lets anyone who bills edit or delete an issued invoice until something blocks it', () => {
    expect(invoiceActions({ status: 'issued' }, manage)).toMatchObject({ edit: true, remove: true });
    expect(
      invoiceActions({ status: 'issued' }, [PERMISSION.engagementManage]),
    ).toMatchObject({ edit: true, remove: true });
    expect(invoiceActions({ status: 'issued' }, [])).toMatchObject({ edit: false, remove: false });
    const blocked = { status: 'issued' as const, editBlockedReason: 'In a filed GSTR-1.' };
    expect(invoiceActions(blocked, approve)).toMatchObject({ edit: false, remove: false });
    expect(invoiceActions({ status: 'void' }, approve)).toMatchObject({ edit: false, remove: false });
  });

  it('lets a biller delete a discarded draft, never a void invoice that had a number', () => {
    const draft = { status: 'void' as const, invoiceNumber: null, editBlockedReason: 'Void.' };
    expect(invoiceActions(draft, manage)).toMatchObject({ edit: false, remove: true });
    expect(invoiceActions(draft, []).remove).toBe(false);
    expect(invoiceActions({ ...draft, invoiceNumber: '202627/12/01' }, approve).remove).toBe(false);
  });

  it('records a receipt instead of marking paid once receipts are on (PS-202)', () => {
    expect(invoiceActions({ status: 'issued' }, manage, true)).toMatchObject({
      markPaid: false,
      recordReceipt: true,
    });
    expect(invoiceActions({ status: 'partially_paid' }, manage, true).recordReceipt).toBe(true);
    expect(invoiceActions({ status: 'partially_paid' }, approve, true).voidIssued).toBe(false);
    expect(invoiceActions({ status: 'issued' }, [], true).recordReceipt).toBe(false);
  });

  it('offers nothing on a void or paid invoice', () => {
    for (const status of ['void', 'paid'] as const) {
      expect(Object.values(invoiceActions({ status }, approve)).some(Boolean)).toBe(false);
    }
  });
});

describe('settingsChanges', () => {
  const before: BillingSettings = {
    firmName: 'Dhvaj & Co',
    address: null,
    gstin: null,
    stateCode: null,
    sacDefault: '998221',
    invoicePrefix: 'INV',
    invoiceTermsDays: 15,
    invoiceReminderDays: [7, 15, 30],
    autoInvoiceReminders: false,
    tdsMatchTolerance: '1.00',
    billingFrom: null,
    gstFiledThrough: null,
    version: 3,
    updatedAt: '2026-10-16T00:00:00Z',
  };
  const form = {
    gstin: '',
    stateCode: '',
    sacDefault: '998221',
    invoicePrefix: 'INV',
    invoiceTermsDays: '15',
  };

  it('sends only the version when nothing changed', () => {
    expect(settingsChanges(before, form)).toEqual({ version: 3 });
  });

  it('takes the state from the GSTIN and upper-cases the prefix', () => {
    expect(
      settingsChanges(before, {
        ...form,
        gstin: ' 07aaafd1234k1z5 ',
        stateCode: '27',
        invoicePrefix: 'dh',
      }),
    ).toEqual({ version: 3, gstin: '07AAAFD1234K1Z5', stateCode: '07', invoicePrefix: 'DH' });
  });

  it('clears the GSTIN and keeps a hand-picked state', () => {
    const set = { ...before, gstin: '07AAAFD1234K1Z5', stateCode: '07' };
    expect(settingsChanges(set, { ...form, stateCode: '07', invoiceTermsDays: '30' })).toEqual({
      version: 3,
      gstin: null,
      invoiceTermsDays: 30,
    });
  });
});

describe('isMonthEnd (GSTR-1 filed through, PS-205)', () => {
  it('takes the last day of a month, or blank', () => {
    expect(isMonthEnd('2026-09-30')).toBe(true);
    expect(isMonthEnd('2027-02-28')).toBe(true);
    expect(isMonthEnd('2028-02-29')).toBe(true);
    expect(isMonthEnd(null)).toBe(true);
    expect(isMonthEnd('2026-09-29')).toBe(false);
    expect(isMonthEnd('2026-02-30')).toBe(false);
    expect(isMonthEnd('30-09-2026')).toBe(false);
  });
});
