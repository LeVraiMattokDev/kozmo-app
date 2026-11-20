import {
  ArrowDown,
  ArrowUp,
  Archive,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Plus,
  Search,
  BarChart3,
  CalendarClock,
  Crown,
  Settings,
  UserRoundPen,
} from 'lucide-react';
import {
  memo,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { asUserError } from '../../lib/errors';
import { cx } from '../../lib/format';
import { isMac } from '../../lib/shortcuts';
import { botLacksConnection, useApi, useKozmo, useKozmoStore } from '../../store/store';
import { useUi } from '../../store/ui';
import { useActions } from '../actions';
import { Avatar } from '../bots/Avatar';
import { useBotStatus, useBotUnread } from '../hooks';
import { IconButton, Kbd, Tip } from '../primitives/Button';
import { MenuContent, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '../primitives/Overlay';
import { EmptyState, StatusDot } from '../primitives/States';
import { KozmoMark, KozmoWordmark } from './Logo';

/** The team: every bot with its live state, then Connections and Settings. */
export function Rail({ collapsed, macInset }: { collapsed: boolean; macInset: boolean }) {
  const botOrder = useKozmo((s) => s.botOrder);
  const actions = useActions();
  const setCollapsed = useUi((s) => s.setRailCollapsed);
  const setPaletteOpen = useUi((s) => s.setPaletteOpen);
  const [dragging, setDragging] = useState<string | null>(null);

  return (
    <nav
      aria-label="Team"
      className="relative flex h-full min-h-0 flex-col border-r border-line bg-rail"
    >
      <div
        className={cx(
          'drag-region flex h-header shrink-0 items-center gap-2',
          collapsed ? 'justify-center px-2' : 'pr-2 pl-4',
          macInset && !collapsed && 'pl-[84px]',
          macInset && collapsed && 'pt-6',
        )}
      >
        {collapsed ? (
          <KozmoMark size={22} className="text-accent" />
        ) : (
          <>
            <KozmoMark size={20} className="shrink-0 text-accent" />
            <KozmoWordmark height={13} className="shrink-0 text-fg" />
            <div className="flex-1" />
            <IconButton
              label="Hide the team"
              shortcut="Mod+B"
              size="sm"
              className="no-drag"
              onClick={() => setCollapsed(true)}
            >
              <PanelLeftClose size={15} aria-hidden />
            </IconButton>
          </>
        )}
      </div>

      <div
        className={cx(
          'flex shrink-0 flex-col gap-1 pb-2',
          collapsed ? 'items-center px-2' : 'px-2',
        )}
      >
        {collapsed ? (
          <>
            <IconButton label="Show the team" shortcut="Mod+B" onClick={() => setCollapsed(false)}>
              <PanelLeftOpen size={16} aria-hidden />
            </IconButton>
            <IconButton
              label="Search"
              shortcut="Mod+K"
              tooltipSide="right"
              onClick={() => setPaletteOpen(true)}
            >
              <Search size={16} aria-hidden />
            </IconButton>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="flex h-8 items-center gap-2 rounded-md border border-line bg-surface/60 px-2.5 text-sm text-fg-3 hover:border-line-strong hover:text-fg-2"
            aria-keyshortcuts={isMac ? 'Meta+K' : 'Control+K'}
          >
            <Search size={14} aria-hidden />
            <span className="flex-1 text-left">Search</span>
            <Kbd combo="Mod+K" subtle />
          </button>
        )}
      </div>

      <div
        className={cx('flex h-8 shrink-0 items-center', collapsed ? 'justify-center' : 'pr-2 pl-4')}
      >
        {collapsed ? null : (
          <span className="flex-1 text-2xs font-semibold tracking-[0.06em] text-fg-3 uppercase">
            Team
          </span>
        )}
        <IconButton
          label="New bot"
          shortcut="Mod+Shift+N"
          size="sm"
          tooltipSide={collapsed ? 'right' : 'bottom'}
          data-testid="new-bot"
          onClick={actions.newBot}
        >
          <Plus size={16} aria-hidden />
        </IconButton>
      </div>

      <ul
        data-testid="bot-list"
        aria-label="Bots"
        className={cx('min-h-0 flex-1 overflow-y-auto pb-2', collapsed ? 'px-2' : 'px-2')}
      >
        {botOrder.map((id, index) => (
          <BotRow
            key={id}
            botId={id}
            index={index}
            count={botOrder.length}
            collapsed={collapsed}
            dragging={dragging}
            setDragging={setDragging}
          />
        ))}
        {botOrder.length === 0 && !collapsed ? (
          <li>
            <EmptyState size="sm" title="No bots yet">
              Make your first bot. It gets its own computer to work on.
            </EmptyState>
          </li>
        ) : null}
      </ul>

      <RailFooter collapsed={collapsed} />
    </nav>
  );
}

const BotRow = memo(function BotRow({
  botId,
  index,
  count,
  collapsed,
  dragging,
  setDragging,
}: {
  botId: string;
  index: number;
  count: number;
  collapsed: boolean;
  dragging: string | null;
  setDragging: (id: string | null) => void;
}) {
  const bot = useKozmo((s) => s.bots[botId]);
  const selected = useKozmo((s) => s.selectedBotId === botId);
  const view = useUi((s) => s.view);
  const activity = useKozmo((s) => s.activity[botId]?.state ?? 'idle');
  const status = useBotStatus(botId);
  const unread = useBotUnread(botId);
  const chief = useKozmo((s) => s.settings?.chiefBotId === botId);
  const actions = useActions();
  const reorder = useKozmo((s) => s.reorderBot);
  const store = useKozmoStore();
  const api = useApi();
  const toastError = useUi((s) => s.toastError);
  const [dropHint, setDropHint] = useState<'before' | 'after' | null>(null);
  if (!bot) return null;
  const current = selected && view === 'chat';

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    // Up and Down move between bots, Home and End to the first and the last.
    if (!event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      const order = store.getState().botOrder;
      const target =
        event.key === 'ArrowUp'
          ? order[index - 1]
          : event.key === 'ArrowDown'
            ? order[index + 1]
            : event.key === 'Home'
              ? order[0]
              : event.key === 'End'
                ? order[order.length - 1]
                : undefined;
      if (target === undefined) return;
      event.preventDefault();
      document.querySelector<HTMLElement>(`[data-bot-id="${target}"]`)?.focus();
      return;
    }
    if (!event.altKey || !event.shiftKey) return;
    if (event.key === 'ArrowUp' && index > 0) reorder(botId, index - 1);
    else if (event.key === 'ArrowDown' && index < count - 1) reorder(botId, index + 1);
    else return;
    event.preventDefault();
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(`[data-bot-id="${botId}"]`)?.focus(),
    );
  };
  const onDragStart = (event: DragEvent<HTMLLIElement>): void => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-kozmo-bot', botId);
    setDragging(botId);
  };
  const onDragOver = (event: DragEvent<HTMLLIElement>): void => {
    if (!dragging || dragging === botId) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setDropHint(event.clientY < rect.top + rect.height / 2 ? 'before' : 'after');
  };
  const onDrop = (event: DragEvent<HTMLLIElement>): void => {
    event.preventDefault();
    const moved = event.dataTransfer.getData('application/x-kozmo-bot');
    if (moved && moved !== botId) {
      const order = store.getState().botOrder;
      const from = order.indexOf(moved);
      let to = index + (dropHint === 'after' ? 1 : 0);
      if (from < to) to--;
      reorder(moved, to);
    }
    setDropHint(null);
    setDragging(null);
  };

  const label = `${bot.name}${status.label ? `, ${status.label.toLowerCase()}` : ''}${unread ? ', new reply' : ''}`;

  const button = (
    <button
      type="button"
      data-testid="bot-item"
      data-bot-id={botId}
      data-activity={activity}
      aria-current={current ? 'page' : undefined}
      aria-label={label}
      aria-keyshortcuts={
        index < 9 ? (isMac ? `Meta+${index + 1}` : `Control+${index + 1}`) : undefined
      }
      onClick={() => actions.selectBot(botId)}
      onKeyDown={onKeyDown}
      onContextMenu={(event: MouseEvent) => event.preventDefault()}
      className={cx(
        'group/bot relative flex w-full items-center rounded-lg text-left transition-colors duration-(--dur-fast)',
        collapsed ? 'size-11 justify-center' : 'h-12 gap-3 px-2',
        current ? 'bg-selected' : 'hover:bg-hover',
      )}
    >
      <span className="relative shrink-0">
        <Avatar avatar={bot.avatar} size={collapsed ? 30 : 30} mood={status.mood} />
        {status.attention || unread ? (
          <span className="absolute -top-0.5 -right-0.5 flex rounded-full bg-rail p-[2px]">
            <StatusDot
              tone={status.mood === 'error' ? 'danger' : status.attention ? 'warning' : 'accent'}
              pulse={status.mood === 'waiting'}
            />
          </span>
        ) : null}
      </span>
      {collapsed ? null : (
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cx(
              'truncate text-sm',
              current || unread ? 'font-semibold text-fg' : 'font-medium text-fg',
            )}
          >
            {bot.name}
            {chief ? (
              <Crown
                size={12}
                className="ml-1.5 inline-block -translate-y-px text-warning"
                aria-label="Chief of the team"
              />
            ) : null}
          </span>
          <span
            className={cx(
              'truncate text-xs',
              status.tone === 'accent'
                ? 'text-accent-text'
                : status.tone === 'warning'
                  ? 'text-warning'
                  : status.tone === 'danger'
                    ? 'text-danger'
                    : 'text-fg-3',
            )}
          >
            {status.label ?? (bot.role || 'Ready')}
          </span>
        </span>
      )}
    </button>
  );

  return (
    <li
      className={cx('relative mb-0.5', dragging === botId && 'opacity-40')}
      draggable={!collapsed}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragLeave={() => setDropHint(null)}
      onDrop={onDrop}
      onDragEnd={() => {
        setDragging(null);
        setDropHint(null);
      }}
    >
      {dropHint ? (
        <span
          aria-hidden
          className={cx(
            'absolute inset-x-2 z-10 h-0.5 rounded-full bg-accent',
            dropHint === 'before' ? '-top-px' : '-bottom-px',
          )}
        />
      ) : null}
      {collapsed ? (
        <Tip
          label={status.label ? `${bot.name} · ${status.label}` : bot.name}
          side="right"
          shortcut={index < 9 ? `Mod+${index + 1}` : undefined}
        >
          {button}
        </Tip>
      ) : (
        <div className="group/rowwrap relative">
          {button}
          <div className="absolute top-1/2 right-1.5 -translate-y-1/2 opacity-0 group-focus-within/rowwrap:opacity-100 group-hover/rowwrap:opacity-100 has-[[data-state=open]]:opacity-100">
            <MenuRoot>
              <MenuTrigger asChild>
                <IconButton label={`Options for ${bot.name}`} size="xs" className="bg-rail/80">
                  <span aria-hidden className="text-base leading-none">
                    ⋯
                  </span>
                </IconButton>
              </MenuTrigger>
              <MenuContent align="start">
                <MenuItem icon={<UserRoundPen size={14} />} onSelect={() => actions.editBot(botId)}>
                  Edit {bot.name}
                </MenuItem>
                <MenuItem
                  icon={<CalendarClock size={14} />}
                  onSelect={() =>
                    useUi.getState().setEditor({ mode: 'edit', botId, tab: 'routines' })
                  }
                >
                  Routines
                </MenuItem>
                <MenuItem
                  icon={<Crown size={14} />}
                  onSelect={() =>
                    void api
                      .invoke('bots.setChief', { botId: chief ? null : botId })
                      .catch((e: unknown) => toastError(asUserError(e)))
                  }
                >
                  {chief ? 'Remove as chief' : 'Make chief of the team'}
                </MenuItem>
                <MenuItem
                  icon={<Monitor size={14} />}
                  onSelect={() => {
                    actions.selectBot(botId);
                    actions.openComputer();
                  }}
                >
                  Open computer
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  icon={<ArrowUp size={14} />}
                  disabled={index === 0}
                  onSelect={() => reorder(botId, index - 1)}
                >
                  Move up
                </MenuItem>
                <MenuItem
                  icon={<ArrowDown size={14} />}
                  disabled={index === count - 1}
                  onSelect={() => reorder(botId, index + 1)}
                >
                  Move down
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  icon={<Archive size={14} />}
                  onSelect={() =>
                    void api
                      .invoke('bots.archive', { botId })
                      .then(() =>
                        useUi.getState().toast({
                          tone: 'info',
                          title: `${bot.name} archived`,
                          action: {
                            label: 'Undo',
                            run: () =>
                              void api
                                .invoke('bots.restore', { botId })
                                .catch((e: unknown) => toastError(asUserError(e))),
                          },
                        }),
                      )
                      .catch((e: unknown) => toastError(asUserError(e)))
                  }
                >
                  Archive
                </MenuItem>
              </MenuContent>
            </MenuRoot>
          </div>
        </div>
      )}
    </li>
  );
});

