'use client';

import {
  useEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useIsPhone } from '@/lib/use-is-phone';
import { Modal } from './modal';
import { Button } from './ui';

/**
 * The building blocks of the phone layouts. Below 768px they give a screen its
 * app shape; on a computer every one of them leaves the page as it was.
 */

/** A cell that says nothing: left off the card. Pure — tested. */
export function isBlankCell(text: string): boolean {
  return /^[\s—–-]*$/.test(text);
}

/**
 * Tells each cell of a table what its column is called, so globals.css can
 * show rows as cards (`.table-cards`). The same table stays on the page, so
 * inputs, ids and open rows are never doubled. A cell or a <th> can say what
 * it is with data-cell: "title" (the card's heading, the first column unless
 * another is named), "sub" (small print under it), "stat" (a short figure, three
 * to a line), "action" (the buttons, last), "full" (its own line) or "hide".
 */
export function labelCells(table: HTMLTableElement): void {
  const heads = Array.from(table.tHead?.rows[table.tHead.rows.length - 1]?.cells ?? []);
  const marked = heads.findIndex((h) => h.dataset.cell === 'title');
  // Otherwise the first column with a name: a tick-box column comes before it.
  const title =
    marked >= 0
      ? marked
      : Math.max(
          0,
          heads.findIndex((h) => h.textContent?.trim()),
        );
  const rows = [...Array.from(table.tBodies), ...(table.tFoot ? [table.tFoot] : [])].flatMap((b) =>
    Array.from(b.rows),
  );
  for (const row of rows) {
    let col = 0;
    for (const cell of Array.from(row.cells)) {
      const head = heads[col];
      const at = col;
      col += cell.colSpan;
      const own = cell.dataset.cell;
      // What this function wrote last time is worked out afresh; anything else is the cell's own.
      if (own && cell.dataset.auto !== own) continue;
      const label = head?.textContent?.trim() ?? '';
      const hasControl = cell.querySelector('button,a,input,select,textarea,img,svg') !== null;
      let kind: string;
      if (cell.colSpan > 1) kind = 'full';
      else if (at === title) kind = 'title';
      else if (isBlankCell(cell.textContent ?? '') && !hasControl && head?.dataset.cell !== 'stat')
        kind = 'blank';
      else if (head?.dataset.cell) kind = head.dataset.cell;
      else if (heads.length === 0) kind = 'full';
      else if (!label) kind = at < title ? 'lead' : 'action';
      else kind = 'field';
      if (cell.dataset.cell !== kind) cell.dataset.cell = kind;
      if (cell.dataset.label !== label) cell.dataset.label = label;
      if (cell.dataset.auto !== kind) cell.dataset.auto = kind;
    }
  }
}

/** A longer list shows this many cards, then a button for the rest. globals.css hides them. */
const FOLD_AT = 30;

/**
 * Keeps a table's cells labelled while it is on a phone, as its rows change.
 * `more` is the button under a list cut short; the list's box takes `folded`
 * as data-folded.
 */
export function useTableCards(ref: RefObject<HTMLElement>): {
  folded: '' | undefined;
  more: JSX.Element | null;
} {
  const phone = useIsPhone();
  const [rows, setRows] = useState(0);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const box = ref.current;
    if (!phone || !box) return;
    const run = (): void => {
      box.querySelectorAll<HTMLTableElement>('table').forEach(labelCells);
      setRows(box.querySelector('table')?.tBodies[0]?.rows.length ?? 0);
    };
    run();
    const seen = new MutationObserver(run);
    seen.observe(box, { childList: true, subtree: true, characterData: true });
    // "Select all" ticks the folded rows too, so it shows them.
    const all = (e: Event): void => {
      const t = e.target as HTMLInputElement;
      if (t.type === 'checkbox' && t.checked && t.closest('thead')) setOpen(true);
    };
    box.addEventListener('change', all);
    return () => {
      seen.disconnect();
      box.removeEventListener('change', all);
    };
  }, [phone, ref]);
  const fold = phone && !open && rows > FOLD_AT;
  return {
    folded: fold ? '' : undefined,
    more: fold ? (
      <Button variant="secondary" className="mt-3 w-full" onClick={() => setOpen(true)}>
        Show all {rows}
      </Button>
    ) : null,
  };
}

