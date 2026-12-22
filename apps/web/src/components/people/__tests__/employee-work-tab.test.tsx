import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import PersonPage from '@/app/(portal)/people/employees/[id]/page';

let principal: { roles: string[]; employeeId: string; permissions: string[] };
let employee: Record<string, unknown>;
jest.mock('@/lib/api', () => ({
  apiFetch: (path: string) =>
    path.startsWith('/employees/')
      ? Promise.resolve(employee)
      : Promise.resolve({ canMove: false }),
  ApiError: class ApiError extends Error {},
}));
jest.mock('@/lib/auth', () => ({ useAuth: () => ({ principal }) }));
jest.mock('@/lib/toast', () => ({ useToast: () => jest.fn() }));
jest.mock('next/navigation', () => ({
  useParams: () => ({ id: 'k' }),
  usePathname: () => '/people/employees/k',
}));
jest.mock('@/components/people/profile-tab', () => ({ ProfileTab: () => <p>Profile details</p> }));
jest.mock('@/components/people/people-subnav', () => ({ PeopleSubnav: () => null }));
jest.mock('@/components/team-work/person-screen', () => ({
  PersonScreen: (p: { employeeId: string; embedded?: boolean }) => (
    <p>
      Work of {p.employeeId} {p.embedded ? 'embedded' : ''}
    </p>
  ),
}));

const open = async (): Promise<void> => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <PersonPage />
    </QueryClientProvider>,
  );
  await screen.findByText('Profile details');
};

describe('an employee’s Work tab', () => {
  beforeEach(() => {
    principal = { roles: ['admin'], employeeId: 'me', permissions: ['employee.read'] };
    employee = {
      id: 'k',
      fullName: 'Khushi',
      employeeCode: 'E1',
      gradeSlug: 'senior',
      gradeName: 'Senior',
      officeCode: 'HO',
      employmentStatus: 'active',
    };
  });

  it('opens for an administrator', async () => {
    await open();
    fireEvent.click(screen.getByRole('tab', { name: 'Work' }));
    expect(screen.getByText(/Work of k embedded/)).toBeInTheDocument();
  });

  it.each([
    ['HR alone', () => (principal.roles = ['hr'])],
    ['your own page', () => (principal.employeeId = 'k')],
    ['someone who has left', () => (employee.employmentStatus = 'exited')],
  ])('is not there for %s', async (_who, set) => {
    set();
    await open();
    expect(screen.queryByRole('tab', { name: 'Work' })).toBeNull();
  });
});
