import {
  leaveDays,
  leaveHandoverText,
  expiryState,
  followUpStepFor,
  lateFiling,
  recordingDelay,
  type DaySummaryPerson,
  type WeekSummary,
} from '@hsdg/contracts';
import {
  dayLine,
  daySummaryText,
  didWork,
  followUpText,
  readinessGaps,
  weekSummaryText,
} from './automations';

const person = (over: Partial<DaySummaryPerson> = {}): DaySummaryPerson => ({
  employeeId: 'e1',
  fullName: 'Ravi Kumar',
  reportee: true,
  onLeave: false,
  minutes: 0,
  timesheetStatus: 'none',
  tasksDone: 0,
  tasksDoneOther: 0,
  doneTitles: [],
  reviewsDone: 0,
  sentForReview: 0,
  filings: [],
  filingsOther: 0,
  ...over,
});

describe('AU-02 lateFiling — by the filed date', () => {
  it('is null when filed on or before the due date', () => {
    expect(lateFiling({ stream: 'gst', dueDate: '2026-11-20', filedOn: '2026-11-20' })).toBeNull();
    expect(lateFiling({ stream: 'gst', dueDate: '2026-11-20', filedOn: '2026-11-18' })).toBeNull();
  });

  it('GST: ₹50 a day, ₹20 for nil, interest at 18% on the tax', () => {
    expect(
      lateFiling({ stream: 'gst', dueDate: '2026-11-20', filedOn: '2026-11-25' }),
    ).toMatchObject({
      daysLate: 5,
      lateFee: 250,
      interest: null,
    });
    expect(
      lateFiling({ stream: 'gst', dueDate: '2026-11-20', filedOn: '2026-11-25', isNil: true })
        ?.lateFee,
    ).toBe(100);
    expect(
      lateFiling({
        stream: 'gst',
        dueDate: '2026-11-20',
        filedOn: '2026-11-30',
        taxPayable: 100000,
      })?.interest,
    ).toBe(493.15);
  });

  it('TDS: section 234E ₹200 a day, at most the tax deducted', () => {
    expect(
      lateFiling({ stream: 'tds', dueDate: '2026-10-31', filedOn: '2026-11-10' })?.lateFee,
    ).toBe(2000);
    expect(
      lateFiling({ stream: 'tds', dueDate: '2026-10-31', filedOn: '2026-11-10', taxDeducted: 1500 })
        ?.lateFee,
    ).toBe(1500);
  });

  it('other forms: the days late only', () => {
    expect(
      lateFiling({ stream: 'roc', dueDate: '2026-10-30', filedOn: '2026-11-02' }),
    ).toMatchObject({
      daysLate: 3,
      lateFee: null,
    });
  });
});

describe('AU-01 recordingDelay', () => {
  it('counts the days from filing to recording (IST), null within a day', () => {
    expect(recordingDelay('2026-11-20', '2026-11-20T10:00:00Z')).toBeNull();
    expect(recordingDelay('2026-11-20', '2026-11-21T10:00:00Z')).toBeNull();
    expect(recordingDelay('2026-11-20', '2026-11-25T10:00:00Z')).toBe(5);
    // 20:00 UTC on the 24th is the 25th in India.
    expect(recordingDelay('2026-11-20', '2026-11-24T20:00:00Z')).toBe(5);
  });
});

describe('AU-03 day summary', () => {
  it('writes one line per person, names only for the reader’s own engagements', () => {
    const line = dayLine(
      person({
        tasksDone: 2,
        tasksDoneOther: 1,
        doneTitles: ['GST recon', 'TDS challan'],
        filings: [
          {
            client: 'Sharma Traders',
            form: 'GSTR-3B',
            periodKey: '2026-10',
            filedOn: '2026-11-20',
          },
        ],
        filingsOther: 2,
        reviewsDone: 1,
        minutes: 450,
        timesheetStatus: 'submitted',
      }),
    );
    expect(line).toBe(
      'Ravi Kumar — 3 tasks done (GST recon, TDS challan); filed GSTR-3B Oct 2026 · Sharma Traders; 2 other filings recorded; 1 review; 7h 30m; timesheet submitted',
    );
  });

  it('flags time logged but not submitted', () => {
    expect(dayLine(person({ minutes: 60, timesheetStatus: 'draft' }))).toBe(
      'Ravi Kumar — 1h; timesheet not submitted',
    );
  });

  it('lists leave, people with nothing recorded, and filings to record', () => {
    const out = daySummaryText(
      [
        person({ fullName: 'A', tasksDone: 1 }),
        person({ fullName: 'B', onLeave: true }),
        person({ fullName: 'C' }),
      ],
      [
        {
          instanceId: 'i',
          engagementId: 'g',
          client: 'Gupta & Co',
          form: 'GSTR-1',
          periodKey: '2026-10',
          due: '2026-11-11',
          preparerId: null,
          preparerName: null,
        },
      ],
    );
    expect(out.title).toBe('Today: 1 person worked · 1 task done · 0 filings recorded');
    expect(out.body.split('\n')).toEqual([
      'A — 1 task done',
      'On leave: B',
      'No work recorded today: C',
      '1 filing past due with no filing record: GSTR-1 Oct 2026 · Gupta & Co',
    ]);
    expect(didWork(person())).toBe(false);
  });
});

