import * as React from 'react';
import { cn } from '@/lib/utils';

export const Accordion = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement> & { type?: string }>(
  ({ className, ...props }, ref) => <div ref={ref} className={cn('accordion', className)} {...props} />,
);
Accordion.displayName = 'Accordion';

export const AccordionItem = React.forwardRef<HTMLDetailsElement, React.DetailsHTMLAttributes<HTMLDetailsElement> & { value?: string }>(
  ({ className, value, ...props }, ref) => <details ref={ref} data-value={value} className={cn('accordion__item', className)} {...props} />,
);
AccordionItem.displayName = 'AccordionItem';

export const AccordionTrigger = React.forwardRef<HTMLElement, React.ComponentPropsWithoutRef<'summary'>>(
  ({ className, children, ...props }, ref) => (
    <summary ref={ref} className={cn('accordion__trigger', className)} {...props}>
      {children}<span className="accordion__chevron" aria-hidden="true">⌄</span>
    </summary>
  ),
);
AccordionTrigger.displayName = 'AccordionTrigger';

export const AccordionContent = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => <div ref={ref} className={cn('accordion__content', className)} {...props} />,
);
AccordionContent.displayName = 'AccordionContent';
