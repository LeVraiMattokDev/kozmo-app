import {
  BarChart3,
  FolderOpen,
  Keyboard,
  MessageSquare,
  MessageSquarePlus,
  Monitor,
  Moon,
  PanelLeft,
  Plug,
  Search,
  Settings,
  Square,
  SquareTerminal,
  Sun,
  SunMoon,
  UserPlus,
  UserRoundPen,
  type LucideIcon,
} from 'lucide-react';
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { Theme } from '../../../shared/model';
import { isTurnFinished } from '../../../shared/model';
import { cx, formatRelative, revealElement } from '../../lib/format';
import { useApi, useKozmo, useKozmoStore, type KozmoState } from '../../store/store';
import { useUi } from '../../store/ui';
import { useActions, type Actions } from '../actions';
import { Avatar } from '../bots/Avatar';
import { Kbd } from '../primitives/Button';

interface Command {
  id: string;
  group: 'Bots' | 'Conversations' | 'Actions';
  title: string;
  hint?: string;
  keywords?: string;
  icon: ReactNode;
  shortcut?: string;
  run: () => void;
}

/** Scores `text` against `query`: all query characters in order, bonus for word starts. */
export function fuzzyScore(text: string, query: string): number {
  if (!query) return 1;
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  const direct = t.indexOf(q);
  if (direct !== -1) return 1000 - direct * 2 + (direct === 0 || t[direct - 1] === ' ' ? 200 : 0);
  let score = 0;
  let ti = 0;
  let streak = 0;
  for (const char of q) {
    const found = t.indexOf(char, ti);
    if (found === -1) return 0;
    streak = found === ti ? streak + 1 : 0;
    score += 10 + streak * 5 + (found === 0 || t[found - 1] === ' ' ? 15 : 0);
    ti = found + 1;
  }
  return score;
}

function icon(Icon: LucideIcon): ReactNode {
  return <Icon size={15} aria-hidden />;
}