describe('AU-09 week summary', () => {
  it('puts the week in a few lines', () => {
    const w: WeekSummary = {
      scope: 'all',
      people: 10,
      minutes: 12000,
      expectedMinutes: 24000,
      tasksDone: 40,
      filingsRecorded: 25,
      filedLate: 2,
      recordedLate: 3,
      dueNextWeek: 12,
      notReadyNextWeek: 4,
      unrecorded: 1,
      invoicesRaised: 3,
      invoicedAmount: 150000,
      collectedAmount: 90000.5,
      unbilledMinutes: 600,
      newNotices: 1,
    };
    const out = weekSummaryText(w);
    expect(out.title).toBe('Last week: 25 filed · 12 due this week · 1 to record');
    expect(out.body).toContain('Hours: 200h (50% of expected) across 10 people');
    expect(out.body).toContain(
      'Filings recorded: 25 — 2 filed after the due date — 3 recorded more than 3 days after filing',
    );
    expect(out.body).toContain('Invoices raised: 3 (₹1,50,000) · collected ₹90,001');
  });
});

describe('AU-05 readinessGaps', () => {
  it('names what a filing due soon lacks', () => {
    expect(
      readinessGaps({
        workflowStatus: 'not_started',
        preparerId: null,
        taskStatus: null,
        dataPending: true,
      }),
    ).toEqual(["client's data not received", 'no preparer assigned', 'work not started']);
    expect(
      readinessGaps({
        workflowStatus: 'in_preparation',
        preparerId: 'p',
        taskStatus: 'in_progress',
        dataPending: false,
      }),
    ).toEqual([]);
  });
});

describe('AU-06 client follow-ups', () => {
  it('waits 3 days for WhatsApp and 5 for a call', () => {
    expect(followUpStepFor('2026-12-17', '2026-12-17')).toBeNull();
    expect(followUpStepFor('2026-12-17', '2026-12-19')).toBeNull();
    expect(followUpStepFor('2026-12-17', '2026-12-20')).toBe('whatsapp');
    expect(followUpStepFor('2026-12-17', '2026-12-21')).toBe('whatsapp');
    expect(followUpStepFor('2026-12-17', '2026-12-22')).toBe('call');
    expect(followUpStepFor('2026-11-30', '2026-12-22')).toBe('call');
  });

  it('asks for a WhatsApp reminder, then a call with the number', () => {
    const base = {
      client: 'Bharat Traders',
      what: 'GSTR-3B Sep 2026 · Bharat Traders',
      waitingSince: '17/12/2026',
      waitingOn: 'Bank statement',
      contactName: 'Ramesh Gupta',
      phone: '+919810000001',
    };
    const wa = followUpText({ ...base, step: 'whatsapp' });
    expect(wa.title).toBe('Send a WhatsApp reminder to Bharat Traders');
    expect(wa.body).toContain('waiting since 17/12/2026 for Bank statement');
    const call = followUpText({ ...base, step: 'call' });
    expect(call.title).toBe('Call Bharat Traders — Ramesh Gupta, +919810000001');
    expect(followUpText({ ...base, step: 'call', contactName: null, phone: null }).body).toContain(
      'No phone number on file',
    );
  });
});

describe('AU-07 expiryState', () => {
  it('reads a renewal date against today', () => {
    expect(expiryState(null, '2026-12-20')).toBe('missing');
    expect(expiryState('2026-12-19', '2026-12-20')).toBe('expired');
    expect(expiryState('2026-12-20', '2026-12-20')).toBe('expiring');
    expect(expiryState('2027-01-19', '2026-12-20')).toBe('expiring');
    expect(expiryState('2027-01-20', '2026-12-20')).toBe('ok');
  });
});

describe('AU-08 leave handover text', () => {
  it('words the span', () => {
    expect(leaveDays('2026-12-28', '2026-12-28')).toBe('28 Dec 2026');
    expect(leaveDays('2026-12-28', '2027-01-02')).toBe('28 Dec – 2 Jan 2027');
  });

  it('lists up to five items on approval, and counts on day one', () => {
    const items = Array.from({ length: 7 }, (_, i) => ({
      title: `Task ${i + 1}`,
      client: 'Bharat Traders',
      dueOn: '2026-12-28',
    }));
    const approved = leaveHandoverText({
      when: 'approved',
      name: 'Senior Y',
      from: '2026-12-28',
      to: '2026-12-29',
      items,
    });
    expect(approved.title).toBe('Senior Y is on leave 28 Dec – 29 Dec 2026 — 7 items due');
    expect(approved.body).toContain('Task 5 (Bharat Traders, 28 Dec 2026); and 2 more.');
    expect(approved.body).not.toContain('Task 6');
    const start = leaveHandoverText({
      when: 'starting',
      name: 'Senior Y',
      from: '2026-12-28',
      to: '2026-12-28',
      items: 1,
    });
    expect(start.title).toBe('Senior Y is on leave from today — 1 item still with them');
    expect(start.body).toBe(
      'Senior Y is away 28 Dec 2026 and 1 item due in those days is still theirs. Move it from Team work → Leave handover.',
    );
  });
});
