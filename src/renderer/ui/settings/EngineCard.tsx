import { Box, CheckCircle2, CircleAlert, RefreshCw, ShieldCheck } from 'lucide-react';
import { useEffect } from 'react';
import type { AppInfo, EngineAttempt, EngineStatus } from '../../../shared/model';
import { cx, formatTime } from '../../lib/format';
import { useKozmo } from '../../store/store';
import { useActions } from '../actions';
import { Button, Spinner, Tip } from '../primitives/Button';
import { Pill } from '../primitives/States';

/** How to get a container engine, per platform, when none is found. */
export function installSteps(
  platform: AppInfo['platform'] | undefined,
): { text: string; url: string; label: string }[] {
  switch (platform) {
    case 'darwin':
      return [
        {
          text: 'Install OrbStack or Docker Desktop, open it once, then check again.',
          url: 'https://orbstack.dev',
          label: 'OrbStack',
        },
        {
          text: '',
          url: 'https://www.docker.com/products/docker-desktop/',
          label: 'Docker Desktop',
        },
      ];
    case 'win32':
      return [
        {
          text: 'Install Docker Desktop or Podman Desktop, start it, then check again.',
          url: 'https://www.docker.com/products/docker-desktop/',
          label: 'Docker Desktop',
        },
        { text: '', url: 'https://podman-desktop.io', label: 'Podman Desktop' },
      ];
    default:
      return [
        {
          text: 'Install Podman or Docker Engine from your distribution’s packages (for example “sudo pacman -S podman” or “sudo apt install podman”), make sure its socket is running, then check again.',
          url: 'https://podman.io/docs/installation',
          label: 'Podman',
        },
        { text: '', url: 'https://docs.docker.com/engine/install/', label: 'Docker Engine' },
      ];
  }
}

const outcomeLabel: Record<EngineAttempt['outcome'], string> = {
  found: 'Found',
  absent: 'Nothing there',
  refused: 'Not answering',
  denied: 'Not allowed for this user',
  unsupported: 'Cannot be used',
  failed: 'Did not answer properly',
};

/** How often Kozmo looks again, quietly, while no engine is found and the card is on screen. */
const RECHECK_MS = 5000;

/**
 * The container engine: which one, how it runs, and when none is found, what Kozmo tried and
 * how to install one on this platform. Follows `engine.changed`, and looks again by itself while
 * nothing is found, so starting an engine shows up within seconds.
 */
