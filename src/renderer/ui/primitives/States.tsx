import { AlertTriangle, Info, RotateCw, TriangleAlert, XCircle } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { UserError } from '../../../shared/errors';
import { errorMessage, errorTitle } from '../../lib/errors';
import { cx } from '../../lib/format';
import { Button } from './Button';

export function Skeleton({
  className,
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}) {
  return <div className={cx('kz-skeleton', className)} style={style} aria-hidden="true" />;
}

/** A list placeholder while data loads; announces itself once to screen readers. */
export function ListSkeleton({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-2 p-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 px-1 py-1">
          <Skeleton className="size-7 rounded-full" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3" style={{ width: `${55 + ((i * 17) % 35)}%` }} />
            <Skeleton className="h-2.5 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  action,
  className,
  size = 'md',
}: {
  icon?: ReactNode;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div
      className={cx(
        'flex flex-col items-center justify-center text-center',
        size === 'sm' ? 'gap-2 px-4 py-8' : 'gap-3 px-6 py-12',
        className,
      )}
    >
      {icon ? <div className="text-fg-3">{icon}</div> : null}
      <div className={cx('font-medium text-fg', size === 'sm' ? 'text-sm' : 'text-base')}>
        {title}
      </div>
      {children ? <div className="max-w-[340px] text-sm text-fg-2">{children}</div> : null}
      {action ? <div className="mt-1 flex flex-wrap justify-center gap-2">{action}</div> : null}
    </div>
  );
}

/** An error in place of content, with a retry that shows its own pending state. */
export function ErrorState({
  error,
  onRetry,
  title,
  className,
  size = 'md',
}: {
  error: UserError | null;
  onRetry?: () => unknown;
  title?: string;
  className?: string;
  size?: 'sm' | 'md';
}) {
  const [pending, setPending] = useState(false);
  const retry = async (): Promise<void> => {
    if (!onRetry) return;
    setPending(true);
    try {
      await onRetry();
    } finally {
      setPending(false);
    }
  };
  return (
    <div role="alert" className={className}>
      <EmptyState
        size={size}
        icon={<TriangleAlert size={size === 'sm' ? 18 : 22} className="text-danger" aria-hidden />}
        title={title ?? errorTitle(error?.code)}
        action={
          onRetry ? (
            <Button
              size="sm"
              icon={<RotateCw size={14} aria-hidden />}
              pending={pending}
              onClick={() => void retry()}
            >
              Try again
            </Button>
          ) : null
        }
      >
        {errorMessage(error)}
      </EmptyState>
    </div>
  );
}

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

const dotTone: Record<Tone, string> = {
  neutral: 'bg-fg-3',
  accent: 'bg-accent',
  success: 'bg-success-solid',
  warning: 'bg-warning-solid',
  danger: 'bg-danger-solid',
};

export function StatusDot({ tone, pulse = false }: { tone: Tone; pulse?: boolean }) {
  return (
    <span className="relative inline-flex size-2 shrink-0" aria-hidden="true">
      {pulse ? (
        <span
          className={cx(
            'kz-ring',
            tone === 'warning'
              ? 'text-warning-solid'
              : tone === 'danger'
                ? 'text-danger-solid'
                : 'text-accent',
          )}
        />
      ) : null}
      <span className={cx('relative size-2 rounded-full', dotTone[tone])} />
    </span>
  );
}

const pillTone: Record<Tone, string> = {
  neutral: 'bg-hover text-fg-2',
  accent: 'bg-accent-soft text-accent-text',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
};

export function Pill({
  tone = 'neutral',
  children,
  icon,
  className,
}: {
  tone?: Tone;
  children: ReactNode;
  icon?: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cx(
        'inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-2xs font-medium whitespace-nowrap',
        pillTone[tone],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}

/** An inline message box: information, a warning, or an error with what to do about it. */
export function Callout({
  tone = 'neutral',
  title,
  children,
  action,
  className,
  icon,
}: {
  tone?: 'neutral' | 'warning' | 'danger' | 'accent';
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
  icon?: ReactNode;
}) {
  const styles = {
    neutral: 'border-line bg-surface text-fg-2',
    accent: 'border-accent/30 bg-accent-soft text-fg',
    warning: 'border-warning-solid/30 bg-warning-soft text-fg',
    danger: 'border-danger-solid/30 bg-danger-soft text-fg',
  }[tone];
  const defaultIcon = {
    neutral: <Info size={16} className="text-fg-3" aria-hidden />,
    accent: <Info size={16} className="text-accent-text" aria-hidden />,
    warning: <AlertTriangle size={16} className="text-warning" aria-hidden />,
    danger: <XCircle size={16} className="text-danger" aria-hidden />,
  }[tone];
  return (
    <div
      role={tone === 'danger' ? 'alert' : undefined}
      className={cx(
        'flex items-start gap-3 rounded-lg border px-3 py-2.5 text-sm',
        styles,
        className,
      )}
    >
      <span className="mt-0.5 shrink-0">{icon ?? defaultIcon}</span>
      <div className="min-w-0 flex-1">
        {title ? <div className="font-medium text-fg">{title}</div> : null}
        {children ? <div className={cx(title ? 'mt-0.5' : '', 'text-fg-2')}>{children}</div> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2 self-center">{action}</div> : null}
    </div>
  );
}
