import * as AlertDialog from '@radix-ui/react-alert-dialog';
import * as Dialog from '@radix-ui/react-dialog';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { X } from 'lucide-react';
import { useRef, useState, type ReactNode, type RefObject } from 'react';
import { useUi } from '../../store/ui';
import { cx } from '../../lib/format';
import { Button, IconButton, Kbd } from './Button';
import { Input } from './Form';

function rememberFocus(returnTo: RefObject<HTMLElement | null>): void {
  const previous = document.activeElement;
  returnTo.current = previous instanceof HTMLElement ? previous : null;
}

/**
 * Radix returns focus only to a `Dialog.Trigger`, and these dialogs are opened from code: focus
 * goes back to where it was, or to the message box when that is gone (the command palette).
 */
function restoreFocus(event: Event, returnTo: RefObject<HTMLElement | null>): void {
  event.preventDefault();
  const target = returnTo.current;
  returnTo.current = null;
  if (target?.isConnected && target !== document.body) target.focus();
  else useUi.getState().focusComposer();
}

/** A modal dialog: focus is trapped inside and returns to the trigger on close. */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
  className,
  hideClose = false,
  onOpenAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  className?: string;
  hideClose?: boolean;
  onOpenAutoFocus?: (event: Event) => void;
}) {
  const returnTo = useRef<HTMLElement | null>(null);
  const width = {
    sm: 'max-w-[420px]',
    md: 'max-w-[520px]',
    lg: 'max-w-[680px]',
    xl: 'max-w-[860px]',
    '2xl': 'max-w-[1040px]',
  }[size];
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="kz-overlay fixed inset-0 z-40 bg-(--scrim)" />
        <Dialog.Content
          onOpenAutoFocus={(event) => {
            rememberFocus(returnTo);
            if (onOpenAutoFocus) {
              onOpenAutoFocus(event);
              return;
            }
            // With nothing to fill in, the dialog itself takes focus: focusing its close button
            // would open that button's tooltip, and Escape would close the tooltip first.
            const content = event.currentTarget;
            if (
              content instanceof HTMLElement &&
              !content.querySelector(
                'input, textarea, select, button:not([data-dialog-close]), a[href], [tabindex="0"]',
              )
            ) {
              event.preventDefault();
              content.focus();
            }
          }}
          onCloseAutoFocus={(event) => restoreFocus(event, returnTo)}
          className={cx(
            'kz-pop fixed top-1/2 left-1/2 z-40 flex max-h-[calc(100vh-48px)] focus:outline-none w-[calc(100vw-32px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-clip rounded-xl border border-line bg-raised shadow-(--shadow-pop)',
            width,
            className,
          )}
        >
          <div className="flex items-start gap-4 pt-5 pr-14 pb-3 pl-6">
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-lg font-semibold tracking-[-0.01em] text-fg">
                {title}
              </Dialog.Title>
              {description ? (
                <Dialog.Description className="mt-1 text-sm text-fg-2">
                  {description}
                </Dialog.Description>
              ) : (
                <Dialog.Description className="sr-only">{title}</Dialog.Description>
              )}
            </div>
          </div>
          {children ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-5">{children}</div>
          ) : null}
          {footer ? (
            <div className="flex items-center justify-end gap-2 border-t border-line bg-surface/50 px-6 py-3">
              {footer}
            </div>
          ) : null}
          {hideClose ? null : (
            <Dialog.Close asChild>
              <IconButton
                label="Close"
                size="sm"
                className="absolute top-4 right-4"
                data-dialog-close
              >
                <X size={16} aria-hidden />
              </IconButton>
            </Dialog.Close>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Asks before something that cannot be undone. With `confirmText`, the person types it to
 * enable the button (used for erasing a computer).
 */
export function Confirm({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
  tone = 'danger',
  confirmText,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description: ReactNode;
  confirmLabel: string;
  onConfirm: () => unknown;
  tone?: 'danger' | 'primary';
  confirmText?: string;
  children?: ReactNode;
}) {
  const [typed, setTyped] = useState('');
  const returnTo = useRef<HTMLElement | null>(null);
  const [pending, setPending] = useState(false);
  const ready = confirmText === undefined || typed.trim() === confirmText;
  const confirm = async (): Promise<void> => {
    setPending(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } finally {
      setPending(false);
    }
  };
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) setTyped('');
        onOpenChange(next);
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="kz-overlay fixed inset-0 z-50 bg-(--scrim)" />
        <AlertDialog.Content
          onOpenAutoFocus={() => rememberFocus(returnTo)}
          onCloseAutoFocus={(event) => restoreFocus(event, returnTo)}
          className="kz-pop fixed top-1/2 left-1/2 z-50 w-[calc(100vw-32px)] max-w-[440px] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-line bg-raised p-6 shadow-(--shadow-pop)"
        >
          <AlertDialog.Title className="text-lg font-semibold tracking-[-0.01em] text-fg">
            {title}
          </AlertDialog.Title>
          <AlertDialog.Description asChild>
            <div className="mt-2 text-sm text-fg-2">{description}</div>
          </AlertDialog.Description>
          {children}
          {confirmText !== undefined ? (
            <label className="mt-4 block text-sm text-fg-2">
              Type <span className="font-medium text-fg">{confirmText}</span> to confirm
              <Input
                className="mt-1.5"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          ) : null}
          <div className="mt-6 flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button variant="ghost">Cancel</Button>
            </AlertDialog.Cancel>
            <Button
              variant={tone === 'danger' ? 'danger' : 'primary'}
              disabled={!ready}
              pending={pending}
              onClick={() => void confirm()}
            >
              {confirmLabel}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

export const MenuRoot = Menu.Root;
export const MenuTrigger = Menu.Trigger;

export function MenuContent({
  children,
  align = 'end',
  side = 'bottom',
  className,
}: {
  children: ReactNode;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
}) {
  return (
    <Menu.Portal>
      <Menu.Content
        align={align}
        side={side}
        sideOffset={4}
        collisionPadding={8}
        className={cx(
          'kz-pop z-50 min-w-[200px] rounded-lg border border-line bg-raised p-1 shadow-(--shadow-pop)',
          className,
        )}
      >
        {children}
      </Menu.Content>
    </Menu.Portal>
  );
}

export function MenuItem({
  children,
  icon,
  shortcut,
  onSelect,
  tone = 'default',
  disabled,
}: {
  children: ReactNode;
  icon?: ReactNode;
  shortcut?: string;
  onSelect: () => void;
  tone?: 'default' | 'danger';
  disabled?: boolean;
}) {
  return (
    <Menu.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cx(
        'flex h-8 cursor-default items-center gap-2.5 rounded-md px-2 text-sm outline-none select-none data-[disabled]:opacity-45',
        tone === 'danger'
          ? 'text-danger data-[highlighted]:bg-danger-soft'
          : 'text-fg data-[highlighted]:bg-selected',
      )}
    >
      <span className={cx('flex w-4 justify-center', tone === 'danger' ? '' : 'text-fg-2')}>
        {icon}
      </span>
      <span className="flex-1">{children}</span>
      {shortcut ? <Kbd combo={shortcut} subtle /> : null}
    </Menu.Item>
  );
}

export function MenuSeparator() {
  return <Menu.Separator className="my-1 h-px bg-line" />;
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return (
    <Menu.Label className="px-2 pt-1.5 pb-1 text-2xs font-medium tracking-wide text-fg-3 uppercase">
      {children}
    </Menu.Label>
  );
}
