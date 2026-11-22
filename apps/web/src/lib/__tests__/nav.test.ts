import { PERMISSION } from '@hsdg/contracts';
import {
  NAV_ITEMS,
  NAV_SECTIONS,
  activeNavHref,
  foldedHref,
  isDeskOnly,
  isNavActive,
  landingPath,
  visibleNav,
  visibleNavSections,
} from '../nav';
import type { RoleSlug } from '@hsdg/contracts';
import type { Principal } from '../principal';

const principal = (permissions: string[]): Principal => ({
  userId: 'u',
  email: 'x@dhvaj.in',
  displayName: 'X',
  officeId: 'o',
  officeCode: 'NORTH',
  employeeId: 'e',
  roles: [],
  effectiveRole: undefined,
  permissions: permissions as Principal['permissions'],
  mfaRequired: false,
  mfaSatisfied: false,
});

describe('visibleNav', () => {
  it('always shows Home', () => {
    expect(visibleNav(null).map((i) => i.label)).toContain('Home');
  });

  it('hides permissioned items without the permission', () => {
    const labels = visibleNav(principal([])).map((i) => i.label);
    expect(labels).toContain('Home');
    expect(labels).not.toContain('Engagements');
    expect(labels).not.toContain('Administration');
  });

  it('shows engagement items to a user with engagement.read', () => {
    const labels = visibleNav(principal([PERMISSION.engagementRead])).map((i) => i.label);
    expect(labels).toEqual(
      expect.arrayContaining(['Engagements', 'My Work', 'Reviews & Sign-offs']),
    );
    expect(labels).not.toContain('Administration');
  });

  it('shows Administration to a partner who sets the workflow policy, without user.manage', () => {
    expect(visibleNav(principal([PERMISSION.workflowManage])).map((i) => i.label)).toContain(
      'Administration',
    );
    expect(visibleNav(principal([PERMISSION.userManage])).map((i) => i.label)).toContain(
      'Administration',
    );
  });
});

describe('visibleNavSections', () => {
  it('drops sections with nothing visible', () => {
    const sections = visibleNavSections(principal([]));
    // Everyone logs their own day, so Attendance stays with Home.
    expect(sections.map((s) => s.items.map((i) => i.label))).toEqual([['Home'], ['My attendance']]);
  });

  it('puts Attendance directly after Client work', () => {
    const titles = visibleNavSections(
      principal([PERMISSION.engagementRead, PERMISSION.entityRead]),
    ).map((s) => s.title);
    const clientWork = titles.indexOf('Client work');
    expect(clientWork).toBeGreaterThanOrEqual(0);
    expect(titles[clientWork + 1]).toBe('Attendance');
    const all = NAV_SECTIONS.map((s) => s.title);
    expect(all.indexOf('Attendance')).toBe(all.indexOf('Client work') + 1);
  });

  it('groups client work under its own heading', () => {
    const sections = visibleNavSections(
      principal([PERMISSION.engagementRead, PERMISSION.entityRead]),
    );
    const clientWork = sections.find((s) => s.title === 'Client work');
    expect(clientWork?.items.map((i) => i.label)).toEqual(
      expect.arrayContaining(['Engagements', 'Clients']),
    );
  });

  it('gives every item a plain-language hint', () => {
    for (const item of NAV_ITEMS) expect(item.hint.length).toBeGreaterThan(10);
  });
});

describe('isNavActive', () => {
  const home = NAV_ITEMS.find((i) => i.href === '/')!;
  const engagements = NAV_ITEMS.find((i) => i.href === '/engagements')!;

  it('matches Home only on the root', () => {
    expect(isNavActive(home, '/')).toBe(true);
    expect(isNavActive(home, '/engagements')).toBe(false);
  });

  it('matches a section and its sub-pages, not prefix look-alikes', () => {
    expect(isNavActive(engagements, '/engagements')).toBe(true);
    expect(isNavActive(engagements, '/engagements/abc')).toBe(true);
    expect(isNavActive(engagements, '/engagements-archive')).toBe(false);
  });
});

