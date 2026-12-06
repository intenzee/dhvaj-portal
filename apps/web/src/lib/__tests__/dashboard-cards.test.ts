import { cardHref, cardsForRole, stripCardsForRole } from '../dashboard-cards';

describe('cardsForRole', () => {
  it('gives the Managing Partner the full firm-wide card set incl. sign-offs & high risk', () => {
    const keys = cardsForRole('managing_partner').map((c) => c.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'activeEngagements',
        'pendingSignoffs',
        'pendingReviews',
        'clientDependencies',
        'highRisk',
        'myTasks',
      ]),
    );
  });

  it('does not give a manager the EP sign-off card', () => {
    const keys = cardsForRole('manager').map((c) => c.key);
    expect(keys).not.toContain('pendingSignoffs');
    expect(keys).toContain('pendingReviews');
  });

  it('shows a senior a personal-work view (no governance cards)', () => {
    const keys = cardsForRole('senior').map((c) => c.key);
    expect(keys).toContain('myTasks');
    expect(keys).not.toContain('pendingReviews');
    expect(keys).not.toContain('pendingSignoffs');
  });

  it('falls back to My Tasks for an unknown/no role', () => {
    expect(cardsForRole(undefined).map((c) => c.key)).toEqual(['myTasks']);
  });

  it('every card maps to a real summary value key', () => {
    const validValues = new Set([
      'activeEngagements',
      'overdueCompliance',
      'dueSoonCompliance',
      'pendingReviews',
      'pendingSignoffs',
      'openClientDependencies',
      'highRisk',
      'myOpenTasks',
      'myOverdueTasks',
      'unreadNotifications',
    ]);
    for (const card of cardsForRole('managing_partner')) {
      expect(validValues.has(card.value)).toBe(true);
    }
  });

  it('gives everyone a My overdue tasks tile that opens the overdue task list', () => {
    for (const role of ['managing_partner', 'partner', 'manager', 'senior', 'article', 'admin'] as const) {
      const card = stripCardsForRole(role).find((c) => c.key === 'myOverdueTasks');
      expect(card?.value).toBe('myOverdueTasks');
      expect(card?.href).toBe('/tasks?filter=overdue');
    }
  });

  it('carries Home\'s filing scope into the filing tiles\' links only', () => {
    const cards = cardsForRole('managing_partner');
    const overdue = cards.find((c) => c.key === 'overdue')!;
    const dueSoon = cards.find((c) => c.key === 'dueSoon')!;
    const active = cards.find((c) => c.key === 'activeEngagements')!;
    expect(cardHref(overdue, 'mine')).toBe('/compliance?filter=overdue&scope=mine');
    expect(cardHref(dueSoon, 'firm')).toBe('/compliance?filter=due-soon&scope=firm');
    expect(cardHref(active, 'firm')).toBe('/engagements?status=active');
  });

  it('gives admin the filing tiles too (own by default, whole firm on the switch)', () => {
    const keys = cardsForRole('admin').map((c) => c.key);
    expect(keys).toEqual(expect.arrayContaining(['overdue', 'dueSoon', 'myOverdueTasks']));
  });
});
