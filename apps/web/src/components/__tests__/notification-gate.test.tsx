import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from '@/lib/auth';
import { NotificationGate } from '../notification-gate';

const pushState = jest.fn();
jest.mock('@/lib/push', () => ({
  pushState: () => pushState(),
  syncPush: jest.fn(),
  stopPush: jest.fn(),
  needsHomeScreen: () => false,
}));
jest.mock('@/lib/entra', () => ({
  entraSignIn: jest.fn(),
  entraSignOut: jest.fn(),
  isEntraConfigured: false,
}));
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  apiFetch: (path: string) =>
    Promise.resolve(
      path === '/auth/me'
        ? { principal: { permissions: [], roles: [], authMethod: 'password' } }
        : { accessToken: 'test-token' },
    ),
}));

function SignIn(): JSX.Element {
  const { loginWithPassword } = useAuth();
  return <button onClick={() => void loginWithPassword('a@b.test', 'x')}>Sign in</button>;
}

const title = 'Turn on notifications';

beforeEach(() => {
  window.localStorage.clear();
  pushState.mockReset().mockResolvedValue('blocked');
});

describe('NotificationGate', () => {
  it('hides on "Remind me later", through focus and a reload', async () => {
    const first = render(<NotificationGate />);
    expect(await screen.findByRole('dialog', { name: title })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remind me later' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(pushState).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    first.unmount();

    render(<NotificationGate />);
    await waitFor(() => expect(pushState).toHaveBeenCalledTimes(3));
    await act(async () => undefined);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('comes back at the next sign-in', async () => {
    const first = render(<NotificationGate />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remind me later' }));
    first.unmount();

    const auth = render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider>
          <SignIn />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    });
    auth.unmount();

    render(<NotificationGate />);
    expect(await screen.findByRole('dialog', { name: title })).toBeInTheDocument();
  });

  it('offers it when the browser has not been asked too, and stays away once alerts are on', async () => {
    pushState.mockResolvedValue('ask');
    const asked = render(<NotificationGate />);
    expect(await screen.findByRole('button', { name: 'Enable notifications' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remind me later' })).toBeInTheDocument();
    asked.unmount();

    pushState.mockReset().mockResolvedValue('on');
    render(<NotificationGate />);
    await waitFor(() => expect(pushState).toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
