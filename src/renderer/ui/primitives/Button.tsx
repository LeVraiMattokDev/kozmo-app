import * as Tooltip from '@radix-ui/react-tooltip';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cx } from '../../lib/format';
import { ariaKeys, comboKeys } from '../../lib/shortcuts';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-ghost';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

const variants: Record<ButtonVariant, string> = {
  primary:
    'bg-accent text-accent-fg hover:bg-accent-hover disabled:bg-accent/45 disabled:text-accent-fg/80',
  secondary:
    'bg-surface text-fg border border-line-strong hover:bg-selected disabled:text-fg-3 disabled:bg-surface',
  ghost: 'text-fg-2 hover:text-fg hover:bg-hover disabled:text-fg-3 disabled:bg-transparent',
  danger: 'bg-danger-solid text-white hover:brightness-110 disabled:opacity-50',
  'danger-ghost': 'text-danger hover:bg-danger-soft disabled:opacity-50',
};

const sizes: Record<ButtonSize, string> = {
  xs: 'h-ctl-xs px-2 text-xs gap-1 rounded-sm',
  sm: 'h-ctl-sm px-2.5 text-sm gap-1.5 rounded-md',
  md: 'h-ctl px-3 text-sm gap-2 rounded-md',
  lg: 'h-ctl-lg px-4 text-base gap-2 rounded-lg',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner and blocks clicks while an action runs. */
  pending?: boolean;
  icon?: ReactNode;
  trailing?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'secondary',
    size = 'md',
    pending = false,
    icon,
    trailing,
    className,
    children,
    disabled,
    type = 'button',
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled === true || pending}
      aria-busy={pending || undefined}
      className={cx(
        'inline-flex shrink-0 items-center justify-center font-medium whitespace-nowrap select-none',
        'transition-[background-color,color,opacity,filter] duration-(--dur-fast) disabled:cursor-not-allowed',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {pending ? <Spinner size={size === 'lg' ? 16 : 14} /> : icon}
      {children}
      {trailing}
    </button>
  );
});

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Accessible name, also shown as a tooltip. */
  label: string;
  /** Keyboard shortcut shown in the tooltip, for example `Mod+J`. */
  shortcut?: string;
  size?: 'xs' | 'sm' | 'md';
  active?: boolean;
  tooltipSide?: 'top' | 'bottom' | 'left' | 'right';
  pending?: boolean;
  tone?: 'default' | 'danger';
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    label,
    shortcut,
    size = 'md',
    active = false,
    tooltipSide = 'bottom',
    className,
    children,
    type = 'button',
    pending = false,
    tone = 'default',
    disabled,
    ...rest
  },
  ref,
) {
  const button = (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      aria-keyshortcuts={shortcut ? ariaKeys(shortcut) : undefined}
      disabled={disabled === true || pending}
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-md transition-[background-color,color] duration-(--dur-fast)',
        'disabled:cursor-not-allowed disabled:opacity-45',
        size === 'xs' ? 'size-6' : size === 'sm' ? 'size-ctl-sm' : 'size-ctl',
        tone === 'danger'
          ? 'text-fg-2 hover:bg-danger-soft hover:text-danger'
          : active
            ? 'bg-selected text-fg'
            : 'text-fg-2 hover:bg-hover hover:text-fg',
        className,
      )}
      {...rest}
    >
      {pending ? <Spinner size={14} /> : children}
    </button>
  );
  return (
    <Tip label={label} shortcut={shortcut} side={tooltipSide}>
      {button}
    </Tip>
  );
});

export function Tip({
  label,
  shortcut,
  side = 'bottom',
  children,
}: {
  label: ReactNode;
  shortcut?: string | undefined;
  side?: 'top' | 'bottom' | 'left' | 'right';
  children: ReactNode;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className="kz-pop z-50 flex items-center gap-2 rounded-md border border-line bg-raised px-2 py-1 text-xs text-fg shadow-(--shadow-pop)"
        >
          {label}
          {shortcut ? <Kbd combo={shortcut} subtle /> : null}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function Kbd({
  combo,
  subtle = false,
  onAccent = false,
}: {
  combo: string;
  subtle?: boolean;
  onAccent?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-hidden="true">
      {comboKeys(combo).map((key, index) => (
        <kbd
          key={index}
          className={cx(
            'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-xs px-1 font-sans text-2xs font-medium',
            onAccent
              ? 'bg-white/20 text-white'
              : subtle
                ? 'bg-hover text-fg-2'
                : 'border border-line bg-surface text-fg-2',
          )}
        >
          {key}
        </kbd>
      ))}
    </span>
  );
}

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      className={cx('anim-spin shrink-0', className)}
      aria-hidden="true"
    >
      <circle
        cx="8"
        cy="8"
        r="6.25"
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.2"
        strokeWidth="1.75"
      />
      <path
        d="M8 1.75 A6.25 6.25 0 0 1 14.25 8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}
