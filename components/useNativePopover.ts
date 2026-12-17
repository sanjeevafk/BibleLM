import { useCallback, useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';

export function useNativePopover() {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const handleToggle = useCallback((event: SyntheticEvent<HTMLDivElement>) => {
    setOpen(event.currentTarget.matches(':popover-open'));
  }, []);

  useLayoutEffect(() => {
    if (!open) return;

    let rafId: number | null = null;
    const placePopover = () => {
      const trigger = triggerRef.current;
      const popover = popoverRef.current;
      if (!trigger || !popover) return;

      const anchor = trigger.getBoundingClientRect();
      // Hide/close detached floating popovers when the anchor scrolls off-screen.
      if (anchor.bottom < 0 || anchor.top > window.innerHeight) {
        popover.hidePopover?.();
        return;
      }

      const panel = popover.getBoundingClientRect();
      const margin = 8;
      const gap = 6;
      const maxLeft = Math.max(margin, window.innerWidth - panel.width - margin);
      const left = Math.min(Math.max(margin, anchor.left), maxLeft);
      const below = anchor.bottom + gap;
      const top = below + panel.height <= window.innerHeight - margin
        ? below
        : Math.max(margin, anchor.top - panel.height - gap);

      popover.style.left = `${left}px`;
      popover.style.top = `${top}px`;
    };

    const schedulePlace = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        placePopover();
      });
    };

    placePopover();
    window.addEventListener('resize', schedulePlace, { passive: true });
    window.addEventListener('scroll', schedulePlace, { capture: true, passive: true });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', schedulePlace);
      window.removeEventListener('scroll', schedulePlace, true);
    };
  }, [open]);

  return { open, triggerRef, popoverRef, handleToggle };
}
