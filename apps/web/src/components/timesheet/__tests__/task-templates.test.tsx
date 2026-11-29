import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  DEFAULT_TIMESHEET_SETTINGS,
  type EngagementBudget,
  type TaskTemplatesView,
  type TimesheetSettingsView,
} from '@hsdg/contracts';
import { TaskTemplatesCard, templateInput } from '../task-templates';
import { EngagementBudgetCard } from '../engagement-budget';

const apiFetch = jest.fn();
jest.mock('@/lib/api', () => ({
  ApiError: class extends Error {},
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));
const toast = jest.fn();
jest.mock('@/lib/toast', () => ({ useToast: () => toast }));

const settings: TimesheetSettingsView = {
  settings: { ...DEFAULT_TIMESHEET_SETTINGS, goLiveOn: '2026-11-01' },
  activities: [
    {
      code: 'fieldwork',
      name: 'Fieldwork',
      billingDefault: 'follow',
      appliesTo: 'engagement',
      sortOrder: 1,
      active: true,
    },
  ],
  canEdit: true,
};

const templates = (canEdit: boolean): TaskTemplatesView => ({
  templates: [
    {
      id: 'tpl-gst',
      serviceId: 'svc-gst',
      serviceName: 'GST returns',
      name: 'GST return month',
      active: true,
      items: [
        { title: 'GSTR-2B reconciliation', activityCode: 'fieldwork', budgetMinutes: 180, dueAfterDays: 9 },
        { title: 'Review and file', activityCode: null, budgetMinutes: 60, dueAfterDays: 19 },
      ],
      totalMinutes: 240,
      updatedAt: '2026-11-29T00:00:00.000Z',
      updatedByName: null,
    },
  ],
  services: [{ id: 'svc-gst', name: 'GST returns', lineName: 'GST' }],
  canEdit,
});

const budget: EngagementBudget = {
  engagementId: 'e1',
  serviceId: 'svc-gst',
  startDate: null,
  budgetMinutes: null,
  approvedMinutes: 0,
  pendingMinutes: 0,
  level: 'none',
  tasks: [
    {
      taskId: 't1',
      title: 'Review and file',
      assigneeName: null,
      status: 'todo',
      dueDate: null,
      activityCode: null,
      budgetMinutes: null,
      approvedMinutes: 0,
      pendingMinutes: 0,
      level: 'none',
    },
  ],
  canEdit: true,
};

function mount(ui: JSX.Element, canEdit = true) {
  apiFetch.mockImplementation((path: string, opts?: { method?: string; body?: unknown }) => {
    if (path === '/timesheet/settings') return Promise.resolve(settings);
    if (path === '/timesheet/task-templates' && !opts) return Promise.resolve(templates(canEdit));
    if (path === '/timesheet/task-templates') return Promise.resolve(templates(canEdit));
    if (path === '/timesheet/budgets/engagements/e1' && !opts) return Promise.resolve(budget);
    if (path.endsWith('/apply-template'))
      return Promise.resolve({
        created: 1,
        skipped: ['Review and file'],
        budget: { ...budget, budgetMinutes: 180 },
      });
    return Promise.resolve([]);
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe('templateInput', () => {
  const d = {
    serviceId: '',
    name: 'Tax audit',
    active: true,
    items: [
      { title: 'Clause check', activityCode: 'fieldwork', hours: '2.5', dueAfterDays: '10' },
      { title: '', activityCode: '', hours: '', dueAfterDays: '' },
    ],
  };
  it('drops blank rows and turns hours into numbers', () => {
    expect(templateInput(null, d)).toEqual({
      input: {
        serviceId: null,
        name: 'Tax audit',
        active: true,
        items: [{ title: 'Clause check', activityCode: 'fieldwork', budgetHours: 2.5, dueAfterDays: 10 }],
      },
    });
  });
  it('says what is wrong', () => {
    expect(templateInput(null, { ...d, name: 'x' })).toEqual({ problem: 'Give the template a name.' });
    expect(
      templateInput('id', { ...d, items: [{ ...d.items[0]!, dueAfterDays: '1.5' }] }),
    ).toEqual({ problem: 'Task 1: due 0–730 days after the start.' });
  });
});

describe('Task templates', () => {
  beforeEach(() => {
    apiFetch.mockReset();
    toast.mockReset();
  });

  it('HR opens a template under itself, adds a task and saves', async () => {
    mount(<TaskTemplatesCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit GST return month' }));
    expect(screen.getByDisplayValue('GSTR-2B reconciliation')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '+ Add a task' }));
    fireEvent.change(screen.getByLabelText('Task 3 title'), { target: { value: 'Pay the tax' } });
    fireEvent.change(screen.getByLabelText('Task 3 hours'), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save template' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(
        '/timesheet/task-templates',
        expect.objectContaining({
          method: 'PUT',
          body: expect.objectContaining({
            id: 'tpl-gst',
            serviceId: 'svc-gst',
            items: expect.arrayContaining([
              { title: 'Pay the tax', activityCode: null, budgetHours: 0.5, dueAfterDays: null },
            ]),
          }),
        }),
      ),
    );
  });

  it('others read the templates but cannot change them', async () => {
    mount(<TaskTemplatesCard />, false);
    fireEvent.click(await screen.findByRole('button', { name: 'Show GST return month' }));
    expect(screen.getByDisplayValue('GSTR-2B reconciliation')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save template' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New template' })).not.toBeInTheDocument();
  });

  it('the manager adds a template’s tasks from the Time budget card', async () => {
    mount(<EngagementBudgetCard engagementId="e1" />);
    fireEvent.click(await screen.findByRole('button', { name: /Add tasks from a template/ }));
    // The engagement's own service template is chosen; the open task shows as already there.
    expect(await screen.findByText('GSTR-2B reconciliation')).toBeInTheDocument();
    expect(screen.getByText('already open')).toBeInTheDocument();
    expect(screen.getByText(/it becomes 4h/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 tasks' }));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(
        '/timesheet/budgets/engagements/e1/apply-template',
        { method: 'POST', body: { templateId: 'tpl-gst' } },
      ),
    );
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('1 task added; 1 already there.', 'success'),
    );
  });
});
