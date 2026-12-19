import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  RELAXED_FIRM_CHECKS,
  STRICT_FIRM_CHECKS,
  type FirmChecks,
  type InstanceWorkspace as Workspace,
} from '@hsdg/contracts';
import { InstanceWorkspace } from '../instance-workspace';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  downloadFile: jest.fn(),
  ApiError: class ApiError extends Error {},
}));
jest.mock('@/lib/toast', () => ({ useToast: () => jest.fn() }));
jest.mock('@/lib/auth', () => ({
  useAuth: () => ({ principal: { employeeId: 'me', roles: [], permissions: [] } }),
}));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/x',
  useSearchParams: () => new URLSearchParams(),
}));

const base = {
  instance: {
    id: 'sep',
    engagementId: 'e1',
    ruleCode: 'GST_GSTR3B',
    ruleName: 'GSTR-3B',
    formLabel: 'GSTR-3B',
    stream: 'gst',
    section: 'summary',
    financialYear: '2026-27',
    periodKey: '2026-09',
    periodStart: '2026-09-01',
    periodEnd: '2026-09-30',
    statutoryDueDate: '2026-10-20',
    internalDate: '2026-10-18',
    daysLeft: 5,
    workflowStatus: 'in_preparation',
    isProvisional: false,
    verify: false,
    registrationId: 'r1',
    registrationNumber: '19AAACB1234C1Z5',
    isLocked: false,
    lockedReason: null,
    lateFeeNote: null,
    lateCharges: null,
    notApplicableReason: null,
  },
  task: null,
  checklist: [
    {
      id: 'it1',
      itemCode: 'CLIENT_APPROVAL',
      label: 'Client approval',
      slotCode: null,
      required: true,
      sequence: 1,
      autoTick: null,
      tickedBy: null,
      note: null,
      status: 'open',
      doneByName: null,
      doneAt: null,
      doneNote: null,
      naReason: null,
      documentId: null,
      clientDependencyId: null,
      version: 2,
      carriesOver: false,
      carried: null,
    },
  ],
  slots: [{ slotCode: 'ACK_3B', label: 'Acknowledgement', documents: [] }],
  filingDocument: {
    current: null,
    earlier: [],
    openRequest: null,
    canUpload: true,
    canRequest: true,
  },
  figureSchema: [],
  figures: {},
  figuresVersion: 1,
  figuresRequiredToLodge: false,
  filing: null,
  filingHistory: [],
  corrections: [],
  warnings: [],
  clientRequests: [],
  can: { lodge: true, undo: false, waive: true, edit: true, certify: false, complete: false },
} as unknown as Workspace;

const filed = {
  ...base,
  instance: { ...base.instance, workflowStatus: 'filed', isLocked: true },
  filing: {
    id: 'f1',
    referenceKind: 'arn',
    referenceNo: null,
    filedOn: '2026-10-11',
    filedByName: 'Senior Y',
    isNil: false,
    isLate: false,
    ackDocumentId: null,
    recordedAt: '2026-10-11T05:00:00Z',
    remarks: null,
    lateFeePaid: null,
    interestPaid: null,
    normalFeePaid: null,
  },
  warnings: [
    { code: 'ack_missing', message: 'Filed — the acknowledgement is still to be added.' },
    { code: 'reference_missing', message: 'Filed — the reference number is still to be added.' },
  ],
  filingDocument: {
    current: null,
    earlier: [],
    openRequest: null,
    canUpload: true,
    canRequest: false,
  },
  can: { lodge: false, undo: true, waive: false, edit: false, certify: false, complete: true },
} as unknown as Workspace;

function serve(ws: Workspace, checks: FirmChecks): void {
  apiFetch.mockImplementation((url: string) =>
    Promise.resolve(
      url === '/workflow-settings'
        ? { checks, checksEditable: false }
        : url.endsWith('/last-period')
          ? { previous: null }
          : ws,
    ),
  );
}

function wrap(): ReturnType<typeof render> {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <InstanceWorkspace instanceId="sep" ctx={{ me: 'me', isLead: false } as never} />
    </QueryClientProvider>,
  );
}

beforeEach(() => apiFetch.mockReset());

