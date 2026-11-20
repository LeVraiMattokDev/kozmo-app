import * as RadixSelect from '@radix-ui/react-select';
import * as RadixSwitch from '@radix-ui/react-switch';
import { Check, ChevronDown } from 'lucide-react';
import {
  forwardRef,
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { cx } from '../../lib/format';

export const fieldClass =
  'field w-full rounded-md border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-fg-3 transition-[border-color,box-shadow] duration-(--dur-fast) hover:border-fg-3/60 focus:border-accent focus:shadow-[0_0_0_3px_var(--accent-soft)] disabled:opacity-60 aria-[invalid=true]:border-danger';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...rest }, ref) {
    return <input ref={ref} className={cx(fieldClass, 'h-ctl', className)} {...rest} />;
  },
);

export const Textarea = forwardRef<
  HTMLTextAreaElement,
  TextareaHTMLAttributes<HTMLTextAreaElement>
>(function Textarea({ className, ...rest }, ref) {
  return (
    <textarea
      ref={ref}
      className={cx(fieldClass, 'resize-none py-2 leading-5', className)}
      {...rest}
    />
  );
});

/** A label, the control, and optional help or error text, wired for screen readers. */
export function Field({
  label,
  hint,
  error,
  children,
  optional = false,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null | undefined;
  optional?: boolean;
  className?: string;
  children: (props: {
    id: string;
    'aria-describedby': string | undefined;
    'aria-invalid': boolean | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ');
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="flex items-baseline gap-2 text-sm font-medium text-fg">
        {label}
        {optional ? <span className="text-xs font-normal text-fg-3">Optional</span> : null}
      </label>
      {children({
        id,
        'aria-describedby': describedBy || undefined,
        'aria-invalid': error ? true : undefined,
      })}
      {error ? (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={hintId} className="text-xs text-fg-2">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className="text-sm font-medium text-fg">
          {label}
        </label>
        {description ? (
          <p id={`${id}-d`} className="mt-0.5 text-xs text-fg-2">
            {description}
          </p>
        ) : null}
      </div>
      <RadixSwitch.Root
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-describedby={description ? `${id}-d` : undefined}
        className="relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full bg-line-strong transition-colors duration-(--dur-fast) data-[state=checked]:bg-accent disabled:opacity-50"
      >
        <RadixSwitch.Thumb className="block size-4 translate-x-0.5 rounded-full bg-white shadow-sm transition-transform duration-(--dur-fast) data-[state=checked]:translate-x-[18px]" />
      </RadixSwitch.Root>
    </div>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  description?: string | null;
  disabled?: boolean;
  disabledReason?: string | null;
  icon?: ReactNode;
}

export function Select({
  value,
  onValueChange,
  options,
  placeholder,
  id,
  className,
  disabled,
  ...aria
}: {
  value: string;
  onValueChange: (value: string) => void;
  options: readonly SelectOption[];
  placeholder?: string;
  id?: string;
  className?: string;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-describedby'?: string | undefined;
  'aria-invalid'?: boolean | undefined;
}) {
  const selected = options.find((o) => o.value === value);
  return (
    <RadixSelect.Root value={value} onValueChange={onValueChange} disabled={disabled}>
      <RadixSelect.Trigger
        id={id}
        className={cx(
          fieldClass,
          'flex h-ctl items-center justify-between gap-2 text-left data-[placeholder]:text-fg-3',
          className,
        )}
        aria-label={aria['aria-label']}
        aria-describedby={aria['aria-describedby']}
        aria-invalid={aria['aria-invalid']}
      >
        <span className="flex min-w-0 items-center gap-2 truncate">
          {selected?.icon}
          <RadixSelect.Value placeholder={placeholder} />
        </span>
        <RadixSelect.Icon>
          <ChevronDown size={14} className="text-fg-3" aria-hidden />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={4}
          collisionPadding={8}
          className="kz-pop z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) overflow-hidden rounded-lg border border-line bg-raised p-1 shadow-(--shadow-pop)"
        >
          <RadixSelect.Viewport>
            {options.map((option) => (
              <RadixSelect.Item
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className="relative flex cursor-default items-start gap-2 rounded-md py-1.5 pr-8 pl-2 text-sm text-fg outline-none select-none data-[disabled]:text-fg-3 data-[highlighted]:bg-selected"
              >
                {option.icon ? <span className="mt-0.5">{option.icon}</span> : null}
                <span className="flex min-w-0 flex-col">
                  <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
                  {option.disabled && option.disabledReason ? (
                    <span className="text-xs text-fg-3">{option.disabledReason}</span>
                  ) : option.description ? (
                    <span className="text-xs text-fg-2">{option.description}</span>
                  ) : null}
                </span>
                <RadixSelect.ItemIndicator className="absolute top-2 right-2 text-accent-text">
                  <Check size={14} aria-hidden />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}

/** A row of mutually exclusive choices (a radio group that looks like a segmented control). */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  size = 'md',
  fill = false,
}: {
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string; icon?: ReactNode }[];
  label: string;
  size?: 'sm' | 'md';
  /** Takes the full width, with segments of equal size. */
  fill?: boolean;
}) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cx(
        'rounded-lg border border-line bg-sunken p-0.5',
        fill ? 'flex w-full' : 'inline-flex',
      )}
    >
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <label
            key={option.value}
            className={cx(
              'relative flex items-center gap-1.5 rounded-md font-medium transition-colors duration-(--dur-fast) has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-(--focus)',
              size === 'sm' ? 'h-6 px-2.5 text-xs' : 'h-7 px-3 text-sm',
              fill && 'flex-1 justify-center',
              checked ? 'bg-surface text-fg shadow-sm' : 'text-fg-2 hover:text-fg',
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={checked}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {option.icon}
            {option.label}
          </label>
        );
      })}
    </div>
  );
}

/** Large radio rows with a title and one line of explanation each. */
export function ChoiceList<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (value: T) => void;
  label: string;
  options: readonly {
    value: T;
    title: string;
    description: ReactNode;
    icon?: ReactNode;
    disabled?: boolean;
    badge?: ReactNode;
  }[];
}) {
  const name = useId();
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-2">
      {options.map((option) => {
        const checked = option.value === value;
        return (
          <label
            key={option.value}
            className={cx(
              'flex items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors duration-(--dur-fast) has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-(--focus)',
              checked ? 'border-accent bg-accent-soft' : 'border-line hover:bg-hover',
              option.disabled && 'opacity-55',
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={checked}
              disabled={option.disabled}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            <span
              aria-hidden
              className={cx(
                'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                checked ? 'border-accent bg-accent' : 'border-line-strong bg-surface',
              )}
            >
              {checked ? <span className="size-1.5 rounded-full bg-white" /> : null}
            </span>
            {option.icon ? <span className="mt-0.5 text-fg-2">{option.icon}</span> : null}
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="flex items-center gap-2 text-sm font-medium text-fg">
                {option.title}
                {option.badge}
              </span>
              <span className="text-xs text-fg-2">{option.description}</span>
            </span>
          </label>
        );
      })}
    </div>
  );
}
