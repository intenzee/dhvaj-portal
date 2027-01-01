import { useEffect, useRef } from 'react';
import { TOUCH_QUERY } from './use-is-phone';

interface Watcher {
  onclose: (() => void) | null;
  destroy: () => void;
}

/**
 * On an Android phone the Back button or gesture closes what is open on top —
 * a sheet, a filing, a document — instead of leaving the screen beneath it.
 * Browsers without CloseWatcher (an iPhone has no such button) do nothing. Asked
 * of the touch screen, not the width: a phone held sideways has the button too,
 * and in a narrow window on a computer Escape would close two layers at once.
 */
export function useBackCloses(open: boolean, onClose: () => void): void {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const Closer = (window as { CloseWatcher?: new () => Watcher }).CloseWatcher;
    if (!open || !Closer || !window.matchMedia?.(TOUCH_QUERY)?.matches) return;
    let watcher: Watcher | null = null;
    const watch = (): void => {
      watcher = new Closer();
      watcher.onclose = () => {
        close.current();
        // Still open (it asked about unsaved work first): the next Back counts too.
        again = setTimeout(watch, 0);
      };
    };
    let again: ReturnType<typeof setTimeout> | undefined;
    watch();
    return () => {
      clearTimeout(again);
      watcher?.destroy();
    };
  }, [open]);
}