describe("Lodging with the firm's checks off", () => {
  it('marks a filing filed in one step, dated today', async () => {
    serve(base, RELAXED_FIRM_CHECKS);
    wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'Mark filed' }));
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/compliance-instances/sep/lodge', {
        method: 'POST',
        body: { filedOn: today },
      }),
    );
  });

  it('lodges from the form without a reference or acknowledgement', async () => {
    serve(base, RELAXED_FIRM_CHECKS);
    wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'With details…' }));
    const form = screen.getByRole('form', { name: 'Lodge filing' });
    const submit = within(form).getByRole('button', { name: 'Lodge' });
    expect(submit).not.toHaveProperty('disabled', true);
    fireEvent.click(submit);
    await waitFor(() => {
      const call = apiFetch.mock.calls.find(([url]) => url === '/compliance-instances/sep/lodge');
      expect(call).toBeTruthy();
      expect(call![1].body).not.toHaveProperty('referenceNo');
      expect(call![1].body).not.toHaveProperty('ackDocumentId');
    });
  });

  it('AU-02: says how late by the filed date and suggests the late fee', async () => {
    serve(base, RELAXED_FIRM_CHECKS);
    wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'With details…' }));
    const form = screen.getByRole('form', { name: 'Lodge filing' });
    fireEvent.change(within(form).getByLabelText(/Filed on/), { target: { value: '2026-10-25' } });
    expect(within(form).getByLabelText('Filed late')).toHaveTextContent(
      /Filed 5 days late .*not today.s\. Indicative late fee ₹250/,
    );
    expect(within(form).getByLabelText(/Late fee paid/)).toHaveAttribute('placeholder', '250');
    fireEvent.change(within(form).getByLabelText(/Filed on/), { target: { value: '2026-10-19' } });
    expect(within(form).queryByLabelText('Filed late')).toBeNull();
    expect(within(form).getByText('On time.')).toBeInTheDocument();
  });

  it('keeps the full form, reference and acknowledgement while the checks are on', async () => {
    serve(base, STRICT_FIRM_CHECKS);
    wrap();
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith('/workflow-settings'));
    fireEvent.click(await screen.findByRole('button', { name: 'Lodge filing' }));
    expect(screen.queryByRole('button', { name: 'Mark filed' })).toBeNull();
    const form = screen.getByRole('form', { name: 'Lodge filing' });
    expect(within(form).getByRole('button', { name: 'Lodge' })).toHaveProperty('disabled', true);
  });

  it('takes a step as Not applicable without a reason', async () => {
    serve(base, RELAXED_FIRM_CHECKS);
    wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'N/A' }));
    fireEvent.click(screen.getByRole('button', { name: 'Not applicable' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/compliance-instances/sep/items/it1', {
        method: 'PATCH',
        body: { status: 'not_applicable', version: 2 },
      }),
    );
  });

  it('asks for what a lodge lacks and fills in the reference', async () => {
    serve(filed, RELAXED_FIRM_CHECKS);
    wrap();
    const panel = await screen.findByRole('generic', { name: 'Complete the lodge' });
    expect(
      within(panel).getByText(
        'Still to add: the filing document (upload it in the box above) and the reference number.',
      ),
    ).toBeTruthy();
    // The filing document box takes the upload after the lodge (it becomes the filing's).
    expect(screen.getByLabelText('Upload filing document')).toBeTruthy();
    const ref = within(panel).getByRole('form', { name: 'Add reference' });
    fireEvent.change(within(ref).getByRole('textbox'), { target: { value: 'aa1909261234567' } });
    fireEvent.click(within(ref).getByRole('button', { name: 'Save reference' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/compliance-instances/sep/lodge', {
        method: 'PATCH',
        body: { referenceNo: 'AA1909261234567', referenceKind: 'arn' },
      }),
    );
  });
});

describe('One document per filing (change list 8)', () => {
  const doc = (
    id: string,
    filename: string,
    at: string,
    by: string | null,
    fromClient = false,
  ) => ({
    id,
    title: filename,
    filename,
    uploadedAt: at,
    uploadedByName: by,
    fromClient,
  });
  const withDoc = {
    ...base,
    filingDocument: {
      current: doc('d2', 'gstr3b-sep-v2.pdf', '2026-10-12T05:00:00Z', 'Senior Y'),
      earlier: [doc('d1', 'gstr3b-sep.pdf', '2026-10-10T05:00:00Z', null, true)],
      openRequest: null,
      canUpload: true,
      canRequest: true,
    },
  } as unknown as Workspace;

  it('shows the one document, its earlier versions, and replaces it', async () => {
    serve(withDoc, RELAXED_FIRM_CHECKS);
    wrap();
    const box = await screen.findByRole('region', { name: 'Filing document' });
    expect(within(box).getByText('gstr3b-sep-v2.pdf')).toBeTruthy();
    expect(within(box).getByText('Earlier versions (1)')).toBeTruthy();
    expect(within(box).getAllByText(/from client/).length).toBeGreaterThan(0);
    expect(within(box).getByRole('button', { name: 'Replace' })).toBeTruthy();
    const file = new File(['%PDF'], 'gstr3b-sep-v3.pdf', { type: 'application/pdf' });
    fireEvent.change(within(box).getByLabelText('Upload filing document'), {
      target: { files: [file] },
    });
    await waitFor(() => {
      const call = apiFetch.mock.calls.find(
        ([url]) => url === '/compliance-instances/sep/filing-document',
      );
      expect(call).toBeTruthy();
      expect(call![1]).toMatchObject({
        method: 'POST',
        body: { filename: 'gstr3b-sep-v3.pdf', contentType: 'application/pdf' },
      });
    });
  });

  it('refuses a file that is not a PDF, JPG or PNG', async () => {
    serve(base, RELAXED_FIRM_CHECKS);
    wrap();
    const box = await screen.findByRole('region', { name: 'Filing document' });
    const file = new File(['x'], 'sales.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    fireEvent.change(within(box).getByLabelText('Upload filing document'), {
      target: { files: [file] },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(
      apiFetch.mock.calls.some(([url]) => url === '/compliance-instances/sep/filing-document'),
    ).toBe(false);
  });

  it('raises one request to the client for the filing', async () => {
    serve(base, RELAXED_FIRM_CHECKS);
    wrap();
    const box = await screen.findByRole('region', { name: 'Filing document' });
    fireEvent.click(within(box).getByRole('button', { name: 'Request from client' }));
    fireEvent.click(within(box).getByRole('button', { name: 'Create link' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/compliance-instances/sep/filing-document/request', {
        method: 'POST',
        body: {},
      }),
    );
  });

  it('lodges with the filing document once it is in the box', async () => {
    serve(base, STRICT_FIRM_CHECKS);
    const first = wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'Lodge filing' }));
    let form = screen.getByRole('form', { name: 'Lodge filing' });
    expect(
      within(form).getByText('Upload it in the Filing document box above first.'),
    ).toBeTruthy();
    first.unmount();

    serve(withDoc, STRICT_FIRM_CHECKS);
    wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'Lodge filing' }));
    form = screen.getByRole('form', { name: 'Lodge filing' });
    expect(within(form).getByLabelText('Filing document for the lodge').textContent).toBe(
      'gstr3b-sep-v2.pdf',
    );
  });
});
