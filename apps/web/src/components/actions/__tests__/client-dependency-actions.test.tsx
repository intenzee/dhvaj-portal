import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PERMISSION } from '@hsdg/contracts';
import type { MyClientDependency } from '@/lib/types';
import { ClientDependencyActions } from '../client-dependency-actions';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  ApiError: class ApiError extends Error {},
}));
const toast = jest.fn();
jest.mock('@/lib/toast', () => ({ useToast: () => toast }));
let permissions: string[] = [];
jest.mock('@/lib/auth', () => ({ useAuth: () => ({ principal: { permissions } }) }));

const dep = (over: Partial<MyClientDependency> = {}): MyClientDependency => ({
  id: 'd1',
  engagementId: 'g1',
  requestedInfo: 'Sales register — GSTR-1 Oct 2026',
  responsibleId: 'mp',
  responsibleName: 'Meera Pillai',
  status: 'pending',
  escalationDate: null,
  isOverdue: false,
  isOpen: true,
  version: 4,
  engagementCode: 'CR/00001',
  entityName: 'Bharat Traders',
  ...over,
});

const show = (d: MyClientDependency): void => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ClientDependencyActions dep={d} />
    </QueryClientProvider>,
  );
};

beforeEach(() => {
  apiFetch.mockReset();
  toast.mockReset();
  permissions = [PERMISSION.engagementManage];
});

it('hands a follow-up to someone else on the engagement', async () => {
  apiFetch.mockImplementation((url: string) =>
    Promise.resolve(
      url === '/engagements/g1'
        ? {
            engagementPartnerId: 'mp',
            engagementPartnerName: 'Meera Pillai',
            engagementManagerId: 'mgr',
            engagementManagerName: 'Anil Rao',
            team: [{ id: 't1', employeeId: 'art', employeeName: 'Ravi Kumar' }],
          }
        : {},
    ),
  );
  show(dep());
  expect(screen.getByText('Chased by Meera Pillai')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Hand over' }));

  const picker = await screen.findByRole('combobox');
  await screen.findByRole('option', { name: 'Ravi Kumar' });
  // The person who has it now is not offered.
  expect(screen.queryByRole('option', { name: /Meera Pillai/ })).toBeNull();
  await userEvent.selectOptions(picker, 'mgr');
  await userEvent.click(screen.getAllByRole('button', { name: 'Hand over' }).at(-1)!);

  await waitFor(() =>
    expect(apiFetch).toHaveBeenCalledWith('/engagements/g1/client-dependencies/d1', {
      method: 'PATCH',
      body: { responsibleEmployeeId: 'mgr', version: 4 },
    }),
  );
  expect(toast).toHaveBeenCalledWith('Follow-up handed over.');
});

it('shows who chases it, without a hand-over button, to someone who cannot manage engagements', () => {
  permissions = [];
  show(dep());
  expect(screen.getByText('Chased by Meera Pillai')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Hand over' })).toBeNull();
});

it('says when nobody is chasing it', () => {
  show(dep({ responsibleId: null, responsibleName: null }));
  expect(screen.getByText('Nobody is chasing it')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Give to…' })).toBeInTheDocument();
});
