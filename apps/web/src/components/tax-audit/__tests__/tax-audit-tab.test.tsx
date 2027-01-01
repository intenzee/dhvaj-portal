import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { TaxAuditRow } from '@hsdg/contracts';
import { TaxAuditTab, dueText, yearOf } from '../tax-audit-tab';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  ApiError: class ApiError extends Error {},
}));
jest.mock('@/lib/toast', () => ({ useToast: () => jest.fn() }));

function wrap(ui: ReactNode): ReactNode {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

const row = (over: Partial<TaxAuditRow>): TaxAuditRow => ({
  id: 'a1',
  engagementId: 'g1',
  financialYear: '2026-27',
  revision: 0,
  stage: 'not_started',
  formType: null,
  signingPartnerId: null,
  signingPartnerName: null,
  applicabilityReason: null,
  udin: null,
  signedAt: null,
  uploadedOn: null,
  clientAcceptedOn: null,
  clientRejectedOn: null,
  filedOn: null,
  acknowledgementNo: null,
  instanceId: 'i1',
  filingStatus: 'not_started',
  dueDate: '2027-10-31',
  daysLeft: 12,
  ...over,
});

describe('tax audit helpers', () => {
  it('says how far off the report is', () => {
    expect(dueText({ dueDate: '2027-10-31', daysLeft: 12 })).toBe('31 Oct 2027 · 12 days left');
    expect(dueText({ dueDate: '2027-10-31', daysLeft: -1 })).toBe('31 Oct 2027 · 1 day overdue');
    expect(dueText({ dueDate: '2027-10-31', daysLeft: 0 })).toBe('31 Oct 2027 · due today');
    expect(dueText({ dueDate: '2027-10-31', daysLeft: null })).toBe('31 Oct 2027');
    expect(dueText({ dueDate: null, daysLeft: null })).toBe('—');
  });

  it('names a revised report', () => {
    expect(yearOf({ financialYear: '2025-26', revision: 0 })).toBe('FY 2025-26');
    expect(yearOf({ financialYear: '2025-26', revision: 1 })).toBe('FY 2025-26 · revised 1');
  });
});

describe('TaxAuditTab', () => {
  beforeEach(() => apiFetch.mockReset());

  it('lists every year, the filed one with its UDIN and acknowledgement', async () => {
    apiFetch.mockResolvedValue([
      row({ signingPartnerName: 'Meera Rao', formType: '3CB' }),
      row({
        id: 'a0',
        financialYear: '2025-26',
        stage: 'filed',
        filingStatus: 'filed',
        dueDate: '2026-10-21',
        daysLeft: null,
        udin: '26123456ABCDEF1234',
        clientAcceptedOn: '2026-10-15',
        filedOn: '2026-10-16',
        acknowledgementNo: '987654321',
      }),
    ]);
    render(wrap(<TaxAuditTab engagementId="g1" />));

    expect(await screen.findByText('FY 2026-27')).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/engagements/g1/tax-audits');
    expect(screen.getByText('Not started')).toBeInTheDocument();
    // FY 2026-27 is under the Income-tax Act 2025: one Form 26.
    expect(screen.getByText('Form 26 (tax audit only)')).toBeInTheDocument();
    expect(screen.getByText('Meera Rao')).toBeInTheDocument();
    expect(screen.getByText('Filed')).toBeInTheDocument();
    expect(screen.getByText('26123456ABCDEF1234')).toBeInTheDocument();
    expect(screen.getByText('Accepted 15 Oct 2026')).toBeInTheDocument();
    expect(screen.getByText('Ack 987654321')).toBeInTheDocument();
  });

  it('shows the client’s acceptance over an earlier rejection', async () => {
    apiFetch.mockResolvedValue([
      row({
        stage: 'client_accepted',
        clientRejectedOn: '2026-10-10',
        clientAcceptedOn: '2026-10-15',
      }),
    ]);
    render(wrap(<TaxAuditTab engagementId="g1" />));
    expect(await screen.findByText('Accepted 15 Oct 2026')).toBeInTheDocument();
    expect(screen.queryByText('Rejected 10 Oct 2026')).toBeNull();
  });

  it('says when there is no audit yet', async () => {
    apiFetch.mockResolvedValue([]);
    render(wrap(<TaxAuditTab engagementId="g1" />));
    expect(await screen.findByText(/No tax audit on this engagement yet/)).toBeInTheDocument();
  });

  it('opens the year’s applicability, with the decision already made', async () => {
    apiFetch.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/tax-audits')
          ? [row({ applicabilityReason: 'Decided: speculative turnover counted' })]
          : [
              {
                financialYear: '2026-27',
                inputs: {
                  businessTurnover: 5_000_000,
                  professionReceipts: null,
                  cashWithinFivePercent: false,
                  presumptiveScheme: null,
                  profitBelowPresumptive: false,
                  incomeAboveExemption: true,
                  optedOutOf44AD: false,
                },
                override: { applicable: true, reason: 'speculative turnover counted' },
                decidedByName: 'Meera Rao',
                version: 2,
              },
            ],
      ),
    );
    render(wrap(<TaxAuditTab engagementId="g1" />));
    expect(await screen.findByText('Decided: speculative turnover counted')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Applicability' }));
    expect(await screen.findByText('Last decided by Meera Rao.')).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/engagements/g1/tax-audit-applicability');
    expect(screen.getByLabelText('Business turnover (₹)')).toHaveValue('5000000');
    expect(screen.getByLabelText('Reason')).toHaveValue('speculative turnover counted');
  });

  it('opens the year’s acceptance desk under its row (F-3)', async () => {
    apiFetch.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/tax-audits')
          ? [row({ stage: 'acceptance' })]
          : {
              auditId: 'a1',
              engagementId: 'g1',
              financialYear: '2026-27',
              stage: 'acceptance',
              formType: null,
              signingPartnerId: null,
              signingPartnerName: null,
              independence: { ok: true, findings: [], confirmedAt: null, confirmedByName: null },
              previousAuditor: {
                changed: null,
                name: null,
                letterDocumentId: null,
                letterTitle: null,
              },
              appointmentLetter: null,
              acceptedAt: null,
              acceptedByName: null,
              limit: 60,
              partners: [],
              missing: ['Choose the signing partner.'],
              canEdit: true,
              version: 1,
            },
      ),
    );
    render(wrap(<TaxAuditTab engagementId="g1" />));
    fireEvent.click(await screen.findByRole('button', { name: 'Acceptance' }));
    expect(await screen.findByText('Independence (s.44AB)')).toBeInTheDocument();
    expect(apiFetch).toHaveBeenCalledWith('/engagements/g1/tax-audits/a1/acceptance');
    expect(apiFetch).not.toHaveBeenCalledWith('/engagements/g1/tax-audit-applicability');
  });

  it('offers no acceptance for a year marked not applicable', async () => {
    apiFetch.mockResolvedValue([row({ stage: 'not_applicable' })]);
    render(wrap(<TaxAuditTab engagementId="g1" />));
    expect(await screen.findByRole('button', { name: 'Applicability' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Acceptance' })).toBeNull();
  });
});
