import { ArchiveRestore, Keyboard, Monitor, Moon, Sun, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { Bot, Settings, Theme } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { useApi, useKozmo } from '../../store/store';
import { useUi } from '../../store/ui';
import { Avatar } from '../bots/Avatar';
import { KozmoMark } from '../frame/Logo';
import { Button } from '../primitives/Button';
import { Segmented, Select, Switch } from '../primitives/Form';
import { Confirm } from '../primitives/Overlay';
import { ErrorState, ListSkeleton } from '../primitives/States';
import { EngineCard } from './EngineCard';
import { PageHeader } from './PageHeader';

/** The few settings Kozmo has. */
export default function SettingsPage() {
  const settings = useKozmo((s) => s.settings);
  const engine = useKozmo((s) => s.engine);
  const appInfo = useKozmo((s) => s.appInfo);
  const api = useApi();
  const toastError = useUi((s) => s.toastError);
  const setShortcutsOpen = useUi((s) => s.setShortcutsOpen);
  const update = (patch: Partial<Settings>): void => {
    api.invoke('settings.update', patch).catch((e: unknown) => toastError(asUserError(e)));
  };
  if (!settings) return null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title="Settings" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[720px] flex-col gap-10 px-6 pt-8 pb-16">
          <Section title="Appearance">
            <Row label="Theme" description="Follow the system, or always use one.">
              <Segmented<Theme>
                label="Theme"
                value={settings.theme}
                onChange={(theme) => update({ theme })}
                options={[
                  { value: 'system', label: 'System', icon: <Monitor size={13} aria-hidden /> },
                  { value: 'dark', label: 'Dark', icon: <Moon size={13} aria-hidden /> },
                  { value: 'light', label: 'Light', icon: <Sun size={13} aria-hidden /> },
                ]}
              />
            </Row>
          </Section>

          <Section title="Computers">
            <EngineCard engine={engine} />
            <Row
              label="Stop idle computers"
              description="Saves memory and battery. A computer starts again when its bot needs it."
            >
              <Select
                aria-label="Stop idle computers"
                className="!w-48 shrink-0"
                value={
                  settings.computerIdleStopMinutes === null
                    ? 'never'
                    : String(settings.computerIdleStopMinutes)
                }
                onValueChange={(value) =>
                  update({ computerIdleStopMinutes: value === 'never' ? null : Number(value) })
                }
                options={[
                  { value: '15', label: 'After 15 minutes' },
                  { value: '30', label: 'After 30 minutes' },
                  { value: '60', label: 'After 1 hour' },
                  { value: '240', label: 'After 4 hours' },
                  { value: 'never', label: 'Never' },
                ]}
              />
            </Row>
            <Switch
              checked={settings.keepComputersRunningOnQuit}
              onCheckedChange={(keepComputersRunningOnQuit) =>
                update({ keepComputersRunningOnQuit })
              }
              label="Keep computers running when Kozmo quits"
              description="Bots’ computers stay on, so they start faster next time. They do not work while Kozmo is closed."
            />
          </Section>

          <ArchivedBots />

          <Section title="Keyboard">
            <Row
              label="Keyboard shortcuts"
              description="Everything in Kozmo works from the keyboard."
            >
              <Button
                size="sm"
                icon={<Keyboard size={14} aria-hidden />}
                onClick={() => setShortcutsOpen(true)}
              >
                Show shortcuts
              </Button>
            </Row>
          </Section>

          <Section title="About">
            <div className="flex items-center gap-4">
              <KozmoMark size={36} className="text-accent" />
              <div className="flex flex-col">
                <span className="text-sm font-semibold text-fg">Kozmo {appInfo?.version}</span>
                <span className="text-xs text-fg-2 tnum">
                  {appInfo
                    ? `${platformName(appInfo.platform)} · ${appInfo.arch} · Electron ${appInfo.electronVersion} · Chromium ${appInfo.chromeVersion}`
                    : ''}
                </span>
              </div>
            </div>
            <p className="text-xs text-fg-2">
              Nothing leaves this machine except what your bots’ agents and the container engine do
              themselves. Kozmo has no telemetry.
            </p>
          </Section>
        </div>
      </div>
    </div>
  );
}

function platformName(platform: string): string {
  return platform === 'darwin'
    ? 'macOS'
    : platform === 'win32'
      ? 'Windows'
      : platform === 'linux'
        ? 'Linux'
        : platform;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4" aria-labelledby={`settings-${title}`}>
      <h2
        id={`settings-${title}`}
        className="text-xs font-semibold tracking-[0.06em] text-fg-3 uppercase"
      >
        {title}
      </h2>
      {children}
    </section>
  );
}

function Row({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-fg">{label}</div>
        {description ? <p className="mt-0.5 text-xs text-fg-2">{description}</p> : null}
      </div>
      {children}
    </div>
  );
}

function ArchivedBots() {
  const api = useApi();
  const toastError = useUi((s) => s.toastError);
  const activeCount = useKozmo(
    (s) => Object.values(s.bots).filter((b) => b.archivedAt !== null).length,
  );
  const [bots, setBots] = useState<Bot[] | null>(null);
  const [error, setError] = useState<ReturnType<typeof asUserError> | null>(null);
  const [deleting, setDeleting] = useState<Bot | null>(null);
  const load = async (): Promise<void> => {
    try {
      const all = await api.invoke('bots.list', { includeArchived: true });
      setError(null);
      setBots(all.filter((b) => b.archivedAt !== null));
    } catch (e) {
      setError(asUserError(e));
    }
  };
  useEffect(() => {
    // State is only set after the response arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when archives change.
  }, [activeCount]);
  if (bots !== null && bots.length === 0 && !error) return null;
  return (
    <Section title="Archived bots">
      {error ? (
        <ErrorState size="sm" error={error} title="Archived bots did not load" onRetry={load} />
      ) : bots === null ? (
        <ListSkeleton rows={2} label="Loading archived bots" />
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-surface">
          {bots.map((bot) => (
            <li key={bot.id} className="flex items-center gap-3 px-4 py-3">
              <Avatar avatar={bot.avatar} size={28} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium text-fg">{bot.name}</div>
                {bot.role ? <div className="truncate text-xs text-fg-2">{bot.role}</div> : null}
              </div>
              <Button
                size="sm"
                icon={<ArchiveRestore size={14} aria-hidden />}
                onClick={() =>
                  void api
                    .invoke('bots.restore', { botId: bot.id })
                    .then(load)
                    .catch((e: unknown) => toastError(asUserError(e)))
                }
              >
                Restore
              </Button>
              <Button
                size="sm"
                variant="danger-ghost"
                icon={<Trash2 size={14} aria-hidden />}
                onClick={() => setDeleting(bot)}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Confirm
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={`Delete ${deleting?.name ?? ''}?`}
        description="The bot and all its conversations are deleted for good. Its files are kept on this machine."
        confirmLabel="Delete"
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await api.invoke('bots.delete', { botId: deleting.id, eraseFiles: false });
            await load();
          } catch (e) {
            toastError(asUserError(e));
          }
        }}
      />
    </Section>
  );
}
