import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InvoiceGstDefault } from '@hsdg/contracts';
import { QuickInvoiceRow } from '../quick-invoice-row';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  ApiError: class ApiError extends Error {},
}));
jest.mock('@/lib/toast', () => ({ useToast: () => jest.fn() }));
jest.mock('@/lib/feature-flags', () => ({ useFeatureFlags: () => ({ isOn: () => true }) }));

const show = (gst: InvoiceGstDefault | Error): void => {
  apiFetch.mockReset();
  apiFetch.mockImplementation((url: string) => {
    if (url === '/billing/settings') return Promise.resolve({ stateCode: '07' });
    if (url.endsWith('/invoice-services')) {
      return Promise.resolve([
        {
          engagementServiceId: 's1',
          name: 'GST',
          stream: 'gst',
          financialYear: null,
          periodLabel: null,
          schedule: null,
        },
      ]);
    }
    if (url.endsWith('/invoice-gst')) {
      return gst instanceof Error ? Promise.reject(gst) : Promise.resolve(gst);
    }
    return Promise.resolve({
      invoice: { id: 'i1', invoiceNumber: null },
      issued: false,
      notIssuedReason: null,
    });
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <QuickInvoiceRow engagementId="g1" onCreated={() => undefined} />
    </QueryClientProvider>,
  );
};

const make = (): HTMLElement => screen.getByRole('button', { name: /Make invoice/ });
const sent = (): unknown =>
  apiFetch.mock.calls.find((c) => String(c[0]).endsWith('/invoices/quick'))?.[1]?.body;

it('opens on CGST 9% + SGST 9% for a Delhi client and lets the client decide', async () => {
  show({ firmState: '07', placeOfSupplyState: '07', from: 'gstin' });
  const type = await screen.findByRole('combobox', { name: 'GST type' });
  expect(type).toHaveDisplayValue('CGST 9% + SGST 9%');
  await userEvent.type(screen.getByLabelText('Amount before GST'), '2000');
  expect(
    screen.getByText('₹2,000.00 + CGST 9% ₹180.00 + SGST 9% ₹180.00 = ₹2,360.00'),
  ).toBeInTheDocument();
  await userEvent.click(make());
  await waitFor(() =>
    expect(sent()).toEqual({ engagementServiceId: 's1', amount: '2000', gstRate: 18 }),
  );
});

it('opens on IGST 18% for a client outside Delhi; CGST + SGST can be picked instead', async () => {
  show({ firmState: '07', placeOfSupplyState: '27', from: 'address' });
  const type = await screen.findByRole('combobox', { name: 'GST type' });
  expect(type).toHaveDisplayValue('IGST 18%');
  await userEvent.type(screen.getByLabelText('Amount before GST'), '2000');
  expect(screen.getByText('₹2,000.00 + IGST 18% ₹360.00 = ₹2,360.00')).toBeInTheDocument();
  await userEvent.selectOptions(type, 'CGST 9% + SGST 9%');
  await userEvent.click(make());
  await waitFor(() => expect(sent()).toMatchObject({ placeOfSupplyState: '07' }));
});

it('asks for the state when IGST is picked for a Delhi client', async () => {
  show({ firmState: '07', placeOfSupplyState: '07', from: 'gstin' });
  await userEvent.selectOptions(
    await screen.findByRole('combobox', { name: 'GST type' }),
    'IGST 18%',
  );
  await userEvent.type(screen.getByLabelText('Amount before GST'), '2000');
  expect(make()).toBeDisabled();
  const state = screen.getByRole('combobox', { name: 'Client’s state' });
  expect(screen.queryByRole('option', { name: 'Delhi (07)' })).toBeNull();
  await userEvent.selectOptions(state, '06');
  await userEvent.click(make());
  await waitFor(() => expect(sent()).toMatchObject({ placeOfSupplyState: '06' }));
});

it('waits for a pick when the client’s state is not known', async () => {
  show({ firmState: '07', placeOfSupplyState: null, from: null });
  const type = await screen.findByRole('combobox', { name: 'GST type' });
  expect(type).toHaveDisplayValue('Pick one…');
  await userEvent.type(screen.getByLabelText('Amount before GST'), '2000');
  expect(make()).toBeDisabled();
  await userEvent.selectOptions(type, 'CGST 9% + SGST 9%');
  expect(make()).toBeEnabled();
});

it('still makes invoices when the default cannot be read', async () => {
  show(new Error('404'));
  await userEvent.type(await screen.findByLabelText('Amount before GST'), '2000');
  await waitFor(() => expect(make()).toBeEnabled());
  expect(screen.queryByTestId('gst-type')).toBeNull();
});
