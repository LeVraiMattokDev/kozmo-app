import { Check } from 'lucide-react';
import type { ComputerProgress } from '../../../shared/model';
import { cx, possessive } from '../../lib/format';
import { useKozmo, type PreparationProgress } from '../../store/store';
import { Spinner } from '../primitives/Button';

const stepOrder: readonly ComputerProgress['step'][] = [
  'engine',
  'image',
  'tools',
  'home',
  'container',
  'starting',
];

const stepTitle: Record<ComputerProgress['step'], string> = {
  engine: 'Engine',
  image: 'Base system',
  tools: 'Tools',
  home: 'Home folder',
  container: 'Computer',
  starting: 'Start',
};

/** The steps worth listing: the downloads only when this preparation makes them. */
export function visibleSteps(progress: PreparationProgress): ComputerProgress['step'][] {
  if (progress.downloads) return stepOrder.filter((s) => s !== 'engine');
  if (progress.latest.step === 'starting' && !progress.steps.includes('container')) return [];
  return ['home', 'container', 'starting'];
}

/** A thin bar: filled to `fraction` when it is known, moving otherwise. */
export function ProgressBar({ fraction, label }: { fraction: number | null; label: string }) {
  if (fraction === null)
    return (
      <div className="kz-progress" role="progressbar" aria-label={label} aria-valuetext={label} />
    );
  return (
    <div
      className="relative h-[3px] overflow-hidden rounded-[3px] bg-accent-soft"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(fraction * 100)}
    >
      <span
        className="absolute inset-0 origin-left rounded-[3px] bg-accent transition-transform duration-(--dur-slow)"
        style={{ transform: `scaleX(${Math.max(0.02, fraction)})` }}
      />
    </div>
  );
}

/**
 * A computer being prepared, from the core's `computer.progress` events: what it is doing now,
 * how far it is, and the steps. The first container computer downloads the tools once, and says
 * so plainly.
 */
export function Preparation({
  computerId,
  botName,
  state,
}: {
  computerId: string;
  botName: string;
  state: 'creating' | 'starting';
}) {
  const progress = useKozmo((s) => s.progress[computerId]);
  const title =
    state === 'creating' ? `Preparing ${possessive(botName)} computer` : 'Starting the computer';
  const label =
    progress?.latest.label ?? (state === 'creating' ? 'Getting ready' : 'Starting the computer');
  const steps = progress ? visibleSteps(progress) : [];
  const current = progress ? stepOrder.indexOf(progress.latest.step) : -1;
  return (
    <div className="flex flex-col gap-2" data-testid="computer-progress">
      <div>
        <div className="text-sm text-fg" role="status">
          {title}
        </div>
        <p className="mt-0.5 truncate text-xs text-fg-2" title={label} data-testid="progress-label">
          {label}
        </p>
      </div>
      <ProgressBar fraction={progress?.latest.fraction ?? null} label={label} />
      {steps.length > 0 ? (
        <ol className="flex flex-wrap gap-x-3 gap-y-1 text-2xs text-fg-3" aria-label="Steps">
          {steps.map((step) => {
            const index = stepOrder.indexOf(step);
            const done = index < current;
            const active = index === current;
            return (
              <li
                key={step}
                className={cx(
                  'flex items-center gap-1',
                  active ? 'text-fg' : done ? 'text-fg-2' : 'text-fg-3',
                )}
                aria-current={active ? 'step' : undefined}
              >
                {done ? (
                  <Check size={11} className="text-success" aria-hidden />
                ) : active ? (
                  <Spinner size={10} />
                ) : (
                  <span className="size-1.5 rounded-full border border-line-strong" aria-hidden />
                )}
                {stepTitle[step]}
                {done ? <span className="sr-only">(done)</span> : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      {progress?.downloads ? (
        <p className="text-xs text-fg-2">
          The first computer downloads about 1.5 GB of tools once: the base system, Node.js and
          every agent. It can take a few minutes; the next computers are ready in seconds.
        </p>
      ) : null}
    </div>
  );
}
