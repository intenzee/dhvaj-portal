import { act, render, screen } from '@testing-library/react';
import { useAppLock } from '../phone-shell/app-lock';
import { LOCK_AFTER_MS, markSeen } from '@/lib/app-lock';

const shown: boolean[] = [];
function Probe({ user }: { user?: string }): JSX.Element {
  const { locked } = useAppLock(user);
  shown.push(locked);
  return <p>{locked ? 'locked' : 'open'}</p>;
}
const lockFor = (userId: string): void =>
  localStorage.setItem('hsdg.appLock', JSON.stringify({ userId, credentialId: 'x' }));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  shown.length = 0;
});

it('is never open for a moment when the app starts locked', () => {
  lockFor('u1');
  const { rerender } = render(<Probe />);
  shown.length = 0;
  rerender(<Probe user="u1" />);
  // Every render counts, the thrown-away ones too: an open one would start fetching.
  expect(shown).not.toContain(false);
  expect(screen.getByText('locked')).toBeInTheDocument();
});

it('stays open for someone who has not turned it on, or was here just now', () => {
  lockFor('u1');
  const a = render(<Probe user="u2" />);
  expect(screen.getByText('open')).toBeInTheDocument();
  a.unmount();
  markSeen();
  render(<Probe user="u1" />);
  expect(screen.getByText('open')).toBeInTheDocument();
});

it('locks on coming back after five minutes away', () => {
  lockFor('u1');
  markSeen();
  render(<Probe user="u1" />);
  markSeen(Date.now() - LOCK_AFTER_MS);
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  expect(screen.getByText('locked')).toBeInTheDocument();
});
