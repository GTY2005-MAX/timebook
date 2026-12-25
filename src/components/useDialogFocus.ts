import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

let openDialogCount = 0;

export function useDialogFocus(
  panel: RefObject<HTMLElement>,
  initial: RefObject<HTMLElement>,
  onClose: () => void,
  active = true,
) {
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!active) return;
    const root = document.getElementById('root');
    openDialogCount += 1;
    if (root) root.inert = true;
    initial.current?.focus();
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        close.current();
        return;
      }
      if (event.key !== 'Tab' || !panel.current) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      )].filter((item) => item.tabIndex >= 0);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (
        (event.shiftKey && document.activeElement === first) ||
        (!event.shiftKey && document.activeElement === last) ||
        !panel.current.contains(document.activeElement)
      ) {
        event.preventDefault();
        (event.shiftKey && document.activeElement === first ? last : first).focus();
      }
    }
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      openDialogCount = Math.max(0, openDialogCount - 1);
      if (root) root.inert = openDialogCount > 0;
    };
  }, [active, initial, panel]);
}
