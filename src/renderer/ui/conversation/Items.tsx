import {
  Check,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDashed,
  Clock,
  Info,
  ListChecks,
  ShieldQuestion,
  X,
} from 'lucide-react';
import { memo, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  isTurnFinished,
  type ApprovalRequestItem,
  type Item,
  type MessageAuthor,
  type NoticeItem,
  type PlanItem,
} from '../../../shared/model';
import { cleanLabel } from '../../lib/ansi';
import { asUserError, errorAction, errorTitle } from '../../lib/errors';
import { cx, formatTime } from '../../lib/format';
import { isEditable } from '../../lib/shortcuts';
import { useApi, useKozmo } from '../../store/store';
import { useUi } from '../../store/ui';
import { useActions } from '../actions';
import { Avatar } from '../bots/Avatar';
import { Button, Kbd } from '../primitives/Button';
import { Callout } from '../primitives/States';
import { Markdown } from './Markdown';
import { toolIcons } from './ToolCalls';

/** Who wrote to the bot, when it was another bot or one of its routines. */
function MessageAuthorLine({ author }: { author: MessageAuthor }) {
  const other = useKozmo((s) => (author.kind === 'bot' ? s.bots[author.botId] : undefined));
  return (
    <span className="flex items-center gap-1.5 text-xs text-fg-2" data-testid="message-author">
      {author.kind === 'bot' ? (
        <>
          {other ? <Avatar avatar={other.avatar} size={16} animated={false} /> : null}
          <span className="font-medium text-fg">{other?.name ?? author.name}</span>
          <span className="text-fg-3">wrote</span>
        </>
      ) : (
        <>
          <Clock size={12} aria-hidden />
          <span className="text-fg-3">Routine</span>
          <span className="font-medium text-fg">{author.name}</span>
        </>
      )}
    </span>
  );
}

/** The bot's name above what it says. Memoised: its message re-renders on every streamed chunk. */
export const AuthorLine = memo(function AuthorLine({
  botId,
  createdAt,
}: {
  botId: string;
  createdAt: number;
}) {
  const bot = useKozmo((s) => s.bots[botId]);
  if (!bot) return null;
  return (
    <div className="mb-1.5 flex items-center gap-2">
      <Avatar avatar={bot.avatar} size={20} />
      <span className="text-sm font-semibold text-fg">{bot.name}</span>
      <span className="text-2xs text-fg-3 tnum">{formatTime(createdAt)}</span>
    </div>
  );
});

export const ItemView = memo(function ItemView({
  conversationId,
  itemId,
  botId,
  author,
  isLast,
}: {
  conversationId: string;
  itemId: string;
  botId: string;
  author: boolean;
  isLast: boolean;
}) {
  const item = useKozmo((s) => s.transcripts[conversationId]?.items[itemId]);
  const streaming = useKozmo(
    (s) =>
      isLast && item?.type === 'bot-message' && s.latestTurn[conversationId]?.state === 'running',
  );
  if (!item) return null;
  return (
    <>
      {author && item.type !== 'user-message' ? (
        <AuthorLine botId={botId} createdAt={item.createdAt} />
      ) : null}
      <ItemBody item={item} streaming={streaming} />
    </>
  );
});

function ItemBody({ item, streaming }: { item: Item; streaming: boolean }) {
  switch (item.type) {
    case 'user-message':
      return (
        <div className="flex flex-col items-end gap-1">
          {item.author ? <MessageAuthorLine author={item.author} /> : null}
          <div
            className="selectable max-w-[85%] rounded-xl rounded-br-sm border border-line bg-surface px-3.5 py-2 text-base whitespace-pre-wrap text-fg [overflow-wrap:anywhere]"
            data-testid="user-message"
          >
            {item.text}
          </div>
        </div>
      );
    case 'bot-message':
      return (
        <div data-testid="bot-message">
          <Markdown id={item.id} text={item.text} streaming={streaming} />
        </div>
      );
    case 'thought':
      return <Thought text={item.text} live={streaming} />;
    case 'plan':
      return <Plan item={item} />;
    case 'approval-request':
      return <Approval item={item} />;
    case 'notice':
      return <Notice item={item} />;
    case 'tool-call':
      return null;
  }
}

