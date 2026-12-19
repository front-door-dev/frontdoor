import { forwardRef, type ButtonHTMLAttributes } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'danger';
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'primary', loading, className, type = 'button', ...props }, ref) {
  return <button ref={ref} type={type} data-variant={variant} disabled={loading} className={className} {...props} />;
});