describe('visibleNav with ff_work_links (WF-106, WF-107)', () => {
  // What the seeded roles hold (hsdg.role_permissions): preparers keep
  // service.read / employee.read / report.read for other screens.
  const STAFF = [
    PERMISSION.engagementRead,
    PERMISSION.notificationRead,
    PERMISSION.entityRead,
    PERMISSION.complianceRead,
    PERMISSION.serviceRead,
    PERMISSION.employeeRead,
    PERMISSION.reportRead,
  ];
  const as = (roles: RoleSlug[], permissions: string[] = STAFF, effectiveRole?: RoleSlug) => ({
    ...principal(permissions),
    roles,
    effectiveRole,
  });
  const labels = (p: Principal, workLinks = true) =>
    visibleNav(p, { workLinks }).map((i) => i.label);

  it.each(['article', 'senior'] as RoleSlug[])(
    'a %s sees at most 8 items: the client work and their attendance',
    (role) => {
      expect(labels(as([role]))).toEqual([
        'Home',
        'My Work',
        'Notifications',
        'Engagements',
        'Clients',
        'Compliance',
        'Documents',
        'My attendance',
      ]);
    },
  );

  it.each([
    ['manager', ['Client Dependencies', 'Reviews & Sign-offs', 'Tasks']],
    ['admin', ['Client Dependencies', 'Reviews & Sign-offs', 'Tasks']],
    // Partners keep their review & sign-off queue (strict-access RBAC).
    ['partner', ['Client Dependencies', 'Tasks']],
    ['managing_partner', ['Client Dependencies', 'Tasks']],
  ] as [RoleSlug, string[]][])(
    'a %s keeps the back-office, minus the lists folded into My Work',
    (role, folded) => {
      const all = [...STAFF, PERMISSION.userManage];
      const off = labels(as([role], all), false);
      const on = labels(as([role], all));
      expect(off.filter((l) => !on.includes(l)).sort()).toEqual(folded.sort());
      expect(on).toEqual(
        expect.arrayContaining(['Services', 'Resource Management', 'Reports & MIS']),
      );
    },
  );

  it('a senior who is also a manager keeps the manager’s sidebar', () => {
    expect(labels(as(['senior', 'manager']))).toContain('Resource Management');
  });

  it('judges by the effective role when one is set', () => {
    expect(labels(as(['senior', 'manager'], STAFF, 'senior'))).not.toContain('Resource Management');
  });

  it('never shows what the permissions hide', () => {
    expect(labels(as(['senior'], [PERMISSION.engagementRead]))).toEqual([
      'Home',
      'My Work',
      'Engagements',
      'Documents',
      'My attendance',
    ]);
  });

  it('with the flag off nothing changes for anyone', () => {
    expect(labels(as(['senior']), false)).toEqual(visibleNav(as(['senior'])).map((i) => i.label));
    expect(labels(as(['senior']), false)).toContain('Services');
  });

  it('each folded item names the My Work tab it moved to', () => {
    for (const item of NAV_ITEMS.filter((i) => i.foldedInto)) {
      expect(item.foldedInto).toMatch(/^\/my-work\?tab=/);
    }
  });
});

describe('Today (WF-201)', () => {
  const STAFF = [PERMISSION.engagementRead, PERMISSION.notificationRead];
  const as = (roles: RoleSlug[], permissions: string[] = STAFF): Principal => ({
    ...principal(permissions),
    roles,
  });

  it('heads the sidebar only with ff_today_view on', () => {
    const p = as(['manager']);
    expect(visibleNav(p, { todayView: true }).map((i) => i.label)[0]).toBe('Today');
    expect(visibleNav(p).map((i) => i.label)).not.toContain('Today');
  });

  it.each(['article', 'senior'] as RoleSlug[])(
    'a %s lands on Today; Home stays in the sidebar',
    (role) => {
      expect(landingPath(as([role]), { todayView: true })).toBe('/today');
      expect(visibleNav(as([role]), { todayView: true }).map((i) => i.label)).toContain('Home');
    },
  );

  it('everyone else, or anyone with the flag off, lands on Home', () => {
    expect(landingPath(as(['manager']), { todayView: true })).toBe('/');
    expect(landingPath(as(['senior', 'manager']), { todayView: true })).toBe('/');
    expect(landingPath(as(['senior']))).toBe('/');
    expect(landingPath(as(['senior'], []), { todayView: true })).toBe('/');
    expect(landingPath(null, { todayView: true })).toBe('/');
  });
});