function Thought({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  const preview = text.replace(/\s+/g, ' ').trim();
  return (
    <div data-testid="thought">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group/row flex h-8 max-w-full items-center gap-2 rounded-md px-2 text-left text-sm text-fg-2 hover:bg-hover hover:text-fg"
      >
        <span className="font-medium">{live ? 'Thinking' : 'Thought'}</span>
        {!open && preview ? <span className="min-w-0 truncate text-fg-3">{preview}</span> : null}
        <ChevronRight
          size={14}
          aria-hidden
          className={cx(
            'shrink-0 text-fg-3 transition-transform duration-(--dur-fast)',
            open && 'rotate-90',
          )}
        />
      </button>
      {open ? (
        <div className="selectable anim-fade-in mt-1 mb-1 ml-2 border-l-2 border-line pl-3 text-sm whitespace-pre-wrap text-fg-2">
          {text}
        </div>
      ) : null}
    </div>
  );
}

function Plan({ item }: { item: PlanItem }) {
  const done = item.entries.filter((e) => e.status === 'completed').length;
  const total = item.entries.length;
  return (
    <div className="rounded-lg border border-line bg-surface" data-testid="plan">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <ListChecks size={14} className="text-fg-2" aria-hidden />
        <span className="text-sm font-medium text-fg">Plan</span>
        <span className="text-xs text-fg-3 tnum">
          {done} of {total} done
        </span>
        <div className="ml-auto h-1 w-20 overflow-hidden rounded-full bg-hover" aria-hidden>
          <div
            className="h-full origin-left rounded-full bg-accent transition-transform duration-(--dur-slow)"
            style={{ transform: `scaleX(${total ? done / total : 0})` }}
          />
        </div>
      </div>
      <ol className="flex flex-col gap-0.5 px-3 py-2">
        {item.entries.map((entry, i) => (
          <li key={i} className="flex items-start gap-2.5 py-0.5 text-sm">
            <span className="mt-0.5 shrink-0">
              {entry.status === 'completed' ? (
                <CircleCheck size={15} className="text-success" aria-label="Done" />
              ) : entry.status === 'in-progress' ? (
                <CircleDashed
                  size={15}
                  className="anim-spin text-accent-text [animation-duration:2.4s]"
                  aria-label="In progress"
                />
              ) : (
                <Circle size={15} className="text-fg-3" aria-label="To do" />
              )}
            </span>
            <span
              className={cx(
                'min-w-0 flex-1',
                entry.status === 'completed'
                  ? 'text-fg-3 line-through decoration-fg-3/40'
                  : 'text-fg',
                entry.status === 'in-progress' && 'font-medium',
              )}
            >
              {entry.content}
            </span>
            {entry.priority === 'high' && entry.status !== 'completed' ? (
              <span className="mt-0.5 text-2xs font-medium text-warning">High</span>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

const approvalVerb: Partial<Record<ApprovalRequestItem['toolKind'], string>> = {
  execute: 'wants to run a command',
  edit: 'wants to change a file',
  delete: 'wants to delete a file',
  move: 'wants to move a file',
  fetch: 'wants to open a web page',
  read: 'wants to read a file',
  search: 'wants to search',
};

const optionKeys: Record<string, string> = {
  'allow-once': 'Y',
  'allow-always': 'A',
  'deny-once': 'N',
  'deny-always': 'D',
};

/** A question from the bot, answerable with the mouse or with Y, A and N. */
function Approval({ item }: { item: ApprovalRequestItem }) {
  const api = useApi();
  const toastError = useUi((s) => s.toastError);
  const botName = useKozmo((s) => {
    const conversation = s.conversations[item.conversationId];
    return conversation ? (s.bots[conversation.botId]?.name ?? 'The bot') : 'The bot';
  });
  const [pending, setPending] = useState<string | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const focusSerial = useUi((s) => s.approvalFocus);
  const active = useKozmo((s) => s.selectedConversationId === item.conversationId);

  useEffect(() => {
    if (focusSerial > 0 && active && item.state === 'pending')
      cardRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [focusSerial, active, item.state]);

  const respond = async (optionId: string): Promise<void> => {
    setPending(optionId);
    try {
      await api.invoke('approvals.respond', { approvalId: item.approvalId, optionId });
    } catch (error) {
      toastError(asUserError(error));
    } finally {
      setPending(null);
    }
  };

  // Keys work when focus is in the card, and anywhere outside a text field for the open card.
  useEffect(() => {
    if (item.state !== 'pending' || !active) return;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditable(event.target)) return;
      const option = item.options.find((o) => optionKeys[o.kind] === event.key.toUpperCase());
      if (!option) return;
      event.preventDefault();
      void respond(option.id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- respond is stable enough per render.
  }, [item.state, item.options, active]);

  const Icon = toolIcons[item.toolKind];
  if (item.state !== 'pending') {
    const chosen = item.options.find((o) => o.id === item.chosenOptionId);
    const allowed = chosen?.kind.startsWith('allow') ?? false;
    return (
      <div
        data-testid="approval"
        data-state={item.state}
        className="flex items-center gap-2 px-2 text-sm text-fg-2"
      >
        {item.state === 'cancelled' ? (
          <X size={14} className="text-fg-3" aria-hidden />
        ) : allowed ? (
          <Check size={14} className="text-success" aria-hidden />
        ) : (
          <X size={14} className="text-danger" aria-hidden />
        )}
        <span className="min-w-0 truncate">
          {item.state === 'cancelled' ? 'Question withdrawn' : (chosen?.label ?? 'Answered')}
          <span className="text-fg-3"> · {cleanLabel(item.title)}</span>
        </span>
      </div>
    );
  }

  const onCardKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const buttons = [...(cardRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (index === -1) return;
    event.preventDefault();
    buttons[
      (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
    ]?.focus();
  };

  return (
    <div
      ref={cardRef}
      role="group"
      aria-label={`${botName} is asking for permission`}
      data-testid="approval"
      data-state={item.state}
      onKeyDown={onCardKey}
      className="anim-slide-up overflow-hidden rounded-xl border border-warning-solid/45 bg-surface shadow-[0_0_0_4px_var(--warning-soft)]"
    >
      <div className="flex items-start gap-3 px-4 pt-3.5 pb-3">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-warning-soft text-warning">
          <ShieldQuestion size={16} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-fg">
            {botName} {approvalVerb[item.toolKind] ?? 'is asking before going on'}
          </div>
          <div className="mt-1.5 flex items-center gap-2 rounded-md bg-code px-2.5 py-1.5 font-mono text-xs text-fg">
            <Icon size={13} className="shrink-0 text-fg-3" aria-hidden />
            <span className="selectable min-w-0 break-all">{cleanLabel(item.title)}</span>
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line bg-sunken/60 px-4 py-2.5">
        {item.options.map((option) => {
          const key = optionKeys[option.kind];
          const allow = option.kind.startsWith('allow');
          return (
            <Button
              key={option.id}
              size="sm"
              variant={option.kind === 'allow-once' ? 'primary' : allow ? 'secondary' : 'ghost'}
              pending={pending === option.id}
              disabled={pending !== null && pending !== option.id}
              onClick={() => void respond(option.id)}
              aria-keyshortcuts={key}
              trailing={
                key ? (
                  <span className="ml-1">
                    <Kbd combo={key} subtle onAccent={option.kind === 'allow-once'} />
                  </span>
                ) : null
              }
            >
              {option.label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

function Notice({ item }: { item: NoticeItem }) {
  const actions = useActions();
  const api = useApi();
  const toastError = useUi((s) => s.toastError);
  const [resending, setResending] = useState(false);
  const computerId = useKozmo((s) => {
    const conversation = s.conversations[item.conversationId];
    const bot = conversation ? s.bots[conversation.botId] : undefined;
    return bot?.computerId ?? null;
  });
  const lastUserText = useKozmo((s) => {
    const transcript = s.transcripts[item.conversationId];
    if (!transcript) return null;
    for (let i = transcript.itemIds.length - 1; i >= 0; i--) {
      const candidate = transcript.items[transcript.itemIds[i] ?? ''];
      if (candidate?.type === 'user-message') return candidate.text;
    }
    return null;
  });
  const canRetry = useKozmo((s) => {
    const turn = s.latestTurn[item.conversationId];
    return turn !== undefined && isTurnFinished(turn.state) && turn.id === item.turnId;
  });

  if (item.level === 'info') {
    return (
      <div
        role="status"
        data-testid="notice"
        className="flex items-center justify-center gap-2 py-1 text-xs text-fg-3"
      >
        <Info size={12} aria-hidden />
        <span>{item.message}</span>
      </div>
    );
  }

  const kind = errorAction(item.code);
  let action = null;
  if (item.level === 'error') {
    if (kind === 'open-connections')
      action = (
        <Button size="sm" onClick={actions.openConnections}>
          Open connections
        </Button>
      );
    else if (kind === 'start-computer' && computerId)
      action = (
        <Button size="sm" onClick={() => void actions.startComputer(computerId)}>
          Start the computer
        </Button>
      );
    else if (kind === 'open-settings')
      action = (
        <Button size="sm" onClick={actions.openSettings}>
          Open settings
        </Button>
      );
    else if (kind === 'retry' && canRetry && lastUserText)
      action = (
        <Button
          size="sm"
          pending={resending}
          onClick={() => {
            if (resending) return;
            setResending(true);
            api
              .invoke('conversations.send', {
                conversationId: item.conversationId,
                text: lastUserText,
              })
              .catch((error: unknown) => toastError(asUserError(error)))
              .finally(() => setResending(false));
          }}
        >
          Send again
        </Button>
      );
  }
  return (
    <Callout
      tone={item.level === 'error' ? 'danger' : 'warning'}
      title={item.level === 'error' && item.code ? errorTitle(item.code) : undefined}
      action={action}
    >
      <span data-testid="notice">{item.message}</span>
    </Callout>
  );
}