function buildCommands(
  s: KozmoState,
  actions: Actions,
  setTheme: (theme: Theme) => void,
): Command[] {
  const commands: Command[] = [];
  const bot = s.selectedBotId ? s.bots[s.selectedBotId] : undefined;
  s.botOrder.forEach((id, index) => {
    const b = s.bots[id];
    if (!b) return;
    commands.push({
      id: `bot:${id}`,
      group: 'Bots',
      title: b.name,
      hint: b.role,
      keywords: 'bot switch go',
      icon: <Avatar avatar={b.avatar} size={18} animated={false} />,
      ...(index < 9 ? { shortcut: `Mod+${index + 1}` } : {}),
      run: () => actions.selectBot(id),
    });
  });
  if (bot) {
    for (const conversationId of (s.conversationsByBot[bot.id] ?? []).slice(0, 30)) {
      const conversation = s.conversations[conversationId];
      if (!conversation) continue;
      commands.push({
        id: `conv:${conversationId}`,
        group: 'Conversations',
        title: conversation.title,
        hint: formatRelative(conversation.updatedAt),
        icon: icon(MessageSquare),
        run: () => actions.selectConversation(conversationId),
      });
    }
  }
  // Recent conversations of other bots, after the current bot's.
  for (const id of s.botOrder) {
    if (id === bot?.id) continue;
    const b = s.bots[id];
    for (const conversationId of (s.conversationsByBot[id] ?? []).slice(0, 5)) {
      const conversation = s.conversations[conversationId];
      if (!conversation || !b) continue;
      commands.push({
        id: `conv:${conversationId}`,
        group: 'Conversations',
        title: conversation.title,
        hint: b.name,
        icon: <Avatar avatar={b.avatar} size={16} animated={false} />,
        run: () => actions.selectConversation(conversationId),
      });
    }
  }
  const busy = s.selectedConversationId
    ? (() => {
        const turn = s.latestTurn[s.selectedConversationId];
        return turn !== undefined && !isTurnFinished(turn.state);
      })()
    : false;
  const action = (c: Omit<Command, 'group'>): void => {
    commands.push({ ...c, group: 'Actions' });
  };
  if (bot) {
    action({
      id: 'new-conversation',
      title: `New conversation with ${bot.name}`,
      icon: icon(MessageSquarePlus),
      shortcut: 'Mod+N',
      run: () => void actions.newConversation(),
    });
    action({
      id: 'open-computer',
      title: `Open ${bot.name}’s computer`,
      icon: icon(Monitor),
      shortcut: 'Mod+J',
      keywords: 'panel machine',
      run: () => actions.openComputer(),
    });
    action({
      id: 'open-terminal',
      title: 'Open the terminal',
      icon: icon(SquareTerminal),
      shortcut: 'Mod+Shift+T',
      keywords: 'shell console',
      run: () => actions.openComputer('terminal'),
    });
    action({
      id: 'open-files',
      title: 'Open the files',
      icon: icon(FolderOpen),
      shortcut: 'Mod+Shift+F',
      keywords: 'browse upload download',
      run: () => actions.openComputer('files'),
    });
    action({
      id: 'edit-bot',
      title: `Edit ${bot.name}`,
      icon: icon(UserRoundPen),
      shortcut: 'Mod+Shift+E',
      keywords: 'avatar instructions memory model',
      run: () => actions.editBot(),
    });
    action({
      id: 'memory',
      title: `${bot.name}’s memory`,
      icon: icon(UserRoundPen),
      keywords: 'remember notes',
      run: () => useUi.getState().setEditor({ mode: 'edit', botId: bot.id, tab: 'memory' }),
    });
    if (busy)
      action({
        id: 'stop',
        title: `Stop ${bot.name}`,
        icon: icon(Square),
        shortcut: 'Mod+.',
        keywords: 'cancel',
        run: actions.stop,
      });
  }
  action({
    id: 'new-bot',
    title: 'New bot',
    icon: icon(UserPlus),
    shortcut: 'Mod+Shift+N',
    keywords: 'create add',
    run: actions.newBot,
  });
  action({
    id: 'connections',
    title: 'Connections',
    icon: icon(Plug),
    keywords: 'sign in subscription api key provider',
    run: actions.openConnections,
  });
  action({
    id: 'usage',
    title: 'Usage',
    icon: icon(BarChart3),
    keywords: 'tokens cost price spend consumption',
    run: actions.openUsage,
  });
  action({
    id: 'settings',
    title: 'Settings',
    icon: icon(Settings),
    shortcut: 'Mod+,',
    keywords: 'preferences',
    run: actions.openSettings,
  });
  action({
    id: 'toggle-rail',
    title: 'Show or hide the team',
    icon: icon(PanelLeft),
    shortcut: 'Mod+B',
    keywords: 'sidebar',
    run: () => useUi.getState().setRailCollapsed(!useUi.getState().railCollapsed),
  });
  action({
    id: 'theme-dark',
    title: 'Use the dark theme',
    icon: icon(Moon),
    keywords: 'appearance',
    run: () => setTheme('dark'),
  });
  action({
    id: 'theme-light',
    title: 'Use the light theme',
    icon: icon(Sun),
    keywords: 'appearance',
    run: () => setTheme('light'),
  });
  action({
    id: 'theme-system',
    title: 'Follow the system theme',
    icon: icon(SunMoon),
    keywords: 'appearance',
    run: () => setTheme('system'),
  });
  action({
    id: 'shortcuts',
    title: 'Keyboard shortcuts',
    icon: icon(Keyboard),
    shortcut: 'Mod+/',
    keywords: 'keys help',
    run: () => useUi.getState().setShortcutsOpen(true),
  });
  return commands;
}

/** Ctrl/Cmd+K: jump to any bot or conversation, and run any action. */
export function CommandPalette() {
  const open = useUi((s) => s.paletteOpen);
  const setOpen = useUi((s) => s.setPaletteOpen);
  const ref = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  // A native modal dialog: the browser makes the rest of the page inert and keeps focus inside,
  // without walking the page, so it opens within a frame.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
      returnFocus.current?.focus();
    }
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label="Search and run anything"
      data-state={open ? 'open' : 'closed'}
      onCancel={(event) => {
        event.preventDefault();
        setOpen(false);
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
      className="kz-palette mx-auto mt-[12vh] max-h-[min(520px,76vh)] w-[calc(100vw-32px)] max-w-[600px] flex-col overflow-hidden rounded-xl border border-line bg-raised p-0 text-fg shadow-(--shadow-pop) open:flex"
    >
      {open ? <PaletteBody onDone={() => setOpen(false)} /> : null}
    </dialog>
  );
}

