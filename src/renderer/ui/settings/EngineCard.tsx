import { Box, CheckCircle2, CircleAlert, RefreshCw } from 'lucide-react';
import type { AppInfo, EngineStatus } from '../../../shared/model';
import { useKozmo } from '../../store/store';
import { useActions } from '../actions';
import { Button, Spinner } from '../primitives/Button';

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

export function EngineCard({
  engine,
  compact = false,
}: {
  engine: EngineStatus | null;
  compact?: boolean;
}) {
  const refresh = useKozmo((s) => s.refreshEngine);
  const platform = useKozmo((s) => s.appInfo?.platform);
  const actions = useActions();
  const checking = engine === null || engine.state === 'checking';
  // This build of Kozmo cannot run container computers at all: nothing to install.
  const notYet = engine?.error?.code === 'NOT_AVAILABLE_YET';
  const steps = installSteps(platform);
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
          ) : engine.state === 'missing' ? (
            <Box size={18} className="text-fg-3" aria-hidden />
          ) : (
            <CircleAlert size={18} className="text-danger" aria-hidden />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-fg" role="status">
            {checking
              ? 'Looking for a container engine…'
              : engine.state === 'found'
                ? `${engine.name ?? 'Container engine'}${engine.version ? ` ${engine.version}` : ''} is ready`
                : engine.state === 'missing'
                  ? notYet
                    ? 'Isolated computers are not available yet'
                    : 'No container engine found'
                  : 'The container engine is not answering'}
          </div>
          <p className="mt-0.5 text-sm text-fg-2">
            {checking
              ? 'Bots get their own isolated computers through it.'
              : engine.state === 'found'
                ? 'Each bot gets its own isolated computer.'
                : (engine.error?.message ??
                  engine.installHint ??
                  'Bots need one for their own isolated computers.')}
          </p>
          {engine?.state === 'found' && engine.endpoint && !compact ? (
            <p className="mt-1 truncate font-mono text-2xs text-fg-3" title={engine.endpoint}>
              {engine.endpoint}
            </p>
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
      {engine && !notYet && (engine.state === 'missing' || engine.state === 'error') ? (
        <div className="flex flex-col gap-2 border-t border-line px-4 py-3 text-sm text-fg-2">
          <p>{engine.installHint ?? steps[0]?.text}</p>
          <div className="flex flex-wrap gap-2">
            {steps.map((step) => (
              <Button key={step.url} size="sm" onClick={() => actions.openExternal(step.url)}>
                Get {step.label}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