function RailFooter({ collapsed }: { collapsed: boolean }) {
  const view = useUi((s) => s.view);
  const actions = useActions();
  const connectionTrouble = useKozmo((s) => s.botOrder.some((id) => botLacksConnection(s, id)));
  return (
    <div
      className={cx(
        'flex shrink-0 flex-col gap-0.5 border-t border-line py-2',
        collapsed ? 'items-center px-2' : 'px-2',
      )}
    >
      <FooterItem
        collapsed={collapsed}
        icon={<Plug size={16} aria-hidden />}
        label="Connections"
        active={view === 'connections'}
        onClick={actions.openConnections}
        badge={connectionTrouble ? <StatusDot tone="warning" /> : null}
        badgeLabel={connectionTrouble ? 'A bot’s agent is not connected' : undefined}
      />
      <FooterItem
        collapsed={collapsed}
        icon={<BarChart3 size={16} aria-hidden />}
        label="Usage"
        active={view === 'usage'}
        onClick={actions.openUsage}
      />
      <FooterItem
        collapsed={collapsed}
        icon={<Settings size={16} aria-hidden />}
        label="Settings"
        shortcut="Mod+,"
        active={view === 'settings'}
        onClick={actions.openSettings}
      />
    </div>
  );
}

function FooterItem({
  collapsed,
  icon,
  label,
  active,
  onClick,
  badge,
  badgeLabel,
  shortcut,
}: {
  collapsed: boolean;
  icon: ReactNode;
  label: string;
  active: boolean;
  onClick: () => void;
  badge?: ReactNode;
  badgeLabel?: string | undefined;
  shortcut?: string;
}) {
  const button = (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      aria-label={badgeLabel ? `${label}. ${badgeLabel}` : label}
      className={cx(
        'relative flex items-center rounded-md text-sm transition-colors duration-(--dur-fast)',
        collapsed ? 'size-10 justify-center' : 'h-8 gap-2.5 px-2.5',
        active ? 'bg-selected text-fg' : 'text-fg-2 hover:bg-hover hover:text-fg',
      )}
    >
      {icon}
      {collapsed ? (
        badge ? (
          <span className="absolute top-2 right-2">{badge}</span>
        ) : null
      ) : (
        <>
          <span className="flex-1 text-left">{label}</span>
          {badge}
          {shortcut ? <Kbd combo={shortcut} subtle /> : null}
        </>
      )}
    </button>
  );
  return collapsed ? (
    <Tip label={label} side="right" shortcut={shortcut}>
      {button}
    </Tip>
  ) : (
    button
  );
}