describe('Filing runs (WF-301)', () => {
  const STAFF = [PERMISSION.engagementRead, PERMISSION.complianceRead];
  const as = (roles: RoleSlug[]): Principal => ({ ...principal(STAFF), roles });

  it('shows only with ff_filing_runs on, to preparers too', () => {
    expect(visibleNav(as(['senior']), { workLinks: true }).map((i) => i.label)).not.toContain(
      'Filing runs',
    );
    expect(
      visibleNav(as(['senior']), { workLinks: true, filingRuns: true }).map((i) => i.label),
    ).toContain('Filing runs');
  });

  it('marks Filing runs current on /compliance/runs, not Compliance', () => {
    const items = visibleNav(as(['manager']), { filingRuns: true });
    expect(activeNavHref(items, '/compliance/runs')).toBe('/compliance/runs');
    expect(activeNavHref(items, '/compliance')).toBe('/compliance');
    expect(activeNavHref(items, '/compliance/rules')).toBe('/compliance');
    expect(activeNavHref(items, '/nowhere')).toBeNull();
  });
});

describe('foldedHref', () => {
  it('sends links to the old list routes straight to their My Work tab with ff_work_links', () => {
    expect(foldedHref('/tasks', true)).toBe('/my-work?tab=tasks');
    expect(foldedHref('/client-dependencies', true)).toBe('/my-work?tab=client-dependencies');
    expect(foldedHref('/reviews?filter=signoff', true)).toBe(
      '/my-work?filter=signoff&tab=to-review',
    );
    expect(foldedHref('/reviews?filter=high-risk', true)).toBe(
      '/my-work?filter=high-risk&tab=to-review',
    );
  });

  it('leaves every link alone with the flag off, and other routes always', () => {
    expect(foldedHref('/tasks', false)).toBe('/tasks');
    expect(foldedHref('/reviews?filter=signoff', false)).toBe('/reviews?filter=signoff');
    expect(foldedHref('/engagements/new', true)).toBe('/engagements/new');
    expect(foldedHref('/my-work?tab=tasks', true)).toBe('/my-work?tab=tasks');
  });
});

describe('Notices (PS-102)', () => {
  it('shows only with ff_notices on, to readers and to notice managers', () => {
    expect(visibleNav(principal([PERMISSION.engagementRead])).map((i) => i.label)).not.toContain(
      'Notices',
    );
    expect(
      visibleNav(principal([PERMISSION.engagementRead]), { notices: true }).map((i) => i.label),
    ).toContain('Notices');
    expect(
      visibleNav(principal([PERMISSION.noticeManage]), { notices: true }).map((i) => i.label),
    ).toContain('Notices');
    expect(visibleNav(principal([]), { notices: true }).map((i) => i.label)).not.toContain(
      'Notices',
    );
  });

  it('marks Notices current on a notice', () => {
    const items = visibleNav(principal([PERMISSION.engagementRead]), { notices: true });
    expect(activeNavHref(items, '/notices/abc')).toBe('/notices');
  });
});

describe('UDIN register (PS-304)', () => {
  it('shows only with ff_registers on, to engagement readers and register keepers', () => {
    const labels = (perms: Parameters<typeof principal>[0], registers?: boolean) =>
      visibleNav(principal(perms), { registers }).map((i) => i.label);
    expect(labels([PERMISSION.engagementRead])).not.toContain('UDIN register');
    expect(labels([PERMISSION.engagementRead], true)).toContain('UDIN register');
    expect(labels([PERMISSION.registerManage], true)).toContain('UDIN register');
    expect(labels([], true)).not.toContain('UDIN register');
  });
});

describe('DSC register (PS-305)', () => {
  it('shows with ff_registers on to engagement readers, preparers included', () => {
    const labels = (p: Principal, registers?: boolean) =>
      visibleNav(p, { registers, workLinks: true }).map((i) => i.label);
    expect(labels(principal([PERMISSION.engagementRead]))).not.toContain('DSC register');
    expect(labels(principal([PERMISSION.engagementRead]), true)).toContain('DSC register');
    expect(labels(principal([PERMISSION.registerManage]), true)).toContain('DSC register');
    const senior: Principal = { ...principal([PERMISSION.engagementRead]), roles: ['senior'] };
    expect(labels(senior, true)).toContain('DSC register');
    expect(labels(senior, true)).not.toContain('UDIN register');
  });
});

