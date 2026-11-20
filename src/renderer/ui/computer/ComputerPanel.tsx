import * as Tabs from '@radix-ui/react-tabs';
import {
  Activity as ActivityIcon,
  Box,
  Eraser,
  FolderOpen,
  FolderSymlink,
  Laptop,
  MoreHorizontal,
  Play,
  Power,
  RotateCcw,
  RotateCw,
  MonitorPlay,
  SquareTerminal,
  X,
} from 'lucide-react';
import { lazy, memo, Suspense, useEffect, useState, type ReactNode } from 'react';
import type { Computer, ComputerStats } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { cx, formatBytes, possessive } from '../../lib/format';
import { useApi, useKozmo } from '../../store/store';
import { useUi, type ComputerTab } from '../../store/ui';
import { Button, IconButton, Spinner } from '../primitives/Button';
import {
  Confirm,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
} from '../primitives/Overlay';
import { Callout, Pill, Skeleton, type Tone } from '../primitives/States';
import { ActivityFeed } from './ActivityFeed';
import { FileBrowser } from './FileBrowser';
import { Preparation } from './Preparation';
import { SharedFolders } from './SharedFolders';

const TerminalTab = lazy(() => import('./TerminalTab'));
const ScreenTab = lazy(() => import('./ScreenTab'));

const stateCopy: Record<Computer['state'], { label: string; tone: Tone }> = {
  missing: { label: 'Not created yet', tone: 'neutral' },
  creating: { label: 'Preparing', tone: 'accent' },
  stopped: { label: 'Stopped', tone: 'neutral' },
  starting: { label: 'Starting', tone: 'accent' },
  running: { label: 'Running', tone: 'success' },
  error: { label: 'Problem', tone: 'danger' },
};

/** The bot's computer: its state and controls, then Activity, Terminal, Files and Shared. */
export default function ComputerPanel({ botId, visible }: { botId: string; visible: boolean }) {
  const bot = useKozmo((s) => s.bots[botId]);
  const computer = useKozmo((s) => (bot ? s.computers[bot.computerId] : undefined));
  const tab = useUi((s) => s.panelTab);
  const setTab = useUi((s) => s.setPanelTab);
  // Terminals of computers seen in this session stay mounted, so switching bots keeps them.
  const [terminals, setTerminals] = useState<string[]>([]);
  const computerId = computer?.id;
  if (computerId && tab === 'terminal' && visible && !terminals.includes(computerId))
    setTerminals([...terminals, computerId]);
  const existing = useKozmo((s) => terminals.filter((id) => s.computers[id]).join('|'));

  if (!bot || !computer) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }
  const isLocal = computer.kind === 'local';
  const activeTab: ComputerTab = isLocal && tab === 'shared' ? 'activity' : tab;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader botName={bot.name} computer={computer} />
      <StatusArea botName={bot.name} computer={computer} visible={visible} />
      <Tabs.Root
        value={activeTab}
        onValueChange={(value) => setTab(value as ComputerTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <Tabs.List
          aria-label="Computer views"
          className="flex shrink-0 gap-1 border-b border-line px-3"
        >
          <TabTrigger value="activity" icon={<ActivityIcon size={14} aria-hidden />}>
            Activity
          </TabTrigger>
          <TabTrigger value="screen" icon={<MonitorPlay size={14} aria-hidden />}>
            Screen
          </TabTrigger>
          <TabTrigger value="terminal" icon={<SquareTerminal size={14} aria-hidden />}>
            Terminal
          </TabTrigger>
          <TabTrigger value="files" icon={<FolderOpen size={14} aria-hidden />}>
            Files
          </TabTrigger>
          {isLocal ? null : (
            <TabTrigger value="shared" icon={<FolderSymlink size={14} aria-hidden />}>
              Shared
            </TabTrigger>
          )}
        </Tabs.List>
        <Tabs.Content value="activity" className="min-h-0 flex-1 focus-visible:outline-none">
          {visible && activeTab === 'activity' ? <ActivityFeed botId={botId} /> : null}
        </Tabs.Content>
        <Tabs.Content value="screen" className="min-h-0 flex-1 focus-visible:outline-none">
          {activeTab === 'screen' ? (
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center text-fg-3">
                  <Spinner />
                </div>
              }
            >
              <ScreenTab
                key={computer.id}
                computer={computer}
                botName={bot.name}
                active={visible}
              />
            </Suspense>
          ) : null}
        </Tabs.Content>
        <Tabs.Content
          value="terminal"
          forceMount
          hidden={activeTab !== 'terminal'}
          className="relative min-h-0 flex-1"
        >
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-fg-3">
                <Spinner />
              </div>
            }
          >
            {existing
              .split('|')
              .filter(Boolean)
              .map((id) => (
                <TerminalTab
                  key={id}
                  computerId={id}
                  active={visible && activeTab === 'terminal' && id === computer.id}
                />
              ))}
          </Suspense>
        </Tabs.Content>
        <Tabs.Content value="files" className="min-h-0 flex-1 focus-visible:outline-none">
          {activeTab === 'files' ? <FileBrowser key={computer.id} computer={computer} /> : null}
        </Tabs.Content>
        {isLocal ? null : (
          <Tabs.Content
            value="shared"
            className="min-h-0 flex-1 overflow-y-auto focus-visible:outline-none"
          >
            {activeTab === 'shared' ? <SharedFolders computer={computer} /> : null}
          </Tabs.Content>
        )}
      </Tabs.Root>
    </div>
  );
}

