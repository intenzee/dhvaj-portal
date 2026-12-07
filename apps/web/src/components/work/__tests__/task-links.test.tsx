import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { MyTask } from '@/lib/types';
import {
  aboutLine,
  chatAboutHref,
  chatPersonOf,
  clientHref,
  givenLine,
  TaskLinks,
  NewBadge,
} from '../task-links';
import { GivenTasks } from '@/components/work-sets/assign-work';
import { splitLinks } from '@/components/chat/chat-links';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
  ApiError: class ApiError extends Error {},
}));
jest.mock('@/lib/toast', () => ({ useToast: () => jest.fn() }));
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/lib/work-href', () => ({
  useWorkHref: () => (t: { engagementId: string }) => `/engagements/${t.engagementId}?tab=work`,
}));

function wrap(ui: ReactNode): ReactNode {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>;
}

const task = (over: Partial<MyTask> = {}): MyTask => ({
  id: 't1',
  engagementId: 'g1',
  title: 'Prepare GSTR-3B',
  status: 'todo',
  priority: 'normal',
  dueDate: '2026-11-20',
  isOverdue: false,
  blockedByOpenCount: 0,
  version: 1,
  engagementCode: 'ENG-001',
  entityName: 'ABC Pvt Ltd',
  entityId: 'c1',
  assignedToId: 'art',
  assignedToName: 'Asha Article',
  givenById: 'mgr',
  givenByName: 'Meera Manager',
  givenAt: '2026-12-05T06:00:00Z',
  isNew: true,
  filing: {
    formLabel: 'GSTR-3B',
    periodLabel: 'Oct 2026',
    registrationNumber: null,
    internalDate: null,
    statutoryDate: null,
  } as MyTask['filing'],
  ...over,
});

beforeEach(() => apiFetch.mockReset());

describe('task links (change list 12)', () => {
  it('names the filing and client, and builds the chat link with the draft', () => {
    expect(aboutLine(task())).toBe('GSTR-3B · Oct 2026 · ABC Pvt Ltd');
    expect(aboutLine(task({ filing: null }))).toBe('Prepare GSTR-3B · ABC Pvt Ltd');
    const href = chatAboutHref(
      'mgr',
      'GSTR-3B · Oct 2026 · ABC Pvt Ltd',
      '/engagements/g1',
      'https://p.x',
    );
    const q = new URLSearchParams(href.split('?')[1]);
    expect(href.startsWith('/chat?')).toBe(true);
    expect(q.get('to')).toBe('mgr');
    expect(q.get('draft')).toBe(
      'About: GSTR-3B · Oct 2026 · ABC Pvt Ltd\nhttps://p.x/engagements/g1',
    );
    expect(clientHref('c1')).toBe('/entities/c1');
  });

  it('chats with the giver on my own task, the holder on anyone else’s', () => {
    expect(chatPersonOf(task(), 'art')).toEqual({ id: 'mgr', name: 'Meera Manager' });
    expect(chatPersonOf(task(), 'mgr')).toEqual({ id: 'art', name: 'Asha Article' });
    expect(chatPersonOf(task({ givenById: null }), 'art')).toBeNull();
    expect(givenLine(task(), 'to_me')).toMatch(/^Given by Meera Manager · /);
    expect(givenLine(task(), 'by_me')).toMatch(/^Given to Asha Article · /);
  });

  it('shows New only while unopened', () => {
    const { rerender } = render(<NewBadge task={{ isNew: true }} />);
    expect(screen.getByText('New')).toBeInTheDocument();
    rerender(<NewBadge task={{ isNew: false }} />);
    expect(screen.queryByText('New')).toBeNull();
  });

  it('links the engagement, the client and the chat, and opening marks it seen', async () => {
    apiFetch.mockResolvedValue(undefined);
    const onOpened = jest.fn();
    render(
      wrap(
        <TaskLinks
          task={task()}
          href="/engagements/g1?tab=compliance"
          person={{ id: 'mgr', name: 'Meera Manager' }}
          onOpened={onOpened}
        />,
      ),
    );
    expect(screen.getByRole('link', { name: 'Engagement ENG-001' })).toHaveAttribute(
      'href',
      '/engagements/g1?tab=compliance',
    );
    expect(screen.getByRole('link', { name: 'Client ABC Pvt Ltd' })).toHaveAttribute(
      'href',
      '/entities/c1',
    );
    const chat = screen.getByRole('link', { name: /Chat with Meera Manager/ });
    expect(chat.getAttribute('href')).toContain('/chat?to=mgr&draft=');
    fireEvent.click(screen.getByRole('link', { name: 'Client ABC Pvt Ltd' }));
    expect(onOpened).toHaveBeenCalled();
  });

  it('lists single tasks on Given to me, the chat going to the giver', async () => {
    apiFetch.mockResolvedValue(undefined);
    render(wrap(<GivenTasks tasks={[task()]} side="to_me" />));
    expect(screen.getByText('Single tasks')).toBeInTheDocument();
    expect(screen.getByText(/Given by Meera Manager/)).toBeInTheDocument();
    expect(screen.getByText('New')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Chat with Meera Manager/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Prepare GSTR-3B' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith('/work/tasks/t1/opened', { method: 'POST' }),
    );
  });

  it('on Given by me, the chat goes to the holder', () => {
    render(wrap(<GivenTasks tasks={[task({ isNew: false })]} side="by_me" />));
    expect(screen.getByText(/Given to Asha Article/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Chat with Asha Article/ })).toBeInTheDocument();
    expect(screen.queryByText('New')).toBeNull();
  });
});

describe('chat message links', () => {
  it('opens portal links in place and others in a new tab', () => {
    const parts = splitLinks(
      'About: GSTR-3B\nhttps://portal.x/engagements/g1?tab=work. See https://gst.gov.in/x',
      'https://portal.x',
    );
    expect(parts).toEqual([
      { kind: 'text', text: 'About: GSTR-3B\n' },
      {
        kind: 'link',
        text: 'https://portal.x/engagements/g1?tab=work',
        href: '/engagements/g1?tab=work',
        internal: true,
      },
      { kind: 'text', text: '. See ' },
      { kind: 'link', text: 'https://gst.gov.in/x', href: 'https://gst.gov.in/x', internal: false },
    ]);
    expect(splitLinks('no links here', 'https://portal.x')).toEqual([
      { kind: 'text', text: 'no links here' },
    ]);
  });
});
