import { useState } from 'react';
import type { ProviderInfo } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { cx } from '../../lib/format';
import { useApi } from '../../store/store';
import { useUi } from '../../store/ui';
import { Button } from '../primitives/Button';
import { Input } from '../primitives/Form';

/** For subscriptions whose token can be pasted: the token the provider's sign-in printed. */
export function TokenForm({
  provider,
  onDone,
  compact = false,
}: {
  provider: ProviderInfo;
  onDone: () => void;
  compact?: boolean;
}) {
  const api = useApi();
  const toast = useUi((s) => s.toast);
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submit = async (): Promise<void> => {
    if (!token.trim()) {
      setError('Paste the token first.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await api.invoke('connections.setSubscriptionToken', {
        providerId: provider.id,
        token: token.trim(),
      });
      setToken('');
      toast({ tone: 'success', title: `${provider.name} connected` });
      onDone();
    } catch (e) {
      setError(asUserError(e).message);
    } finally {
      setPending(false);
    }
  };
  return (
    <form
      className={cx(
        'anim-slide-up flex flex-col gap-2',
        compact ? '' : 'border-t border-line px-4 py-3',
      )}
      data-testid="token-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={`token-${provider.id}`} className="text-sm font-medium text-fg">
        Token from {provider.name}
      </label>
      <div className="flex gap-2">
        <Input
          id={`token-${provider.id}`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          autoFocus={!compact}
          placeholder="Paste the token it printed"
          className="font-mono"
          aria-invalid={error ? true : undefined}
          onChange={(e) => setToken(e.target.value)}
        />
        <Button type="submit" variant="primary" pending={pending}>
          Save token
        </Button>
        {compact ? null : (
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        )}
      </div>
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      <p className="text-xs text-fg-2">
        Run <span className="font-mono text-fg">claude setup-token</span> where you are signed in,
        or use the sign-in here, then paste the token it prints. Kozmo keeps it encrypted on this
        machine and gives it only to {provider.name}.
      </p>
    </form>
  );
}
