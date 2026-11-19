import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useEffect } from 'react';
import { cx } from '../../lib/format';
import { useUi, type Toast } from '../../store/ui';
import { IconButton } from '../primitives/Button';

/** Short messages after actions. Errors stay longer and are announced assertively. */
export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-4"
      aria-live="polite"
    >
      {toasts.map((toast) => (
        <ToastView key={toast.id} toast={toast} />
      ))}
    </div>
  );
}

function ToastView({ toast }: { toast: Toast }) {
  const dismiss = useUi((s) => s.dismissToast);
  useEffect(() => {
    const timer = setTimeout(() => dismiss(toast.id), toast.tone === 'error' ? 8000 : 5000);
    return () => clearTimeout(timer);
  }, [toast.id, toast.tone, dismiss]);
  const icon =
    toast.tone === 'error' ? (
      <XCircle size={16} className="text-danger" aria-hidden />
    ) : toast.tone === 'success' ? (
      <CheckCircle2 size={16} className="text-success" aria-hidden />
    ) : (
      <Info size={16} className="text-fg-3" aria-hidden />
    );
  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      data-testid={toast.tone === 'error' ? 'error-toast' : 'toast'}
      className={cx(
        'anim-slide-up pointer-events-auto flex w-full max-w-[440px] items-start gap-3 rounded-xl border bg-raised py-2.5 pr-2 pl-3.5 shadow-(--shadow-pop)',
        toast.tone === 'error' ? 'border-danger-solid/35' : 'border-line',
      )}
    >
      <span className="mt-0.5">{icon}</span>
      <div className="min-w-0 flex-1 text-sm">
        <div className="font-medium text-fg">{toast.title}</div>
        {toast.message ? <div className="mt-0.5 text-fg-2">{toast.message}</div> : null}
      </div>
      {toast.action ? (
        <button
          type="button"
          className="h-7 shrink-0 rounded-md px-2 text-sm font-medium text-accent-text hover:bg-accent-soft"
          onClick={() => {
            toast.action?.run();
            dismiss(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      ) : null}
      <IconButton label="Dismiss" size="xs" onClick={() => dismiss(toast.id)}>
        <X size={14} aria-hidden />
      </IconButton>
    </div>
  );
}
