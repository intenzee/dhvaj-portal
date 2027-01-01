import { PERMISSION, ROLE } from '@hsdg/contracts';
import { isBlankCell, labelCells } from '@/components/phone';
import { isLockDue, LOCK_AFTER_MS, markSeen, readSeen, savedLock } from '../app-lock';
import { phoneKind } from '../install';
import { activeTab, parentPath, phoneTabs, screenName, stepTrail } from '../phone-nav';
import type { Principal } from '../principal';

const person = (roles: string[], permissions: string[]): Principal =>
  ({ userId: 'u', employeeId: 'e', roles, effectiveRole: null, permissions }) as never;

describe('the bottom bar', () => {
  const work = [PERMISSION.engagementRead, PERMISSION.entityRead];
  const labels = (p: Principal, opts = {}) => phoneTabs(p, opts).map((t) => t.label);

  it('gives partners and managers their team and clients', () => {
    for (const r of [ROLE.managingPartner, ROLE.admin, ROLE.partner, ROLE.manager]) {
      expect(labels(person([r], work))).toEqual(['Home', 'Team Work', 'Clients']);
    }
  });
  it('gives everyone else their work and time sheet', () => {
    for (const r of [ROLE.senior, ROLE.article]) {
      expect(labels(person([r], work))).toEqual(['Home', 'My Work', 'Time sheet']);
    }
  });
  it('opens Today as Home for a preparer who lands there', () => {
    expect(phoneTabs(person([ROLE.article], work), { todayView: true })[0]!.href).toBe('/today');
  });
  it('fills a desk role’s bar with screens they can open', () => {
    const billing = [PERMISSION.entityReadBilling, PERMISSION.billingManage];
    expect(labels(person([ROLE.accountant], billing))).toEqual(['Home', 'Time sheet', 'Billing']);
  });
  it('knows which tab a screen is under', () => {
    const tabs = phoneTabs(person([ROLE.manager], work), {});
    expect(activeTab(tabs, '/entities/123')).toBe('/entities');
    expect(activeTab(tabs, '/')).toBe('/');
    expect(activeTab(tabs, '/billing')).toBeNull();
  });
});

describe('Back', () => {
  it('goes up to the list a screen belongs to', () => {
    expect(parentPath('/engagements/123')).toBe('/engagements');
    expect(parentPath('/people/employees/9')).toBe('/people/employees');
    expect(parentPath('/billing')).toBe('/more');
  });
  it('drops a step when going back, and adds one going on', () => {
    expect(stepTrail([], '/')).toEqual(['/']);
    expect(stepTrail(['/', '/a'], '/b')).toEqual(['/', '/a', '/b']);
    expect(stepTrail(['/', '/a'], '/')).toEqual(['/']);
    expect(stepTrail(['/a'], '/a')).toEqual(['/a']);
  });
  it('names the screen', () => {
    expect(screenName('/engagements/123')).toBe('Engagements');
    expect(screenName('/more')).toBe('');
  });
});

describe('rows as cards', () => {
  const table = (html: string): HTMLTableElement => {
    document.body.innerHTML = `<table>${html}</table>`;
    return document.querySelector('table')!;
  };
  const kinds = (t: HTMLTableElement) =>
    Array.from(t.tBodies[0]!.rows[0]!.cells).map((c) => c.dataset.cell);

  it('names each cell after its column and heads the card with the first', () => {
    const t = table(
      '<thead><tr><th>Client</th><th>Due</th><th>Note</th><th></th></tr></thead>' +
        '<tbody><tr><td>Acme</td><td>7 Jan</td><td>—</td><td><button>Open</button></td></tr></tbody>',
    );
    labelCells(t);
    expect(kinds(t)).toEqual(['title', 'field', 'blank', 'action']);
    expect(t.tBodies[0]!.rows[0]!.cells[1]!.dataset.label).toBe('Due');
  });
  it('puts a tick-box column before the heading, not in place of it', () => {
    const t = table(
      '<thead><tr><th></th><th>Name</th></tr></thead>' +
        '<tbody><tr><td><input type="checkbox"></td><td>Asha</td></tr></tbody>',
    );
    labelCells(t);
    expect(kinds(t)).toEqual(['lead', 'title']);
  });
  it('keeps what a column says it is, and opens an expanded row out', () => {
    const t = table(
      '<thead><tr><th data-cell="hide">Id</th><th data-cell="title">Name</th></tr></thead>' +
        '<tbody><tr><td>1</td><td>Asha</td></tr><tr><td colspan="2">More</td></tr></tbody>',
    );
    labelCells(t);
    expect(kinds(t)).toEqual(['hide', 'title']);
    expect(t.tBodies[0]!.rows[1]!.cells[0]!.dataset.cell).toBe('full');
  });
  it('shows a blank cell once it has something in it', () => {
    const t = table(
      '<thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>x</td><td>—</td></tr></tbody>',
    );
    labelCells(t);
    t.tBodies[0]!.rows[0]!.cells[1]!.textContent = '₹5';
    labelCells(t);
    expect(kinds(t)).toEqual(['title', 'field']);
    expect(isBlankCell(' – ')).toBe(true);
    expect(isBlankCell('0')).toBe(false);
  });
});

describe('the app lock', () => {
  const store = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  };
  it('asks when the app opens and after five minutes away', () => {
    expect(isLockDue(null, 1000)).toBe(true);
    expect(isLockDue(1000, 1000 + LOCK_AFTER_MS - 1)).toBe(false);
    expect(isLockDue(1000, 1000 + LOCK_AFTER_MS)).toBe(true);
    // A clock moved back is not a way in.
    expect(isLockDue(5000, 1000)).toBe(true);
  });
  it('remembers when it was last in front', () => {
    const s = store();
    expect(readSeen(s)).toBeNull();
    markSeen(42, s);
    expect(readSeen(s)).toBe(42);
  });
  it('is one person’s, and survives a broken note', () => {
    const s = store();
    s.setItem('hsdg.appLock', JSON.stringify({ userId: 'a', credentialId: 'x' }));
    expect(savedLock('a', s)?.credentialId).toBe('x');
    expect(savedLock('b', s)).toBeNull();
    s.setItem('hsdg.appLock', '{');
    expect(savedLock('a', s)).toBeNull();
  });
});

describe('which phone', () => {
  it('tells iPhones, iPads and Androids apart', () => {
    expect(phoneKind('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe('ios');
    expect(phoneKind('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
    expect(phoneKind('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('other');
    expect(phoneKind('Mozilla/5.0 (Linux; Android 15; Pixel 9)')).toBe('android');
  });
});
