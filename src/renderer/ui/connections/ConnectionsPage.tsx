import {
  CheckCircle2,
  CircleAlert,
  ExternalLink,
  KeyRound,
  LogIn,
  LogOut,
  Plug,
  RefreshCw,
} from 'lucide-react';
import { lazy, memo, Suspense, useState } from 'react';
import type { UserError } from '../../../shared/errors';
import type { Connection, ProviderInfo } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { cx, formatRelative, plural } from '../../lib/format';
import { useApi, useKozmo } from '../../store/store';
import { useUi } from '../../store/ui';
import { useActions } from '../actions';
import { Button, Spinner } from '../primitives/Button';
import { Input } from '../primitives/Form';
import { Confirm } from '../primitives/Overlay';
import { Callout, EmptyState, Pill, StatusDot, type Tone } from '../primitives/States';
import { PageHeader } from '../settings/PageHeader';

const SignInDialog = lazy(() => import('./SignInDialog'));

/** One card per provider: whether it is connected, and the ways to connect it. */
export default function ConnectionsPage() {
  const providers = useKozmo((s) => s.providers);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title="Connections" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[760px] flex-col gap-6 px-6 pt-6 pb-12">
          <p className="max-w-[560px] text-sm text-fg-2">
            Your bots think with the AI subscriptions and accounts you already have. Connect each
            once; every bot that uses it gets access. Kozmo keeps sign-ins in your system keychain
            and never sees your conversations with the provider.
          </p>
          {providers.length === 0 ? (
            <EmptyState icon={<Plug size={22} aria-hidden />} title="No agents in this build" />
          ) : (
            <ul className="flex flex-col gap-3" aria-label="Providers">
              {providers.map((provider) => (
                <ProviderCard key={provider.id} provider={provider} />
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function connectionTone(
  connection: Connection | undefined,
  available: boolean,
): { label: string; tone: Tone } {
  if (!available) return { label: 'Not available yet', tone: 'neutral' };
  switch (connection?.state) {
    case 'connected':
      return { label: 'Connected', tone: 'success' };
    case 'checking':
      return { label: 'Checking', tone: 'accent' };
    case 'error':
      return { label: 'Needs attention', tone: 'danger' };
    default:
      return { label: 'Not connected', tone: 'neutral' };
  }
}

const methodLabel = {
  subscription: 'Subscription',
  'api-key': 'API key',
  'local-login': 'Signed in on this machine',
} as const;

export const ProviderCard = memo(function ProviderCard({ provider }: { provider: ProviderInfo }) {
  const api = useApi();
  const actions = useActions();
  const connection = useKozmo((s) => s.connections[provider.id]);
  const botCount = useKozmo(
    (s) => s.botOrder.filter((id) => s.bots[id]?.providerId === provider.id).length,
  );
  const toastError = useUi((s) => s.toastError);
  const [keyOpen, setKeyOpen] = useState(false);
  const [signIn, setSignIn] = useState(false);
  const [checking, setChecking] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [signInUnavailable, setSignInUnavailable] = useState<UserError | null>(null);
  const status = connectionTone(connection, provider.available);
  const connected = connection?.state === 'connected';
  const canSubscribe = provider.signInMethods.includes('subscription');
  const canKey = provider.signInMethods.includes('api-key');
  const localOnly =
    provider.signInMethods.length > 0 && provider.signInMethods.every((m) => m === 'local-login');

  const check = async (): Promise<void> => {
    setChecking(true);
    try {
      await api.invoke('connections.check', { providerId: provider.id });
    } catch (error) {
      toastError(asUserError(error));
    } finally {
      setChecking(false);
    }
  };

  return (
    <li
      className={cx(
        'rounded-xl border bg-surface',
        connection?.state === 'error' ? 'border-danger-solid/35' : 'border-line',
      )}
      data-testid="provider-card"
      aria-label={provider.name}
    >
      <div className="flex items-start gap-4 p-4">
        <ProviderGlyph name={provider.name} muted={!provider.available} />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-fg">{provider.name}</h2>
            <Pill
              tone={status.tone}
              icon={
                connection?.state === 'checking' ? (
                  <Spinner size={10} />
                ) : (
                  <StatusDot tone={status.tone} />
                )
              }
            >
              {status.label}
            </Pill>
          </div>
          <p className="text-sm text-fg-2">{provider.description}</p>
          {connected ? (
            <p className="text-xs text-fg-3">
              {connection.method ? methodLabel[connection.method] : 'Connected'}
              {connection.detail ? ` · ${connection.detail}` : ''}
              {connection.checkedAt ? ` · checked ${formatRelative(connection.checkedAt)}` : ''}
            </p>
          ) : null}
          {botCount > 0 ? (
            <p className="text-xs text-fg-3">Used by {plural(botCount, 'bot')}</p>
          ) : null}
        </div>
      </div>

      {!provider.available ? (
        <div className="border-t border-line px-4 py-3 text-sm text-fg-2">
          {provider.unavailableReason ?? 'Kozmo cannot run this agent here yet.'}
        </div>
      ) : (
        <>
          {connection?.state === 'error' && connection.error ? (
            <div className="px-4 pb-3">
              <Callout tone="danger">{connection.error.message}</Callout>
            </div>
          ) : null}
          {signInUnavailable ? (
            <div className="px-4 pb-3">
              <Callout tone="neutral" title="Subscription sign-in is not available yet">
                {signInUnavailable.message}
                {canKey ? ' You can use an API key instead.' : ''}
              </Callout>
            </div>
          ) : null}
          {keyOpen ? <ApiKeyForm provider={provider} onDone={() => setKeyOpen(false)} /> : null}
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
            {connected ? (
              <>
                <Button
                  size="sm"
                  icon={<RefreshCw size={14} aria-hidden />}
                  pending={checking}
                  onClick={() => void check()}
                >
                  Check again
                </Button>
                {localOnly ? null : (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<LogOut size={14} aria-hidden />}
                    onClick={() => setDisconnecting(true)}
                  >
                    Disconnect
                  </Button>
                )}
              </>
            ) : (
              <>
                {canSubscribe ? (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<LogIn size={14} aria-hidden />}
                    onClick={() => setSignIn(true)}
                  >
                    Sign in with your subscription
                  </Button>
                ) : null}
                {canKey && !keyOpen ? (
                  <Button
                    size="sm"
                    variant={canSubscribe ? 'secondary' : 'primary'}
                    icon={<KeyRound size={14} aria-hidden />}
                    onClick={() => setKeyOpen(true)}
                  >
                    Use an API key
                  </Button>
                ) : null}
                {localOnly || connection?.state === 'error' ? (
                  <Button
                    size="sm"
                    icon={<RefreshCw size={14} aria-hidden />}
                    pending={checking}
                    onClick={() => void check()}
                  >
                    Check again
                  </Button>
                ) : null}
              </>
            )}
            {provider.homepage ? (
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                trailing={<ExternalLink size={13} aria-hidden />}
                onClick={() => actions.openExternal(provider.homepage ?? '')}
              >
                About {provider.name}
              </Button>
            ) : null}
          </div>
        </>
      )}
      {signIn ? (
        <Suspense fallback={null}>
          <SignInDialog
            provider={provider}
            onClose={() => setSignIn(false)}
            onUnavailable={(error) => {
              setSignIn(false);
              setSignInUnavailable(error);
            }}
          />
        </Suspense>
      ) : null}
      <Confirm
        open={disconnecting}
        onOpenChange={setDisconnecting}
        tone="primary"
        title={`Disconnect ${provider.name}?`}
        description={
          botCount > 0
            ? `${plural(botCount, 'bot')} using ${provider.name} will not be able to answer until you connect again.`
            : 'Kozmo forgets this sign-in. You can connect again at any time.'
        }
        confirmLabel="Disconnect"
        onConfirm={() =>
          api
            .invoke('connections.disconnect', { providerId: provider.id })
            .catch((e: unknown) => toastError(asUserError(e)))
        }
      />
    </li>
  );
});

function ApiKeyForm({ provider, onDone }: { provider: ProviderInfo; onDone: () => void }) {
  const api = useApi();
  const actions = useActions();
  const toast = useUi((s) => s.toast);
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submit = async (): Promise<void> => {
    if (!key.trim()) {
      setError('Paste your key first.');
      return;
    }
    setPending(true);
    setError(null);
    try {
      await api.invoke('connections.setApiKey', { providerId: provider.id, apiKey: key.trim() });
      setKey('');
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
      className="anim-slide-up flex flex-col gap-2 border-t border-line px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={`key-${provider.id}`} className="text-sm font-medium text-fg">
        {provider.apiKeyLabel ?? 'API key'}
      </label>
      <div className="flex gap-2">
        <Input
          id={`key-${provider.id}`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          autoFocus
          placeholder="Paste the key"
          className="font-mono"
          aria-invalid={error ? true : undefined}
          onChange={(e) => setKey(e.target.value)}
        />
        <Button type="submit" variant="primary" pending={pending}>
          Save key
        </Button>
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
      </div>
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      <p className="text-xs text-fg-2">
        Stored encrypted in your system keychain and only given to this provider’s agent.
        {provider.apiKeyHelpUrl ? (
          <>
            {' '}
            <button
              type="button"
              className="text-accent-text underline underline-offset-2"
              onClick={() => actions.openExternal(provider.apiKeyHelpUrl ?? '')}
            >
              Get a key
            </button>
          </>
        ) : null}
      </p>
    </form>
  );
}

/** A quiet monogram for providers (Kozmo does not ship their logos). */
function ProviderGlyph({ name, muted }: { name: string; muted: boolean }) {
  const letters = name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <span
      aria-hidden
      className={cx(
        'flex size-10 shrink-0 items-center justify-center rounded-lg border border-line text-sm font-semibold',
        muted ? 'bg-hover text-fg-3' : 'bg-sunken text-fg',
      )}
    >
      {letters}
    </span>
  );
}

export function ConnectionSummaryIcon({ state }: { state: Connection['state'] | undefined }) {
  if (state === 'connected') return <CheckCircle2 size={16} className="text-success" aria-hidden />;
  if (state === 'error') return <CircleAlert size={16} className="text-danger" aria-hidden />;
  if (state === 'checking') return <Spinner size={14} />;
  return <Plug size={16} className="text-fg-3" aria-hidden />;
}