function TabTrigger({
  value,
  icon,
  children,
}: {
  value: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <Tabs.Trigger
      value={value}
      className="relative flex h-10 items-center gap-1.5 px-2 text-sm text-fg-2 hover:text-fg data-[state=active]:text-fg data-[state=active]:after:absolute data-[state=active]:after:inset-x-1 data-[state=active]:after:-bottom-px data-[state=active]:after:h-0.5 data-[state=active]:after:rounded-full data-[state=active]:after:bg-accent"
    >
      {icon}
      {children}
    </Tabs.Trigger>
  );
}

function PanelHeader({ botName, computer }: { botName: string; computer: Computer }) {
  const api = useApi();
  const toastError = useUi((s) => s.toastError);
  const toast = useUi((s) => s.toast);
  const setPanelOpen = useUi((s) => s.setPanelOpen);
  const [pending, setPending] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'reset' | 'erase' | null>(null);
  const copy = stateCopy[computer.state];
  const isLocal = computer.kind === 'local';

  const act = async (
    name: 'computers.start' | 'computers.stop' | 'computers.reset' | 'computers.erase',
    done?: string,
  ): Promise<void> => {
    setPending(name);
    try {
      await api.invoke(name, { computerId: computer.id });
      if (done) toast({ tone: 'success', title: done });
    } catch (error) {
      toastError(asUserError(error));
    } finally {
      setPending(null);
    }
  };

  const busy = computer.state === 'creating' || computer.state === 'starting';
  const primary =
    computer.state === 'running' ? (
      <Button
        size="sm"
        icon={<Power size={14} aria-hidden />}
        pending={pending === 'computers.stop'}
        onClick={() => void act('computers.stop')}
      >
        Stop
      </Button>
    ) : computer.state === 'error' ? (
      <Button
        size="sm"
        icon={<RotateCw size={14} aria-hidden />}
        pending={pending === 'computers.start'}
        onClick={() => void act('computers.start')}
      >
        Try again
      </Button>
    ) : busy ? null : (
      <Button
        size="sm"
        variant="primary"
        icon={<Play size={14} aria-hidden />}
        pending={pending === 'computers.start'}
        onClick={() => void act('computers.start')}
      >
        {computer.state === 'missing' ? 'Prepare' : 'Start'}
      </Button>
    );

  return (
    <div className="drag-region flex h-header shrink-0 items-center gap-2 border-b border-line pr-2 pl-4">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-hover text-fg-2">
        {isLocal ? <Laptop size={14} aria-hidden /> : <Box size={14} aria-hidden />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <h2 className="truncate text-sm leading-4 font-semibold text-fg">
          {possessive(botName)} computer
        </h2>
        <span className="text-2xs leading-4 text-fg-3">
          {isLocal ? 'This machine' : 'Isolated computer'}
        </span>
      </div>
      <Pill tone={copy.tone} icon={busy ? <Spinner size={10} /> : null}>
        <span data-testid="computer-state" data-state={computer.state}>
          {copy.label}
        </span>
      </Pill>
      <div className="no-drag flex items-center gap-1">
        {primary}
        <MenuRoot>
          <MenuTrigger asChild>
            <IconButton label="Computer actions" size="sm">
              <MoreHorizontal size={16} aria-hidden />
            </IconButton>
          </MenuTrigger>
          <MenuContent>
            {computer.state === 'running' ? (
              <MenuItem icon={<Power size={14} />} onSelect={() => void act('computers.stop')}>
                Stop
              </MenuItem>
            ) : (
              <MenuItem
                icon={<Play size={14} />}
                disabled={busy}
                onSelect={() => void act('computers.start')}
              >
                Start
              </MenuItem>
            )}
            <MenuItem
              icon={<RotateCcw size={14} />}
              disabled={busy}
              onSelect={() => setConfirm('reset')}
            >
              Reset…
            </MenuItem>
            <MenuSeparator />
            <MenuItem
              tone="danger"
              icon={<Eraser size={14} />}
              disabled={busy}
              onSelect={() => setConfirm('erase')}
            >
              Erase…
            </MenuItem>
          </MenuContent>
        </MenuRoot>
        <IconButton
          label="Close the computer panel"
          shortcut="Mod+J"
          size="sm"
          onClick={() => setPanelOpen(false)}
        >
          <X size={16} aria-hidden />
        </IconButton>
      </div>
      <Confirm
        open={confirm === 'reset'}
        onOpenChange={(open) => setConfirm(open ? 'reset' : null)}
        tone="primary"
        title={`Reset ${possessive(botName)} computer?`}
        description={
          isLocal ? (
            <p>Stops every program {botName} is running on this machine. Files are not touched.</p>
          ) : (
            <p>
              Kozmo rebuilds the computer from scratch and keeps {possessive(botName)} home folder:
              files, memory and settings stay. Programs installed outside the home folder are
              removed. Use this when the computer misbehaves.
            </p>
          )
        }
        confirmLabel="Reset computer"
        onConfirm={() => act('computers.reset', 'Computer reset')}
      />
      <Confirm
        open={confirm === 'erase'}
        onOpenChange={(open) => setConfirm(open ? 'erase' : null)}
        title={`Erase ${possessive(botName)} computer?`}
        description={
          isLocal ? (
            <div className="flex flex-col gap-2">
              <p>If Kozmo created this folder, everything in it is deleted for good:</p>
              <p className="rounded-md bg-code px-2 py-1 font-mono text-xs break-all text-fg">
                {computer.localPath ?? computer.homePath}
              </p>
              <p>A folder you chose yourself is left as it is.</p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <p>Everything on it is deleted for good and it starts again empty:</p>
              <ul className="list-disc pl-5 text-fg">
                <li>every file in {computer.homePath}</li>
                <li>{possessive(botName)} memory (MEMORY.md)</li>
                <li>programs and tools it installed</li>
                <li>its agent’s saved sessions and settings</li>
              </ul>
              <p>Conversations stay in Kozmo. Shared folders on this machine are not touched.</p>
            </div>
          )
        }
        confirmText={botName}
        confirmLabel="Erase computer"
        onConfirm={() => act('computers.erase', 'Computer erased')}
      />
    </div>
  );
}

function StatusArea({
  botName,
  computer,
  visible,
}: {
  botName: string;
  computer: Computer;
  visible: boolean;
}) {
  if (computer.kind === 'local') {
    return (
      <div className="shrink-0 px-3 pt-3">
        <Callout tone="warning" title="Works directly on this machine">
          {botName} runs as you, in{' '}
          <span className="font-mono text-xs break-all text-fg">
            {computer.localPath ?? 'its folder'}
          </span>
          , with no isolation: it can reach anything your account can.
        </Callout>
        {computer.state === 'error' ? <ErrorBox computer={computer} /> : null}
      </div>
    );
  }
  if (computer.state === 'creating' || computer.state === 'starting') {
    return (
      <div className="shrink-0 px-4 pt-4 pb-1">
        <Preparation computerId={computer.id} botName={botName} state={computer.state} />
      </div>
    );
  }
  if (computer.state === 'error')
    return (
      <div className="shrink-0 px-3 pt-3">
        <ErrorBox computer={computer} />
      </div>
    );
  if (computer.state === 'missing') {
    return (
      <p className="shrink-0 px-4 pt-3 text-xs text-fg-2">
        {possessive(botName)} computer is made the first time it is needed, or now with Prepare.
      </p>
    );
  }
  if (computer.state === 'stopped') {
    return (
      <p className="shrink-0 px-4 pt-3 text-xs text-fg-2">
        Stopped. It starts again by itself when {botName} needs it.
      </p>
    );
  }
  return visible ? <Stats computerId={computer.id} /> : null;
}

function ErrorBox({ computer }: { computer: Computer }) {
  return (
    <Callout tone="danger" title="The computer has a problem">
      {computer.error?.message ?? 'It stopped working. Try again, or reset it.'}
    </Callout>
  );
}

const Stats = memo(function Stats({ computerId }: { computerId: string }) {
  const api = useApi();
  const [stats, setStats] = useState<ComputerStats | null>(null);
  useEffect(() => {
    let live = true;
    const load = (): void => {
      void api
        .invoke('computers.stats', { computerId })
        .then((value) => {
          if (live) setStats(value);
        })
        .catch(() => undefined);
    };
    load();
    const timer = setInterval(load, 3000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [api, computerId]);
  if (!stats) return <div className="h-[58px] shrink-0" />;
  const memoryShare =
    stats.memoryBytes !== null && stats.memoryLimitBytes
      ? stats.memoryBytes / stats.memoryLimitBytes
      : null;
  const cells: { label: string; value: string; share?: number | null; wide?: boolean }[] = [];
  if (stats.cpuPercent !== null)
    cells.push({
      label: 'CPU',
      value: `${stats.cpuPercent.toFixed(stats.cpuPercent < 10 ? 1 : 0)}%`,
      share: Math.min(1, stats.cpuPercent / 100),
    });
  if (stats.memoryBytes !== null)
    cells.push({
      label: 'Memory',
      value: stats.memoryLimitBytes
        ? `${formatBytes(stats.memoryBytes)} of ${formatBytes(stats.memoryLimitBytes)}`
        : formatBytes(stats.memoryBytes),
      share: memoryShare,
      wide: stats.memoryLimitBytes !== null,
    });
  if (stats.diskBytes !== null) cells.push({ label: 'Disk', value: formatBytes(stats.diskBytes) });
  if (stats.processCount !== null)
    cells.push({ label: 'Programs', value: String(stats.processCount) });
  if (cells.length === 0) return null;
  return (
    <dl
      className="grid shrink-0 grid-cols-[repeat(auto-fit,minmax(72px,1fr))] gap-x-3 gap-y-2 px-4 pt-3 pb-1"
      aria-label="Resource use"
    >
      {cells.map((cell) => (
        <div
          key={cell.label}
          className={cx('flex min-w-0 flex-col gap-1', cell.wide && 'col-span-2')}
        >
          <dt className="text-2xs text-fg-3">{cell.label}</dt>
          <dd className="truncate text-xs font-medium text-fg tnum" title={cell.value}>
            {cell.value}
          </dd>
          {cell.share != null ? (
            <span className="h-1 overflow-hidden rounded-full bg-hover" aria-hidden>
              <span
                className={cx(
                  'block h-full origin-left rounded-full transition-transform duration-(--dur-slow)',
                  cell.share > 0.85 ? 'bg-warning-solid' : 'bg-accent',
                )}
                style={{ transform: `scaleX(${cell.share})` }}
              />
            </span>
          ) : null}
        </div>
      ))}
    </dl>
  );
});
