import { ArrowRight, Check, Laptop } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { Avatar as AvatarLook, FirstRunStep } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { cx } from '../../lib/format';
import { useApi, useKozmo } from '../../store/store';
import { useUi } from '../../store/ui';
import { Avatar } from '../bots/Avatar';
import { ProviderCard } from '../connections/ConnectionsPage';
import { Button } from '../primitives/Button';
import { EngineCard } from '../settings/EngineCard';

const steps: { id: FirstRunStep; title: string }[] = [
  { id: 'engine', title: 'Computers' },
  { id: 'connection', title: 'Connect' },
  { id: 'bot', title: 'First bot' },
];

const mascot: AvatarLook = { body: 'round', face: 'smile', palette: 'ocean', accessory: 'none' };

/**
 * Three steps, each skippable: a container engine (or this machine instead), a subscription,
 * and the first bot. Shown only to people without bots, until finished or skipped.
 */
export default function FirstRun() {
  const api = useApi();
  const firstRun = useKozmo((s) => s.firstRun);
  const engine = useKozmo((s) => s.engine);
  const providers = useKozmo((s) => s.providers);
  const anyConnected = useKozmo((s) =>
    Object.values(s.connections).some(
      (c) => c.state === 'connected' && s.providers.find((p) => p.id === c.providerId)?.available,
    ),
  );
  const toastError = useUi((s) => s.toastError);
  const setEditor = useUi((s) => s.setEditor);
  const dismiss = useUi((s) => s.dismissFirstRun);
  const initial = Math.max(
    0,
    steps.findIndex((s) => firstRun?.steps[s.id] === 'pending'),
  );
  const [index, setIndex] = useState(initial);
  const [pending, setPending] = useState(false);
  const step = steps[index] ?? steps[0];

  const mark = async (id: FirstRunStep, state: 'done' | 'skipped'): Promise<void> => {
    try {
      await api.invoke('firstRun.setStep', { step: id, state });
    } catch (error) {
      toastError(asUserError(error));
    }
  };

  const next = async (state: 'done' | 'skipped'): Promise<void> => {
    if (!step) return;
    setPending(true);
    await mark(step.id, state);
    setPending(false);
    if (index < steps.length - 1) setIndex(index + 1);
  };

  const skipAll = async (): Promise<void> => {
    setPending(true);
    for (const s of steps) if (firstRun?.steps[s.id] === 'pending') await mark(s.id, 'skipped');
    setPending(false);
    dismiss();
  };

  // Move focus to the step heading when the step changes.
  useEffect(() => {
    document.getElementById('first-run-step')?.focus();
  }, [index]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-run-title"
      data-testid="first-run"
      className="anim-fade-in fixed inset-0 z-40 flex flex-col overflow-y-auto bg-bg"
    >
      <div className="drag-region flex h-header shrink-0 items-center justify-end px-4">
        <Button variant="ghost" size="sm" onClick={() => void skipAll()} disabled={pending}>
          Skip setup
        </Button>
      </div>
      <div className="mx-auto flex w-full max-w-[600px] flex-1 flex-col px-6 pt-[4vh] pb-12">
        <div className="flex flex-col items-center text-center">
          <Avatar avatar={mascot} size={72} mood={index === 2 ? 'working' : 'idle'} />
          <h1
            id="first-run-title"
            className="mt-4 text-3xl font-semibold tracking-[-0.02em] text-fg"
          >
            Welcome to Kozmo
          </h1>
          <p className="mt-2 max-w-[440px] text-base text-fg-2">
            A small team of bots, each with its own computer. Three quick steps, and you can skip
            any of them.
          </p>
        </div>

        <ol className="mt-8 flex items-center justify-center gap-2" aria-label="Setup steps">
          {steps.map((s, i) => {
            const state = firstRun?.steps[s.id];
            const done = state === 'done' || state === 'skipped';
            return (
              <li key={s.id} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setIndex(i)}
                  aria-current={i === index ? 'step' : undefined}
                  className={cx(
                    'flex h-7 items-center gap-2 rounded-full px-2.5 text-xs font-medium transition-colors duration-(--dur-fast)',
                    i === index ? 'bg-selected text-fg' : 'text-fg-3 hover:text-fg-2',
                  )}
                >
                  <span
                    className={cx(
                      'flex size-4 items-center justify-center rounded-full text-2xs tnum',
                      done
                        ? 'bg-accent text-white'
                        : i === index
                          ? 'bg-fg text-bg'
                          : 'border border-line-strong',
                    )}
                  >
                    {done ? <Check size={10} strokeWidth={3} aria-hidden /> : i + 1}
                  </span>
                  {s.title}
                  {done ? <span className="sr-only">(finished)</span> : null}
                </button>
                {i < steps.length - 1 ? (
                  <span className="h-px w-6 bg-line-strong" aria-hidden />
                ) : null}
              </li>
            );
          })}
        </ol>

        <section
          className="anim-slide-up mt-8 flex flex-col gap-4"
          key={step?.id}
          aria-labelledby="first-run-step"
        >
          {step?.id === 'engine' ? (
            <Step
              title="Give each bot its own computer"
              text="Kozmo runs every bot in an isolated computer on this machine, using a container engine such as Docker or Podman. A bot can only touch its own computer and the folders you share with it."
            >
              <EngineCard engine={engine} compact />
              <div className="flex items-start gap-3 rounded-xl border border-dashed border-line-strong px-4 py-3 text-sm">
                <Laptop size={16} className="mt-0.5 shrink-0 text-fg-3" aria-hidden />
                <p className="text-fg-2">
                  No engine? Bots can also work directly on this machine, in a folder, with no
                  isolation. You choose for each bot when you make it.
                </p>
              </div>
            </Step>
          ) : step?.id === 'connection' ? (
            <Step
              title="Connect a subscription"
              text="Bots think with the AI subscriptions you already have. Connect one now, or later from Connections."
            >
              <ul className="flex flex-col gap-3" aria-label="Providers">
                {providers.map((provider) => (
                  <ProviderCard key={provider.id} provider={provider} />
                ))}
              </ul>
            </Step>
          ) : (
            <Step
              title="Make your first bot"
              text="Give it a face, a name and a job. It gets its own computer and is ready to talk."
            >
              <div className="flex flex-col items-center gap-4 rounded-xl border border-line bg-surface px-6 py-8 text-center">
                <div className="flex -space-x-2">
                  {(['ember', 'moss', 'iris'] as const).map((palette, i) => (
                    <span key={palette} className="rounded-full bg-surface p-1">
                      <Avatar
                        avatar={{
                          body: (['round', 'tall', 'square'] as const)[i] ?? 'round',
                          face: (['curious', 'focus', 'cheeky'] as const)[i] ?? 'smile',
                          palette,
                          accessory: (['glasses', 'headset', 'none'] as const)[i] ?? 'none',
                        }}
                        size={44}
                      />
                    </span>
                  ))}
                </div>
                <Button variant="primary" size="lg" onClick={() => setEditor({ mode: 'create' })}>
                  Make a bot
                </Button>
              </div>
            </Step>
          )}
        </section>

        <div className="mt-8 flex items-center justify-between">
          <Button
            variant="ghost"
            disabled={index === 0}
            onClick={() => setIndex(Math.max(0, index - 1))}
          >
            Back
          </Button>
          <div className="flex gap-2">
            {index < steps.length - 1 ? (
              <>
                <Button variant="ghost" disabled={pending} onClick={() => void next('skipped')}>
                  Skip this step
                </Button>
                <Button
                  variant="primary"
                  pending={pending}
                  trailing={<ArrowRight size={14} aria-hidden />}
                  onClick={() =>
                    void next(
                      (step?.id === 'engine' && engine?.state === 'found') ||
                        (step?.id === 'connection' && anyConnected)
                        ? 'done'
                        : 'skipped',
                    )
                  }
                >
                  Continue
                </Button>
              </>
            ) : (
              <Button variant="ghost" disabled={pending} onClick={() => void skipAll()}>
                I will do it later
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Step({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <>
      <div>
        <h2
          id="first-run-step"
          tabIndex={-1}
          className="text-xl font-semibold tracking-[-0.01em] text-fg focus:outline-none"
        >
          {title}
        </h2>
        <p className="mt-1 text-sm text-fg-2">{text}</p>
      </div>
      {children}
    </>
  );
}
