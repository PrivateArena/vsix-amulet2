import { ComponentType, forwardRef } from 'react';
import { IconBaseProps } from 'react-icons';
import './button.scss';

export type ButtonVariant =
  'ghost' | 'primary' | 'secondary' | 'contained' | 'error' | 'trigger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  startIcon?: ComponentType<IconBaseProps>;
  endIcon?: ComponentType<IconBaseProps>;
  icon?: ComponentType<IconBaseProps>;
  iconPosition?: 'start' | 'end';
  /**
   * A small pill in the icon's corner: the count this button is about (the Pi-packages button
   * wears the number of packages with an update). A string is drawn verbatim — "…" while the
   * counted thing is running — and nothing is drawn for `undefined` or `0`.
   */
  badge?: string | number;
}

const VARIANTS: Record<ButtonVariant, string> = {
  ghost: 'btn-ghost',
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  contained: 'btn-contained',
  error: 'btn-error',
  trigger: 'btn-trigger',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'btn-sm',
  md: 'btn-md',
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    {
      variant = 'ghost',
      size = 'md',
      startIcon: StartIcon,
      endIcon: EndIcon,
      icon: Icon,
      iconPosition = 'start',
      className,
      children,
      disabled,
      type,
      badge,
      ...rest
    },
    ref,
  ) {
    const classes = [
      'btn',
      VARIANTS[variant],
      SIZES[size],
      Icon ? 'btn-icon-only' : '',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <button
        ref={ref}
        type={type ?? 'button'}
        className={classes}
        disabled={disabled}
        {...rest}>
        {Icon ? (
          <>
            <Icon className="btn-icon" />
            {badge !== undefined && badge !== 0 && (
              <span className="btn-badge" aria-hidden="true">
                {badge}
              </span>
            )}
          </>
        ) : (
          <>
            {StartIcon && <StartIcon className="btn-icon" />}
            {children != null && children}
            {EndIcon && <EndIcon className="btn-icon" />}
          </>
        )}
      </button>
    );
  },
);
