import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ApiError } from '@/lib/api';
import ClientUploadPage from '../[token]/page';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  ...jest.requireActual('@/lib/api'),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));
jest.mock('next/navigation', () => ({ useParams: () => ({ token: 'tok' }) }));

const MB = 1024 * 1024;
const info = (uploadsRemaining: number | null = 20) => ({
  valid: true,
  requestedInfo: 'Bank statements',
  outstandingItems: null,
  entityName: 'Acme Pvt Ltd',
  engagementCode: 'CR/1',
  expiresAt: '2027-01-04T13:54:33.000Z',
  uploadsRemaining,
  maxFileBytes: 10 * MB,
});
const file = (name: string, size = 10): File => {
  const f = new File(['x'], name, { type: 'application/pdf' });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

/** Serves the link, counting down; `refuse` answers a send with an error by file name. */
function serve(left: number, refuse: (name: string) => Error | null = () => null): string[] {
  const sent: string[] = [];
  apiFetch.mockImplementation(
    async (_url: string, opts?: { method?: string; body?: { filename: string } }) => {
      if (opts?.method !== 'POST') return info(left - sent.length);
      const err = refuse(opts.body!.filename);
      if (err) throw err;
      sent.push(opts.body!.filename);
      return { ok: true };
    },
  );
  return sent;
}

async function choose(...files: File[]): Promise<void> {
  fireEvent.change(await screen.findByLabelText('Choose files'), { target: { files } });
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('client upload page', () => {
  beforeEach(() => apiFetch.mockReset());

  it('sends the good file once and names the one that is too big', async () => {
    const sent = serve(20);
    render(<ClientUploadPage />);
    await choose(file('good.pdf'), file('big.pdf', 10 * MB + 1));
    expect(screen.getByText('Up to 10 MB each.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Too big to upload: big.pdf');

    press('Upload 1 file');
    expect(await screen.findByText('Uploaded 1 file. Thank you.')).toBeInTheDocument();
    expect(sent).toEqual(['good.pdf']);
    expect(screen.getByText(/19 uploads left/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('big.pdf');
    // Nothing is left to send, so pressing again cannot send good.pdf twice.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upload' })).toBeDisabled());
  });

  it('a refused file does not hold up the others, and only it is tried again', async () => {
    let refusing = true;
    const sent = serve(20, (n) =>
      refusing && n === 'b.pdf' ? new ApiError(400, 'That file is empty.') : null,
    );
    render(<ClientUploadPage />);
    await choose(file('a.pdf'), file('b.pdf'), file('c.pdf'));
    press('Upload 3 files');
    expect(await screen.findByText('Uploaded 2 files. Thank you.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'b.pdf was not uploaded. That file is empty.',
    );
    await screen.findByRole('button', { name: 'Upload 1 file' });
    refusing = false;
    press('Upload 1 file');
    await waitFor(() => expect(sent).toEqual(['a.pdf', 'c.pdf', 'b.pdf']));
    expect(await screen.findByText('Uploaded 1 file. Thank you.')).toBeInTheDocument();
  });

  it('stops when the connection drops and keeps what was not sent', async () => {
    const sent = serve(20, (n) => (n === 'b.pdf' ? new TypeError('Failed to fetch') : null));
    render(<ClientUploadPage />);
    await choose(file('a.pdf'), file('b.pdf'), file('c.pdf'));
    press('Upload 3 files');
    expect(await screen.findByText('Still to upload: b.pdf, c.pdf')).toBeInTheDocument();
    expect(sent).toEqual(['a.pdf']);
    expect(screen.getByRole('alert')).toHaveTextContent('check your connection');
  });

  it('closes the form once the link has no uploads left, still thanking them', async () => {
    serve(1);
    render(<ClientUploadPage />);
    await choose(file('a.pdf'), file('b.pdf'));
    expect(screen.getByRole('alert')).toHaveTextContent('can take only 1 more file');
    expect(screen.getByRole('button', { name: 'Upload 2 files' })).toBeDisabled();
    await choose(file('a.pdf'));
    press('Upload 1 file');
    expect(await screen.findByText(/This link has no uploads left/)).toBeInTheDocument();
    expect(screen.getByText('Uploaded 1 file. Thank you.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Choose files')).toBeNull();
  });

  it('takes the thanks away when the next file is chosen', async () => {
    serve(20);
    render(<ClientUploadPage />);
    await choose(file('a.pdf'));
    press('Upload 1 file');
    await screen.findByText('Uploaded 1 file. Thank you.');
    await waitFor(() => expect(screen.getByLabelText('Choose files')).toBeEnabled());
    await act(async () => choose(file('b.pdf')));
    expect(screen.queryByText(/Thank you/)).toBeNull();
  });
});
