import * as React from 'react';
import { cn } from '@/lib/utils';

export type ButtonVariant = 'default' | 'destructive' | 'outline' | 'secondary' | 'ghost' | 'link';
export type ButtonSize = 'default' | 'sm' | 'lg' | 'icon';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  asChild?: boolean;
}

const variantClasses: Record<ButtonVariant, string> = {
  default: 'button--primary',
  destructive: 'button--danger',
  outline: 'button--outline',
  secondary: 'button--secondary',
  ghost: 'button--ghost',
  link: 'button--link',
};

const sizeClasses: Record<ButtonSize, string> = {
  default: 'button--medium',
  sm: 'button--small',
  lg: 'button--large',
  icon: 'button--icon',
};

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = 'default', size = 'default', asChild = false, children, ...props },
  ref,
) {
  const classes = cn('button', variantClasses[variant], sizeClasses[size], className);
  if (asChild && React.isValidElement(children)) {
    const child = children as React.ReactElement<{ className?: string }>;
    return React.cloneElement(child, {
      ...props,
      className: cn(classes, child.props.className),
    } as React.HTMLAttributes<HTMLElement>);
  }
  return <button ref={ref} className={classes} {...props}>{children}</button>;
});
