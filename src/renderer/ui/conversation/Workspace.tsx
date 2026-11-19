import {
  MessageSquarePlus,
  MessagesSquare,
  Monitor,
  MoreHorizontal,
  PanelRightClose,
  UserRoundPen,
} from 'lucide-react';
import { memo, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { possessive } from '../../lib/format';
import { useKozmo } from '../../store/store';
import { useUi } from '../../store/ui';
import { useActions } from '../actions';
import { Avatar, botColor } from '../bots/Avatar';
import { useBotStatus } from '../hooks';
import { IconButton } from '../primitives/Button';
import { MenuContent, MenuItem, MenuRoot, MenuSeparator, MenuTrigger } from '../primitives/Overlay';
import { StatusDot, type Tone } from '../primitives/States';
import { Composer } from './Composer';
import {
  ConversationMenuItems,
  ConversationsMenu,
  useConversationCommands,
} from './ConversationsMenu';
import { Transcript } from './Transcript';

/** How many conversation views stay mounted (hidden) for instant switching back. */
const KEEP_MOUNTED = 6;
/** Bots whose current conversation is prepared, hidden, in idle time. */
const PREPARE_BOTS = 4;

/** The selected bot: its header, then its conversation. */
export function Workspace({ botId }: { botId: string }) {
  const avatar = useKozmo((s) => s.bots[botId]?.avatar);
  const style = useMemo(
    () => (avatar ? ({ ['--bot']: botColor(avatar) } as CSSProperties) : undefined),
    [avatar],
  );
  return (
    <section
      aria-label="Conversation"
      className="bot-tint relative flex min-h-0 min-w-0 flex-1 flex-col"
      style={style}
    >
      <Header botId={botId} />
      <ConversationStack botId={botId} />
    </section>
  );
}

const Header = memo(function Header({ botId }: { botId: string }) {
  const bot = useKozmo((s) => s.bots[botId]);
  const conversationId = useKozmo((s) => s.selectedConversationId);
  const status = useBotStatus(botId);
  const actions = useActions();
  const panelOpen = useUi((s) => s.panelOpen);
  const commands = useConversationCommands(conversationId);
  const computerTone = useKozmo((s): Tone => {
    const state = bot ? s.computers[bot.computerId]?.state : undefined;
    if (state === 'running') return 'success';
    if (state === 'error') return 'danger';
    if (state === 'starting' || state === 'creating') return 'accent';
    return 'neutral';
  });
  if (!bot) return null;
  return (
    <header className="drag-region flex h-header shrink-0 items-center gap-2 border-b border-line/70 pr-2 pl-4">
      <div className="no-drag flex min-w-0 items-center gap-2">
        <Avatar avatar={bot.avatar} size={24} mood={status.mood} />
        <h1 className="truncate text-sm font-semibold text-fg" data-testid="bot-title">
          {bot.name}
        </h1>
      </div>
      <span className="text-fg-3" aria-hidden>
        /
      </span>
      <div className="flex min-w-0 flex-1 items-center">
        <ConversationsMenu botId={botId} />
      </div>
      <div className="no-drag flex items-center gap-0.5">
        <IconButton
          label="New conversation"
          shortcut="Mod+N"
          onClick={() => void actions.newConversation(botId)}
        >
          <MessageSquarePlus size={16} aria-hidden />
        </IconButton>
        <IconButton
          label={
            panelOpen
              ? `Hide ${possessive(bot.name)} computer`
              : `Show ${possessive(bot.name)} computer`
          }
          shortcut="Mod+J"
          active={panelOpen}
          aria-pressed={panelOpen}
          onClick={actions.toggleComputer}
          data-testid="toggle-computer"
        >
          <span className="relative">
            {panelOpen ? (
              <PanelRightClose size={16} aria-hidden />
            ) : (
              <Monitor size={16} aria-hidden />
            )}
            {computerTone !== 'neutral' ? (
              <span className="absolute -top-0.5 -right-0.5">
                <StatusDot tone={computerTone} />
              </span>
            ) : null}
          </span>
        </IconButton>
        <MenuRoot>
          <MenuTrigger asChild>
            <IconButton label="More">
              <MoreHorizontal size={16} aria-hidden />
            </IconButton>
          </MenuTrigger>
          <MenuContent>
            <MenuItem
              icon={<UserRoundPen size={14} />}
              shortcut="Mod+Shift+E"
              onSelect={() => actions.editBot(botId)}
            >
              Edit {bot.name}
            </MenuItem>
            <MenuItem
              icon={<Monitor size={14} />}
              shortcut="Mod+J"
              onSelect={() => actions.openComputer()}
            >
              Open computer
            </MenuItem>
            <MenuItem
              icon={<MessagesSquare size={14} />}
              shortcut="Mod+E"
              onSelect={() => useUi.getState().setConversationsOpen(true)}
            >
              All conversations
            </MenuItem>
            {conversationId ? (
              <>
                <MenuSeparator />
                <ConversationMenuItems commands={commands} />
              </>
            ) : null}
          </MenuContent>
        </MenuRoot>
        {commands.dialogs}
      </div>
    </header>
  );
});

/**
 * Keeps the last few conversations mounted but hidden, so going back to one shows it at once,
 * scrolled where it was. Hidden views skip rendering work (`content-visibility: hidden`).
 */
function ConversationStack({ botId }: { botId: string }) {
  const selected = useKozmo((s) => s.selectedConversationId);
  const listStatus = useKozmo((s) => s.conversationLists[botId]?.status ?? 'idle');
  const hasConversations = useKozmo((s) => (s.conversationsByBot[botId]?.length ?? 0) > 0);
  const [recent, setRecent] = useState<{ id: string; botId: string }[]>([]);
  // Keep the selected conversation first (adjusting state while rendering, React's pattern
  // for state derived from props).
  if (selected && recent[0]?.id !== selected) {
    setRecent(
      [{ id: selected, botId }, ...recent.filter((m) => m.id !== selected)].slice(0, KEEP_MOUNTED),
    );
  }
  // Views of conversations that no longer exist are dropped.
  const existing = useKozmo((s) => recent.map((m) => (s.conversations[m.id] ? '1' : '0')).join(''));
  const mounted = recent.filter((_, i) => existing[i] !== '0');

  // In idle time, prepare (render, hidden) the conversation each nearby bot would open with,
  // so a first visit only has to show it.
  const prepare = useKozmo((s) =>
    s.botOrder
      .filter((id) => id !== botId)
      .slice(0, PREPARE_BOTS)
      .map((id) => {
        const conversationId = s.lastConversationByBot[id] ?? s.conversationsByBot[id]?.[0];
        const transcript = conversationId ? s.transcripts[conversationId] : undefined;
        return conversationId && transcript && !transcript.loading ? `${id}:${conversationId}` : '';
      })
      .filter(Boolean)
      .join(','),
  );
  useEffect(() => {
    if (!prepare) return;
    const add = (): void =>
      setRecent((list) => {
        const next = [...list];
        for (const pair of prepare.split(',')) {
          const [owner = '', id = ''] = pair.split(':');
          if (next.length >= KEEP_MOUNTED) break;
          if (!next.some((m) => m.id === id)) next.push({ id, botId: owner });
        }
        return next.length === list.length ? list : next;
      });
    if (typeof requestIdleCallback !== 'function') {
      const timer = setTimeout(add, 200);
      return () => clearTimeout(timer);
    }
    const handle = requestIdleCallback(add, { timeout: 2000 });
    return () => cancelIdleCallback(handle);
  }, [prepare]);

  const waitingForList =
    !selected && (listStatus === 'loading' || listStatus === 'idle') && !hasConversations;

  return (
    <div className="relative min-h-0 flex-1">
      {mounted.map((m) => (
        <ConversationView
          key={m.id}
          conversationId={m.id}
          botId={m.botId}
          active={m.id === selected}
        />
      ))}
      {selected === null ? (
        <div className="absolute inset-0 flex flex-col" data-conversation="new" data-active="true">
          {waitingForList ? <div className="flex-1" /> : <NewConversationView botId={botId} />}
        </div>
      ) : null}
    </div>
  );
}

/**
 * One conversation, shown or kept hidden. A view prepared before it was ever shown is laid out
 * once while invisible, then parked with `content-visibility: hidden`, which keeps that layout:
 * showing it later costs a paint, not a layout.
 */
const ConversationView = memo(function ConversationView({
  conversationId,
  botId,
  active,
}: {
  conversationId: string;
  botId: string;
  active: boolean;
}) {
  const [laidOut, setLaidOut] = useState(active);
  if (active && !laidOut) setLaidOut(true);
  useEffect(() => {
    if (laidOut) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setLaidOut(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [laidOut]);
  return (
    <div
      className="absolute inset-0 flex flex-col"
      style={active ? undefined : laidOut ? hiddenStyle : layingOutStyle}
      inert={!active}
      aria-hidden={!active || undefined}
      data-conversation={conversationId}
      data-active={active}
    >
      <Transcript conversationId={conversationId} botId={botId} active={active} />
      <Composer botId={botId} conversationId={conversationId} active={active} />
    </div>
  );
});

const layingOutStyle: CSSProperties = { visibility: 'hidden', pointerEvents: 'none' };

const hiddenStyle: CSSProperties = {
  contentVisibility: 'hidden',
  visibility: 'hidden',
  pointerEvents: 'none',
};

function NewConversationView({ botId }: { botId: string }) {
  const bot = useKozmo((s) => s.bots[botId]);
  if (!bot) return null;
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <Avatar avatar={bot.avatar} size={80} />
        <div className="text-xl font-semibold tracking-[-0.01em] text-fg">{bot.name}</div>
        {bot.role ? <div className="-mt-2 text-sm text-fg-2">{bot.role}</div> : null}
        <p className="max-w-[380px] text-sm text-fg-2">
          {bot.name} works on its own computer. Ask for something and watch it happen there.
        </p>
      </div>
      <Composer key={`new-${botId}`} botId={botId} conversationId={null} active />
    </>
  );
}