export function EngineCard({
  engine,
  compact = false,
}: {
  engine: EngineStatus | null;
  compact?: boolean;
}) {
  const refresh = useKozmo((s) => s.refreshEngine);
  const engineSeen = useKozmo((s) => s.engineSeen);
  const platform = useKozmo((s) => s.appInfo?.platform);
  const actions = useActions();
  const checking = engine === null || engine.state === 'checking';
  // This build of Kozmo cannot run container computers at all: nothing to install.
  const notYet = engine?.error?.code === 'NOT_AVAILABLE_YET';
  const missing = engine !== null && (engine.state === 'missing' || engine.state === 'error');
  const steps = installSteps(platform);

  useEffect(() => {
    if (!missing || notYet) return;
    const timer = setInterval(() => void refresh({ quiet: true }), RECHECK_MS);
    return () => clearInterval(timer);
  }, [missing, notYet, refresh]);

  const title = checking
    ? 'Looking for a container engine…'
    : engine.state === 'found'
      ? `${engine.name ?? 'Container engine'}${engine.version ? ` ${engine.version}` : ''} is ready`
      : notYet
        ? 'Isolated computers are not available yet'
        : engineSeen
          ? 'The container engine stopped'
          : engine.state === 'missing'
            ? 'No container engine found'
            : 'The container engine cannot be used';
  const description = checking
    ? 'Bots get their own isolated computers through it.'
    : engine.state === 'found'
      ? 'Each bot gets its own isolated computer.'
      : engineSeen && engine.state === 'missing'
        ? 'Bots with their own computer wait until it is back. Start it again; Kozmo notices by itself.'
        : engine.state === 'missing' || notYet
          ? notYet
            ? (engine.error?.message ?? '')
            : 'Bots need one for their own isolated computers. Without one, they can still work on this machine.'
          : (engine.error?.message ?? 'Bots need one for their own isolated computers.');
  const explicit = engine?.attempts.some((a) => a.label === 'Your setting') ?? false;

  return (
    <div
      className="rounded-xl border border-line bg-surface"
      data-testid="engine-card"
      data-state={engine?.state ?? 'checking'}
    >
      <div className="flex items-start gap-3 p-4">
        <span className="mt-0.5">
          {checking ? (
            <Spinner size={18} className="text-fg-3" />
          ) : engine.state === 'found' ? (
            <CheckCircle2 size={18} className="text-success" aria-hidden />
          ) : engine.state === 'missing' && !engineSeen ? (
            <Box size={18} className="text-fg-3" aria-hidden />
          ) : (
            <CircleAlert size={18} className="text-danger" aria-hidden />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-fg" role="status">
            {title}
          </div>
          <p className="mt-0.5 text-sm text-fg-2">{description}</p>
          {engine?.state === 'found' ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="engine-details">
              {engine.kind ? <Pill>{engine.kind === 'podman' ? 'Podman' : 'Docker'}</Pill> : null}
              {engine.rootless === true ? (
                <Tip label="Containers run as you, not as the system’s administrator.">
                  <span tabIndex={0} className="rounded-full">
                    <Pill tone="success" icon={<ShieldCheck size={11} aria-hidden />}>
                      Rootless
                    </Pill>
                  </span>
                </Tip>
              ) : engine.rootless === false ? (
                <Tip label="The engine runs as the system’s administrator. Each bot is still confined to its own computer.">
                  <span tabIndex={0} className="rounded-full">
                    <Pill>Runs as administrator</Pill>
                  </span>
                </Tip>
              ) : null}
              {engine.endpoint && !compact ? (
                <span className="truncate font-mono text-2xs text-fg-3" title={engine.endpoint}>
                  {engine.endpoint}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        <Button
          size="sm"
          variant="ghost"
          icon={<RefreshCw size={14} aria-hidden />}
          disabled={checking}
          onClick={() => void refresh()}
        >
          Check again
        </Button>
      </div>
      {engine && !notYet && missing ? (
        <div className="flex flex-col gap-2 border-t border-line px-4 py-3 text-sm text-fg-2">
          <p>{engine.installHint ?? steps[0]?.text}</p>
          <div className="flex flex-wrap gap-2">
            {steps.map((step) => (
              <Button key={step.url} size="sm" onClick={() => actions.openExternal(step.url)}>
                Get {step.label}
              </Button>
            ))}
          </div>
          {engine.attempts.length > 0 ? (
            <details className="group mt-1" data-testid="engine-attempts">
              <summary className="cursor-default text-xs text-fg-2 select-none hover:text-fg">
                Where Kozmo looked
              </summary>
              <ul className="mt-2 flex flex-col gap-1">
                {engine.attempts.map((attempt) => (
                  <li
                    key={`${attempt.label}-${attempt.endpoint}`}
                    className="flex items-baseline gap-2 text-xs"
                  >
                    <span className="w-32 shrink-0 truncate text-fg">{attempt.label}</span>
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-2xs text-fg-3"
                      title={attempt.endpoint}
                    >
                      {attempt.endpoint}
                    </span>
                    <span
                      className={cx(
                        'shrink-0',
                        attempt.outcome === 'denied' || attempt.outcome === 'unsupported'
                          ? 'text-danger'
                          : 'text-fg-2',
                      )}
                    >
                      {outcomeLabel[attempt.outcome]}
                    </span>
                  </li>
                ))}
              </ul>
              {explicit ? (
                <p className="mt-2 text-xs text-fg-2">
                  Kozmo only uses the engine address set in Settings. Clear it there to let Kozmo
                  look in the usual places.
                </p>
              ) : null}
              {engine.checkedAt ? (
                <p className="mt-2 text-2xs text-fg-3">
                  Kozmo looks again every few seconds. Last checked {formatTime(engine.checkedAt)}.
                </p>
              ) : null}
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
