import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { COLLECT_EVERY_MS, SignInByApproval } from '../sign-in-by-approval';
import { SignInRequests } from '../sign-in-requests';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      message: string,
    ) {
      super(message);
    }
  }
  return { apiFetch: (...a: unknown[]) => apiFetch(...a), ApiError };
});
const { ApiError } = jest.requireMock('@/lib/api') as {
  ApiError: new (status: number, message: string) => Error;
};
const loginWithApproval = jest.fn().mockResolvedValue(undefined);
let permissions: string[] = ['user.manage'];
jest.mock('@/lib/auth', () => ({
  useAuth: () => ({
    loginWithApproval,
    principal: { userId: 'me', permissions, roles: ['admin'] },
  }),
}));
const toast = jest.fn();
jest.mock('@/lib/toast', () => ({ useToast: () => toast }));

const NOW = new Date('2026-12-22T10:00:00Z');
const started = {
  id: 'r1',
  secret: 's3cret',
  code: '482913',
  expiresAt: '2026-12-22T10:10:00Z',
};

beforeEach(() => {
  apiFetch.mockReset();
  loginWithApproval.mockClear();
  toast.mockClear();
  permissions = ['user.manage'];
});

describe('asking to be signed in', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => jest.useRealTimers());

  const onSignedIn = jest.fn();
  const ask = async (): Promise<void> => {
    onSignedIn.mockClear();
    render(<SignInByApproval email="tester@dhvaj.in" onSignedIn={onSignedIn} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask an administrator to sign me in' }));
    await act(async () => undefined);
  };
  const tick = (): Promise<void> =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(COLLECT_EVERY_MS);
    });

  it('shows the code, waits, and signs in once approved', async () => {
    let answer: unknown = { status: 'pending', session: null };
    apiFetch.mockImplementation((path: string) =>
      Promise.resolve(path === '/auth/sign-in-requests' ? started : answer),
    );
    await ask();
    expect(apiFetch).toHaveBeenCalledWith('/auth/sign-in-requests', {
      method: 'POST',
      body: { email: 'tester@dhvaj.in' },
      anonymous: true,
    });
    expect(screen.getByText('482913')).toBeInTheDocument();
    await tick();
    expect(apiFetch).toHaveBeenLastCalledWith('/auth/sign-in-requests/r1/collect', {
      method: 'POST',
      body: { secret: 's3cret' },
      anonymous: true,
    });
    expect(loginWithApproval).not.toHaveBeenCalled();

    answer = { status: 'used', session: { accessToken: 'tok', tokenType: 'Bearer', expiresIn: 9 } };
    await tick();
    expect(loginWithApproval).toHaveBeenCalledWith('tok');
    expect(onSignedIn).toHaveBeenCalledTimes(1);
    const calls = apiFetch.mock.calls.length;
    await tick();
    expect(apiFetch.mock.calls).toHaveLength(calls);
  });

  it('says so when refused, and keeps waiting through a network blip', async () => {
    let answer: () => Promise<unknown> = () => Promise.reject(new Error('offline'));
    apiFetch.mockImplementation((path: string) =>
      path === '/auth/sign-in-requests' ? Promise.resolve(started) : answer(),
    );
    await ask();
    await tick();
    expect(screen.getByText('482913')).toBeInTheDocument();
    answer = () => Promise.resolve({ status: 'denied', session: null });
    await tick();
    expect(screen.getByRole('alert')).toHaveTextContent('did not approve');
    expect(screen.queryByText('482913')).toBeNull();
    expect(loginWithApproval).not.toHaveBeenCalled();
  });

  it('stops after ten minutes, and needs an email first', async () => {
    apiFetch.mockImplementation((path: string) =>
      Promise.resolve(
        path === '/auth/sign-in-requests' ? started : { status: 'pending', session: null },
      ),
    );
    await ask();
    jest.setSystemTime(new Date('2026-12-22T10:10:01Z'));
    await tick();
    expect(screen.getByRole('alert')).toHaveTextContent('Nobody approved it in time');
  });

  it('needs an email first', () => {
    render(<SignInByApproval email="" onSignedIn={onSignedIn} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask an administrator to sign me in' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Type your email above first');
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('an administrator answering', () => {
  const pending = (over: object = {}) => ({
    id: 'r1',
    userId: 'u1',
    displayName: 'tester',
    email: 'tester@dhvaj.in',
    requestedAt: NOW.toISOString(),
    expiresAt: started.expiresAt,
    device: 'Chrome on Mac',
    ip: '10.0.0.1',
    ...over,
  });
  const show = (): void => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <SignInRequests />
      </QueryClientProvider>,
    );
  };

  it('approves with the code from the person’s screen', async () => {
    apiFetch.mockImplementation((path: string) =>
      Promise.resolve(path === '/auth/sign-in-requests' ? [pending()] : undefined),
    );
    show();
    expect(await screen.findByText('tester wants to sign in')).toBeInTheDocument();
    const approve = screen.getByRole('button', { name: 'Approve' });
    expect(approve).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Code on their screen'), {
      target: { value: '482 913' },
    });
    fireEvent.click(approve);
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/auth/sign-in-requests/r1/approve', {
        method: 'POST',
        body: { code: '482913' },
      }),
    );
    await waitFor(() => expect(toast).toHaveBeenCalledWith('tester is signed in.'));
  });

  it('refuses without a code, and shows why a code was not taken', async () => {
    apiFetch.mockImplementation((path: string) =>
      path === '/auth/sign-in-requests'
        ? Promise.resolve([pending()])
        : path.endsWith('/approve')
          ? Promise.reject(new ApiError(400, 'That code is not right.'))
          : Promise.resolve(undefined),
    );
    show();
    fireEvent.change(await screen.findByLabelText('Code on their screen'), {
      target: { value: '000000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('That code is not right.', 'error'));
    fireEvent.click(screen.getByRole('button', { name: 'Refuse' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/auth/sign-in-requests/r1/deny', { method: 'POST' }),
    );
  });

  it('is not shown for your own request, nor asked for by anyone else', async () => {
    apiFetch.mockResolvedValue([pending({ userId: 'me' })]);
    show();
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/wants to sign in/)).toBeNull();

    apiFetch.mockClear();
    permissions = [];
    show();
    await act(async () => undefined);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
