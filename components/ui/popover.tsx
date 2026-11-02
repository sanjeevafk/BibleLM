import * as React from 'react';
import { cn } from '@/lib/utils';

type PopoverContextValue = {
  open: boolean;
  toggle: () => void;
  close: () => void;
  contentId: string;
  rootRef: React.RefObject<HTMLDivElement | null>;
};

const PopoverContext = React.createContext<PopoverContextValue | null>(null);

function usePopover(): PopoverContextValue {
  const value = React.useContext(PopoverContext);
  if (!value) throw new Error('Popover components must be rendered inside Popover.');
  return value;
}

export function Popover({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const contentId = React.useId();
  const close = React.useCallback(() => setOpen(false), []);
  const toggle = React.useCallback(() => setOpen((value) => !value), []);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      close();
      rootRef.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [close, open]);

  const value = React.useMemo(() => ({ open, toggle, close, contentId, rootRef }), [open, toggle, close, contentId]);
  return (
    <PopoverContext.Provider value={value}>
      <div className="popover" ref={rootRef}>{children}</div>
    </PopoverContext.Provider>
  );
}

export function PopoverTrigger({
  children,
  asChild = false,
  className,
}: {
  children: React.ReactNode;
  asChild?: boolean;
  className?: string;
}) {
  const { open, toggle, contentId } = usePopover();
  const triggerProps = {
    'aria-expanded': open,
    'aria-controls': contentId,
    'aria-haspopup': 'dialog' as const,
    onClick: (event: React.MouseEvent<HTMLElement>) => {
      if (asChild && React.isValidElement(children)) {
        (children.props as React.HTMLAttributes<HTMLElement>).onClick?.(event as never);
      }
      if (!event.defaultPrevented) toggle();
    },
  };

  if (asChild && React.isValidElement(children)) {
    const child = children as React.ReactElement<React.HTMLAttributes<HTMLElement>>;
    return React.cloneElement(child, {
      ...triggerProps,
      className: cn(child.props.className, className),
    });
  }
  return <button type="button" className={cn('popover__trigger', className)} {...triggerProps}>{children}</button>;
}

export function PopoverContent({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const { open, contentId } = usePopover();
  if (!open) return null;
  return <div id={contentId} role="dialog" className={cn('popover__content', className)}>{children}</div>;
}
