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

    const placePopover = () => {
      const trigger = triggerRef.current;
      const popover = popoverRef.current;
      if (!trigger || !popover) return;

      const anchor = trigger.getBoundingClientRect();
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

    placePopover();
    window.addEventListener('resize', placePopover);
    window.addEventListener('scroll', placePopover, true);
    return () => {
      window.removeEventListener('resize', placePopover);
      window.removeEventListener('scroll', placePopover, true);
    };
  }, [open]);

  return { open, triggerRef, popoverRef, handleToggle };
}