describe('Profitability (PS-302)', () => {
  it('shows only with practice.finance, and never to a preparer', () => {
    const labels = (p: Principal) => visibleNav(p, { workLinks: true }).map((i) => i.label);
    expect(labels(principal([PERMISSION.reportRead]))).not.toContain('Profitability');
    expect(labels(principal([PERMISSION.practiceFinance]))).toContain('Profitability');
    const senior: Principal = { ...principal([PERMISSION.practiceFinance]), roles: ['senior'] };
    expect(labels(senior)).not.toContain('Profitability');
  });
});

describe('Accountant and HR desks (roles spec §5)', () => {
  const ACCOUNTANT = [
    PERMISSION.billingManage,
    PERMISSION.entityReadBilling,
    PERMISSION.engagementReadCommercial,
    PERMISSION.notificationRead,
    PERMISSION.payrollReadSummary,
  ];
  const HR = [
    PERMISSION.employeeRead,
    PERMISSION.employeeManage,
    PERMISSION.userOnboard,
    PERMISSION.reportReadPeople,
    PERMISSION.timeReadAttendance,
    PERMISSION.payrollPrepare,
    PERMISSION.payrollRead,
    PERMISSION.notificationRead,
  ];
  const as = (roles: RoleSlug[], permissions: string[]): Principal => ({
    ...principal(permissions),
    roles,
    effectiveRole: roles[0],
  });
  const sections = (p: Principal) => visibleNavSections(p).map((s) => s.title);

  it('gives the Accountant the Accounts desk and no practice', () => {
    const p = as(['accountant'], ACCOUNTANT);
    expect(isDeskOnly(p)).toBe(true);
    expect(landingPath(p)).toBe('/accounts');
    const labels = visibleNav(p).map((i) => i.label);
    expect(labels).not.toContain('Home');
    expect(labels).not.toContain('Engagements');
    expect(sections(p)).toContain('Accounts');
    expect(sections(p)).not.toContain('People');
    expect(sections(p)).not.toContain('Payroll');
  });

  it('gives HR the People and Payroll desks and no client work', () => {
    const p = as(['hr'], HR);
    expect(landingPath(p)).toBe('/people');
    expect(sections(p)).toEqual(expect.arrayContaining(['People', 'Payroll']));
    expect(sections(p)).not.toContain('Accounts');
    const labels = visibleNav(p).map((i) => i.label);
    expect(labels).not.toContain('Home');
    expect(labels).not.toContain('Clients');
  });

  it('lands someone holding both desks on Accounts', () => {
    expect(landingPath(as(['hr', 'accountant'], [...HR, ...ACCOUNTANT]))).toBe('/accounts');
  });

  it('keeps a Senior + Accountant on the practice, with the Accounts desk added', () => {
    const p = as(['senior', 'accountant'], [PERMISSION.engagementRead, ...ACCOUNTANT]);
    expect(isDeskOnly(p)).toBe(false);
    expect(landingPath(p)).toBe('/');
    const labels = visibleNav(p).map((i) => i.label);
    expect(labels).toEqual(expect.arrayContaining(['Home', 'Engagements']));
    expect(sections(p)).toContain('Accounts');
  });
});

describe('Progress in the sidebar (D-2)', () => {
  const as = (roles: RoleSlug[], effectiveRole?: RoleSlug) => ({
    ...principal([PERMISSION.engagementRead]),
    roles,
    effectiveRole,
  });
  const seesProgress = (p: Principal, workLinks = false) =>
    visibleNav(p, { workLinks }).some((i) => i.href === '/progress');

  it.each(['senior', 'manager', 'partner', 'managing_partner', 'admin'] as RoleSlug[])(
    'a %s sees it',
    (role) => {
      expect(seesProgress(as([role]))).toBe(true);
    },
  );

  it.each(['article', 'accountant', 'hr'] as RoleSlug[])('an %s never does', (role) => {
    expect(seesProgress(as([role]))).toBe(false);
    expect(seesProgress(as([role]), true)).toBe(false);
  });

  it('with ff_work_links a Senior opens it from My Work (the seven-item sidebar); a Manager keeps it', () => {
    expect(seesProgress(as(['senior']), true)).toBe(false);
    expect(seesProgress(as(['manager']), true)).toBe(true);
  });

  it('judges by the effective role when one is set', () => {
    expect(seesProgress(as(['article', 'manager'], 'article'))).toBe(false);
  });
});
