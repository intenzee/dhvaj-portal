import { fireEvent, render, screen } from '@testing-library/react';
import { TableCards } from '@/components/phone';
import { NotificationOpen } from '../notification-open';
import { openLate } from '../open-late';
import { PHONE_QUERY, TOUCH_QUERY } from '../use-is-phone';

const push = jest.fn();
const router = { push };
jest.mock('next/navigation', () => ({ useRouter: () => router }));

const screenIs = (...on: string[]): void => {
  window.matchMedia = ((q: string) => ({
    matches: on.includes(q),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as never;
};

describe('a tapped notification', () => {
  const worker = new EventTarget();
  const tap = (url: string): void => {
    const e = new Event('message');
    Object.assign(e, { data: { type: 'open', url }, ports: [{ postMessage: jest.fn() }] });
    worker.dispatchEvent(e);
  };
  beforeEach(() => {
    push.mockClear();
    Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
  });

  it('opens its screen, asking first when typing would be lost', () => {
    render(
      <>
        <NotificationOpen />
        <textarea aria-label="Comment" />
        <input aria-label="Search clients" />
      </>,
    );
    const ask = jest.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.input(screen.getByLabelText('Search clients'), { target: { value: 'acme' } });
    tap('/chat');
    expect(ask).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith('/chat');
    fireEvent.input(screen.getByLabelText('Comment'), { target: { value: 'half a thought' } });
    tap('/tasks');
    expect(push).toHaveBeenCalledTimes(1);
    ask.mockReturnValue(true);
    tap('/tasks');
    expect(push).toHaveBeenLastCalledWith('/tasks');
  });

  it('goes nowhere outside the portal', () => {
    render(<NotificationOpen />);
    tap('https://example.com');
    expect(push).not.toHaveBeenCalled();
  });
});

it('opens a late link in place on a phone, in a new tab on a computer', () => {
  const open = jest.spyOn(window, 'open').mockReturnValue(null);
  const go = jest.fn();
  screenIs();
  openLate('https://wa.me/1', go);
  expect(open).toHaveBeenCalledTimes(1);
  expect(go).not.toHaveBeenCalled();
  screenIs(TOUCH_QUERY);
  openLate('https://wa.me/1', go);
  expect(go).toHaveBeenCalledWith('https://wa.me/1');
  expect(open).toHaveBeenCalledTimes(1);
});

it('shows the folded rows when all are selected', () => {
  screenIs(PHONE_QUERY);
  render(
    <TableCards>
      <table>
        <thead>
          <tr>
            <th>
              <input type="checkbox" aria-label="Select all" />
            </th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: 40 }, (_, i) => (
            <tr key={i}>
              <td>{i}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableCards>,
  );
  expect(screen.getByText('Show all 40')).toBeTruthy();
  fireEvent.click(screen.getByLabelText('Select all'));
  expect(screen.queryByText('Show all 40')).toBeNull();
});