/**
 * Wraps a plain <table>: each row is a card on a phone, the table as it was on
 * a computer. For a list of things. A true grid (a month, a matrix) goes in
 * <TableScroll>.
 */
export function TableCards({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const { folded, more } = useTableCards(ref);
  return (
    <div
      ref={ref}
      data-folded={folded}
      className={cn('table-cards scroll-slim md:overflow-x-auto', className)}
    >
      {children}
      {more}
    </div>
  );
}

/** Wraps a wide table that must stay a table: it scrolls sideways inside the page. */
export function TableScroll({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className={cn('table-scroll scroll-slim overflow-x-auto', className)}>{children}</div>
  );
}

/** A long list (<ul>) that starts with its first 30 on a phone, then a button for the rest. */
export function FoldList({
  count,
  className,
  children,
}: {
  count: number;
  className?: string;
  children: ReactNode;
}): JSX.Element {
  const phone = useIsPhone();
  const [open, setOpen] = useState(false);
  const fold = phone && !open && count > FOLD_AT;
  return (
    <>
      <ul data-folded={fold ? '' : undefined} className={cn('fold-list', className)}>
        {children}
      </ul>
      {fold && (
        <div className="border-t border-line p-3">
          <Button variant="secondary" className="w-full" onClick={() => setOpen(true)}>
            Show all {count}
          </Button>
        </div>
      )}
    </>
  );
}

/**
 * A row of tabs or filter chips: one line that slides sideways on a phone, with
 * the chosen one brought into view. `className` is the row's own look.
 */
export function ScrollTabs({
  className,
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement>): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const phone = useIsPhone();
  const shown = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!phone) return;
    const box = ref.current;
    const on = box?.querySelector<HTMLElement>(
      '[aria-current="page"],[aria-selected="true"],[aria-pressed="true"],[data-active="true"]',
    );
    // Only when another is chosen: a redraw must not undo the person's own sliding.
    if (!box || !on || on === shown.current) return;
    shown.current = on;
    const left = on.offsetLeft - (box.clientWidth - on.offsetWidth) / 2;
    if (typeof box.scrollTo === 'function') box.scrollTo({ left: Math.max(0, left) });
  });
  return (
    <div ref={ref} className={cn('scroll-row', className)} {...rest}>
      {children}
    </div>
  );
}

/** The screen's main buttons, held just above the bottom bar on a phone. */
export function StickyActions({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <div
      className={cn(
        'max-md:sticky max-md:bottom-[var(--bottom-bar,0px)] max-md:z-20 max-md:-mx-4 max-md:border-t max-md:border-line-strong max-md:bg-surface max-md:px-4 max-md:py-3',
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * A list's filters. On a computer they sit in the page as given; on a phone
 * they are behind one button, which says how many are set.
 */
export function FilterSheet({
  active = 0,
  title = 'Filters',
  className,
  children,
}: {
  active?: number;
  title?: string;
  /** The filter row's own layout on a computer. */
  className?: string;
  children: ReactNode;
}): JSX.Element {
  const phone = useIsPhone();
  const [open, setOpen] = useState(false);
  if (!phone) return <div className={className}>{children}</div>;
  return (
    <>
      <Button
        variant="secondary"
        className="mb-3"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
      >
        <SlidersHorizontal className="h-4 w-4" aria-hidden />
        {title}
        {active > 0 && (
          <span className="rounded-full bg-primary-600 px-1.5 text-xs font-semibold text-white">
            {active}
          </span>
        )}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={title}
        footer={
          <Button className="w-full" onClick={() => setOpen(false)}>
            Show results
          </Button>
        }
      >
        <div className="flex flex-col gap-4">{children}</div>
      </Modal>
    </>
  );
}
