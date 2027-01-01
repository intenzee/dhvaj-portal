/** @jest-environment jsdom */
import { act, fireEvent, render } from '@testing-library/react';
import { Modal } from '@/components/modal';
import { labelCells, ScrollTabs } from '@/components/phone';
import { useAppLock } from '@/components/phone-shell/app-lock';
import { LOCK_AFTER_MS } from '../app-lock';
import { PHONE_QUERY, TOUCH_QUERY } from '../use-is-phone';

/** A screen that answers yes to these media queries. */
function screenIs(...yes: string[]): void {
  window.matchMedia = ((query: string) => ({
    matches: yes.includes(query),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as never;
}

describe('Back closes the sheet on top', () => {
  const open: { onclose: (() => void) | null }[] = [];
  beforeEach(() => {
    open.length = 0;
    (window as { CloseWatcher?: unknown }).CloseWatcher = class {
      onclose: (() => void) | null = null;
      constructor() {
        open.push(this);
      }
      destroy(): void {
        open.splice(open.indexOf(this), 1);
      }
    };
  });
  afterEach(() => {
    delete (window as { CloseWatcher?: unknown }).CloseWatcher;
  });
  const sheets = (outer: () => void, inner: () => void): JSX.Element => (
    <>
      <Modal open onClose={outer} title="Outer">
        a
      </Modal>
      <Modal open onClose={inner} title="Inner">
        b
      </Modal>
    </>
  );

  it('on a phone held sideways too', () => {
    screenIs(TOUCH_QUERY);
    const outer = jest.fn();
    const inner = jest.fn();
    const { unmount } = render(sheets(outer, inner));
    expect(open).toHaveLength(2);
    open[1]!.onclose!();
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
    unmount();
    expect(open).toHaveLength(0);
  });

  it('leaves Escape in a narrow computer window to the dialogs themselves', () => {
    screenIs(PHONE_QUERY);
    const outer = jest.fn();
    const inner = jest.fn();
    render(sheets(outer, inner));
    expect(open).toHaveLength(0);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });
});

describe('a table as cards', () => {
  it('keeps what a cell is told to be after it has been labelled', () => {
    const t = document.createElement('table');
    t.innerHTML =
      '<thead><tr><th>Name</th><th>Due</th></tr></thead><tbody><tr><td>A</td><td>1 Jan</td></tr></tbody>';
    labelCells(t);
    const due = t.tBodies[0]!.rows[0]!.cells[1]!;
    expect(due.dataset.cell).toBe('field');
    due.dataset.cell = 'hide';
    labelCells(t);
    expect(due.dataset.cell).toBe('hide');
  });
});

describe('a sliding row of tabs', () => {
  it('moves to the chosen tab when it changes, not on every redraw', () => {
    screenIs(PHONE_QUERY);
    const scrollTo = jest.fn();
    HTMLElement.prototype.scrollTo = scrollTo as never;
    const row = (on: string): JSX.Element => (
      <ScrollTabs>
        {['a', 'b'].map((k) => (
          <button key={k} aria-pressed={k === on}>
            {k}
          </button>
        ))}
      </ScrollTabs>
    );
    const { rerender } = render(row('a'));
    rerender(row('a'));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    rerender(row('b'));
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });
});

describe('the app lock', () => {
  it('asks after a sleep that sent no visibility event', () => {
    jest.useFakeTimers();
    localStorage.setItem('hsdg.appLock', JSON.stringify({ userId: 'u', credentialId: 'x' }));
    sessionStorage.setItem('hsdg.appLockSeen', String(Date.now()));
    let locked = true;
    function App(): null {
      locked = useAppLock('u').locked;
      return null;
    }
    render(<App />);
    expect(locked).toBe(false);
    act(() => void jest.advanceTimersByTime(60_000));
    expect(locked).toBe(false);
    jest.setSystemTime(Date.now() + LOCK_AFTER_MS);
    act(() => void jest.advanceTimersByTime(60_000));
    expect(locked).toBe(true);
    jest.useRealTimers();
  });
});