function PaletteBody({ onDone }: { onDone: () => void }) {
  const store = useKozmoStore();
  const api = useApi();
  const actions = useActions();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  // Commands are built once per opening, from the state at that moment.
  const commands = useMemo(
    () =>
      buildCommands(store.getState(), actions, (theme) => {
        void api.invoke('settings.update', { theme }).catch(() => undefined);
      }),
    [store, actions, api],
  );
  const selectedConversation = useKozmo((s) => s.selectedConversationId);

  const results = useMemo(() => {
    const q = query.trim();
    const scored = commands
      .filter(
        (c) => !(c.group === 'Conversations' && c.id === `conv:${selectedConversation}` && !q),
      )
      .map((c) => ({
        c,
        score: q
          ? Math.max(
              fuzzyScore(c.title, q),
              fuzzyScore(`${c.hint ?? ''} ${c.keywords ?? ''}`, q) * 0.6,
            )
          : 1,
      }))
      .filter((r) => r.score > 0);
    if (q) scored.sort((a, b) => b.score - a.score);
    const groups: Command['group'][] = ['Bots', 'Conversations', 'Actions'];
    const limited = q
      ? scored.slice(0, 40).map((r) => r.c)
      : groups.flatMap((g) =>
          scored
            .filter((r) => r.c.group === g)
            .slice(0, g === 'Conversations' ? 8 : 20)
            .map((r) => r.c),
        );
    return limited;
  }, [commands, query, selectedConversation]);

  useEffect(() => {
    revealElement(listRef.current?.querySelector(`[data-index="${active}"]`));
  }, [active]);

  const run = (command: Command | undefined): void => {
    if (!command) return;
    onDone();
    command.run();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((i) => (results.length ? (i + 1) % results.length : 0));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => (results.length ? (i - 1 + results.length) % results.length : 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(results[active]);
    }
  };

  let lastGroup: string | null = null;
  return (
    <>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search size={16} className="shrink-0 text-fg-3" aria-hidden />
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          placeholder="Search bots, conversations and actions"
          aria-label="Search bots, conversations and actions"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-results"
          aria-activedescendant={results[active] ? `cmd-${results[active].id}` : undefined}
          className="h-12 min-w-0 flex-1 bg-transparent text-base text-fg placeholder:text-fg-3 focus:outline-none"
          data-testid="palette-input"
        />
        <Kbd combo="Escape" subtle />
      </div>
      <div
        ref={listRef}
        id="palette-results"
        role="listbox"
        aria-label="Results"
        className="min-h-0 flex-1 overflow-y-auto p-1.5"
      >
        {results.length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-fg-3">Nothing matches “{query}”.</p>
        ) : (
          results.map((command, index) => {
            const header = command.group !== lastGroup ? command.group : null;
            lastGroup = command.group;
            return (
              <div key={command.id}>
                {header ? (
                  <div
                    role="presentation"
                    className="px-2.5 pt-2.5 pb-1 text-2xs font-semibold tracking-[0.06em] text-fg-3 uppercase"
                  >
                    {header}
                  </div>
                ) : null}
                <div
                  id={`cmd-${command.id}`}
                  role="option"
                  aria-selected={index === active}
                  data-index={index}
                  onMouseMove={() => setActive(index)}
                  onClick={() => run(command)}
                  className={cx(
                    'flex h-9 items-center gap-3 rounded-md px-2.5 text-sm',
                    index === active ? 'bg-selected text-fg' : 'text-fg',
                  )}
                >
                  <span className="flex w-5 shrink-0 justify-center text-fg-2">{command.icon}</span>
                  <span className="min-w-0 truncate">{command.title}</span>
                  {command.hint ? (
                    <span className="min-w-0 truncate text-xs text-fg-3">{command.hint}</span>
                  ) : null}
                  <span className="flex-1" />
                  {command.shortcut ? <Kbd combo={command.shortcut} subtle /> : null}
                </div>
              </div>
            );
          })
        )}
      </div>
      <div className="flex items-center gap-4 border-t border-line px-4 py-2 text-2xs text-fg-3">
        <span className="flex items-center gap-1.5">
          <Kbd combo="ArrowUp" subtle />
          <Kbd combo="ArrowDown" subtle /> to move
        </span>
        <span className="flex items-center gap-1.5">
          <Kbd combo="Enter" subtle /> to open
        </span>
      </div>
    </>
  );
}
