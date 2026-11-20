import { ArrowUp, Clock3, Plug, RotateCw, Square, X } from 'lucide-react';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type SyntheticEvent,
} from 'react';
import { apiLimits } from '../../../shared/api';
import { KozmoError } from '../../../shared/errors';
import { isTurnFinished, type TurnState } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { cx, possessive } from '../../lib/format';
import {
  botLacksConnection,
  useApi,
  useKozmo,
  useKozmoStore,
  type KozmoState,
} from '../../store/store';
import { getDraft, setDraft, useUi, type QueuedMessage } from '../../store/ui';
import { useActions } from '../actions';
import { Button, IconButton, Spinner } from '../primitives/Button';
import { Callout, StatusDot } from '../primitives/States';

const stateLabel: Record<TurnState, string> = {
  queued: 'Getting ready',
  running: 'Working',
  'waiting-approval': 'Waiting for you',
  completed: '',
  cancelled: 'Stopped',
  failed: 'Did not finish',
};

type Block =
  | { kind: 'none' }
  | { kind: 'disconnected'; provider: string; ways: string }
  | { kind: 'engine-missing'; title: string; message: string }
  | { kind: 'not-installed'; provider: string; hint: string | null }
  | { kind: 'checking'; provider: string }
  | { kind: 'computer-busy'; label: string }
  | { kind: 'computer-error'; message: string; computerId: string }
  | { kind: 'archived' };

/**
 * The message box. Its text lives in local state, so typing never touches a store. While the
 * bot works, Enter queues the message; it is sent when the turn ends.
 *
 * Without `conversationId` it starts a new conversation on the first send.
 */
export function Composer({
  botId,
  conversationId,
  active,
}: {
  botId: string;
  conversationId: string | null;
  active: boolean;
}) {
  const api = useApi();
  const store = useKozmoStore();
  const actions = useActions();
  const draftKey = conversationId ?? `new:${botId}`;
  const [text, setText] = useState(() => getDraft(draftKey));
  const [sending, setSending] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const createdRef = useRef<string | null>(null);
  const toastError = useUi((s) => s.toastError);
  const enqueue = useUi((s) => s.enqueue);

  const botName = useKozmo((s) => s.bots[botId]?.name ?? 'the bot');
  const turnState = useKozmo((s) =>
    conversationId ? (s.latestTurn[conversationId]?.state ?? null) : null,
  );
  const busy = turnState !== null && !isTurnFinished(turnState);
  const blockKey = useKozmo((s) => JSON.stringify(computeBlock(s, botId, conversationId)));
  const block = useMemo(() => JSON.parse(blockKey) as Block, [blockKey]);

  // Focus requests (Mod+L, new conversation) go to the visible composer.
  const focusSerial = useUi((s) => s.composerFocus);
  useEffect(() => {
    if (active) inputRef.current?.focus();
  }, [focusSerial, active]);

  const onChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    setText(event.target.value);
    setDraft(draftKey, event.target.value);
  };

  const clear = (): void => {
    setText('');
    setDraft(draftKey, '');
  };

  const canQueue = conversationId !== null && (busy || block.kind === 'computer-busy');
  const blocked =
    block.kind === 'disconnected' ||
    block.kind === 'checking' ||
    block.kind === 'archived' ||
    block.kind === 'engine-missing' ||
    block.kind === 'not-installed';

  const send = async (): Promise<void> => {
    const message = text.trim();
    if (!message || blocked || sending) return;
    if (message.length > apiLimits.maxMessageChars) {
      toastError({ code: 'VALIDATION', message: 'This message is too long to send.' });
      return;
    }
    useUi.getState().showLatest();
    if (canQueue && conversationId) {
      enqueue(conversationId, message);
      clear();
      return;
    }
    setSending(true);
    // The box empties at once, so what the person types while it sends is theirs to keep; a
    // message that could not be sent comes back.
    clear();
    try {
      let target = conversationId;
      if (target === null) {
        // A conversation made by an earlier attempt that failed to send is used again.
        const made = createdRef.current;
        target =
          made && store.getState().conversations[made]
            ? made
            : (await api.invoke('conversations.create', { botId, title: null })).id;
        createdRef.current = target;
        await api.invoke('conversations.send', { conversationId: target, text: message });
        createdRef.current = null;
        await store.getState().selectConversation(target);
      } else {
        await api.invoke('conversations.send', { conversationId: target, text: message });
      }
    } catch (error) {
      if (error instanceof KozmoError && error.code === 'TURN_IN_PROGRESS' && conversationId) {
        enqueue(conversationId, message);
      } else {
        const current = inputRef.current?.value ?? '';
        const restored = current.trim() ? `${message}\n${current}` : message;
        setText(restored);
        setDraft(draftKey, restored);
        toastError(asUserError(error));
      }
    } finally {
      setSending(false);
    }
  };

  const onSubmit = (event: SyntheticEvent): void => {
    event.preventDefault();
    void send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    } else if (event.key === 'Escape') {
      inputRef.current?.blur();
    }
  };

  if (block.kind === 'archived' && conversationId) {
    return <ArchivedBar conversationId={conversationId} />;
  }

  const placeholder = busy ? `Add a message for when ${botName} is done` : `Message ${botName}`;
  const sendLabel = canQueue ? `Send when ${botName} is ready` : 'Send';

  return (
    <div className="shrink-0 px-6 pb-4">
      <div className="mx-auto w-full max-w-reading">
        {conversationId ? <Queue conversationId={conversationId} /> : null}
        {block.kind === 'disconnected' ? (
          <Callout
            tone="warning"
            className="mb-2"
            icon={<Plug size={16} className="text-warning" aria-hidden />}
            title={`${block.provider} is not connected`}
            action={
              <Button size="sm" onClick={actions.openConnections}>
                Connect
              </Button>
            }
          >
            Connect it with {block.ways} so {botName} can answer. Your message is kept.
          </Callout>
        ) : block.kind === 'engine-missing' ? (
          <Callout
            tone="warning"
            className="mb-2"
            title={block.title}
            action={
              <Button
                size="sm"
                icon={<RotateCw size={14} aria-hidden />}
                onClick={() => void store.getState().refreshEngine()}
              >
                Check again
              </Button>
            }
          >
            {block.message} Your message is kept.
          </Callout>
        ) : block.kind === 'not-installed' ? (
          <Callout
            tone="warning"
            className="mb-2"
            title={`${block.provider} is not installed on this machine`}
          >
            {botName} works on this machine and needs {block.provider} there.{' '}
            {block.hint ? <span className="font-mono text-xs text-fg">{block.hint}</span> : null}
          </Callout>
        ) : block.kind === 'computer-error' ? (
          <Callout
            tone="danger"
            className="mb-2"
            title={`${possessive(botName)} computer has a problem`}
            action={
              <Button
                size="sm"
                icon={<RotateCw size={14} aria-hidden />}
                onClick={() => void actions.startComputer(block.computerId)}
              >
                Try again
              </Button>
            }
          >
            {block.message}
          </Callout>
        ) : null}
        <form
          onSubmit={onSubmit}
          className={cx(
            'rounded-xl border bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.04)] transition-[border-color,box-shadow] duration-(--dur-fast)',
            'border-line-strong focus-within:border-accent focus-within:shadow-[0_0_0_3px_var(--accent-soft)]',
          )}
        >
          <label htmlFor={`composer-${draftKey}`} className="sr-only">
            Message {botName}
          </label>
          <textarea
            id={`composer-${draftKey}`}
            ref={inputRef}
            data-testid="composer-input"
            rows={1}
            value={text}
            onChange={onChange}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            spellCheck
            className="block max-h-[min(40vh,320px)] min-h-[48px] w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base text-fg [field-sizing:content] placeholder:text-fg-3 focus:outline-none focus-visible:outline-none"
          />
          <div className="flex items-center gap-2 px-2.5 pb-2.5">
            <ComposerStatus turnState={turnState} block={block} conversationId={conversationId} />
            <div className="ml-auto flex items-center gap-1.5">
              {busy && conversationId ? (
                <IconButton
                  label={`Stop ${botName}`}
                  shortcut="Mod+."
                  data-testid="stop"
                  onClick={actions.stop}
                  className="border border-line-strong"
                  tooltipSide="top"
                >
                  <Square size={12} fill="currentColor" aria-hidden />
                </IconButton>
              ) : null}
              <IconButton
                label={sendLabel}
                type="submit"
                data-testid="send"
                disabled={!text.trim() || blocked}
                pending={sending}
                tooltipSide="top"
                className={cx(
                  text.trim() && !blocked
                    ? '!bg-accent !text-accent-fg hover:!bg-accent-hover'
                    : '!bg-hover !text-fg-3',
                  'rounded-lg',
                )}
              >
                {canQueue ? <Clock3 size={15} aria-hidden /> : <ArrowUp size={16} aria-hidden />}
              </IconButton>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

function computeBlock(s: KozmoState, botId: string, conversationId: string | null): Block {
  const bot = s.bots[botId];
  if (!bot) return { kind: 'none' };
  if (conversationId && s.conversations[conversationId]?.archivedAt != null)
    return { kind: 'archived' };
  const provider = s.providers.find((p) => p.id === bot.providerId);
  const connection = s.connections[bot.providerId];
  const computer = s.computers[bot.computerId];
  const kind = computer?.kind ?? 'container';
  if (connection?.state === 'checking')
    return { kind: 'checking', provider: provider?.name ?? 'The agent' };
  // A bot on this machine uses the agent's own sign-in there; free models need none at all.
  if (botLacksConnection(s, botId) && connection) {
    const ways = (provider?.connectionMethods ?? [])
      .filter((m) => m.computerKinds.includes('container'))
      .map((m) => (m.method === 'api-key' ? 'an API key' : `your ${m.label}`));
    return {
      kind: 'disconnected',
      provider: provider?.name ?? 'The agent',
      ways: ways.length > 0 ? ways.join(' or ') : 'its sign-in',
    };
  }
  if (kind === 'local' && provider?.local && !provider.local.found)
    return { kind: 'not-installed', provider: provider.name, hint: provider.local.installHint };
  if (kind === 'container' && (s.engine?.state === 'missing' || s.engine?.state === 'error'))
    return {
      kind: 'engine-missing',
      title: s.engineSeen ? 'The container engine stopped' : 'No container engine found',
      message: s.engineSeen
        ? `The container engine stopped, so ${possessive(bot.name)} computer is out of reach. Start it again; Kozmo reconnects by itself.`
        : `${bot.name} works in an isolated computer, which needs a container engine. ${s.engine.error?.message ?? ''}`.trim(),
    };
  const progress = computer ? s.progress[computer.id]?.latest : undefined;
  if (computer?.state === 'creating')
    return {
      kind: 'computer-busy',
      label: progress ? progress.label : `${possessive(bot.name)} computer is being prepared`,
    };
  if (computer?.state === 'starting')
    return { kind: 'computer-busy', label: `${possessive(bot.name)} computer is starting` };
  if (computer?.state === 'error')
    return {
      kind: 'computer-error',
      message: computer.error?.message ?? `${possessive(bot.name)} computer has a problem.`,
      computerId: computer.id,
    };
  return { kind: 'none' };
}

function ComposerStatus({
  turnState,
  block,
  conversationId,
}: {
  turnState: TurnState | null;
  block: Block;
  conversationId: string | null;
}) {
  const focusApproval = useUi((s) => s.focusApproval);
  let content = null;
  if (block.kind === 'checking') {
    content = (
      <span className="flex items-center gap-2 text-fg-2">
        <Spinner size={12} /> Checking {block.provider}
      </span>
    );
  } else if (block.kind === 'computer-busy' && !(turnState && !isTurnFinished(turnState))) {
    content = (
      <span className="flex items-center gap-2 text-fg-2">
        <Spinner size={12} /> {block.label}
      </span>
    );
  } else if (turnState === 'waiting-approval') {
    content = (
      <button
        type="button"
        onClick={focusApproval}
        className="flex items-center gap-2 rounded-sm text-warning hover:underline"
      >
        <StatusDot tone="warning" pulse /> Waiting for you
      </button>
    );
  } else if (turnState === 'running' || turnState === 'queued') {
    content = (
      <span className="flex items-center gap-2 text-fg-2">
        <StatusDot tone="accent" pulse /> {stateLabel[turnState]}
      </span>
    );
  } else if (turnState === 'cancelled' || turnState === 'failed') {
    content = <span className="text-fg-3">{stateLabel[turnState]}</span>;
  } else if (turnState === 'completed') {
    // Heard once by screen readers when a reply ends; nothing to show.
    content = <span className="sr-only">Done</span>;
  }
  return (
    <span
      className="flex min-w-0 items-center pl-1.5 text-xs"
      data-testid={conversationId ? 'turn-state' : undefined}
      data-state={turnState ?? 'none'}
      aria-live="polite"
    >
      {content}
    </span>
  );
}

/** Conversations whose queued message is on its way, so it is never sent twice. */
const sendingQueues = new Set<string>();

/** The queue of one conversation and whether its first message waits for the person. */
function useQueue(conversationId: string) {
  const queue = useUi((s) => s.queues[conversationId]);
  const turnState = useKozmo((s) => s.latestTurn[conversationId]?.state ?? null);
  const turnEndedAt = useKozmo((s) => s.latestTurn[conversationId]?.endedAt ?? null);
  const computerBusy = useKozmo((s) => {
    const bot = s.bots[s.conversations[conversationId]?.botId ?? ''];
    const state = bot ? s.computers[bot.computerId]?.state : undefined;
    return state === 'creating' || state === 'starting';
  });
  const busy = turnState !== null && !isTurnFinished(turnState);
  const first = queue?.[0];
  // After a stop or a failure, or a send that failed, the next message waits to be sent by hand.
  const paused =
    first?.failed === true ||
    (first !== undefined &&
      (turnState === 'cancelled' || turnState === 'failed') &&
      turnEndedAt !== null &&
      turnEndedAt >= first.queuedAt);
  return { queue, first, paused, ready: first !== undefined && !busy && !computerBusy && !paused };
}

function useSendQueued(conversationId: string): (message: QueuedMessage) => Promise<void> {
  const api = useApi();
  return async (message) => {
    if (sendingQueues.has(conversationId)) return;
    sendingQueues.add(conversationId);
    const ui = useUi.getState();
    ui.dequeue(conversationId, message.id);
    try {
      await api.invoke('conversations.send', { conversationId, text: message.text });
    } catch (error) {
      ui.requeueFailed(conversationId, message);
      ui.toastError(asUserError(error), 'A queued message was not sent');
    } finally {
      sendingQueues.delete(conversationId);
    }
  };
}

/**
 * Sends queued messages as turns end, for every conversation, whether or not it is on screen
 * (the person may be in Settings, or have moved on to other conversations).
 */
export function QueueSenders() {
  const ids = useUi((s) =>
    Object.keys(s.queues)
      .filter((id) => (s.queues[id]?.length ?? 0) > 0)
      .join(','),
  );
  if (!ids) return null;
  return ids.split(',').map((id) => <QueueSender key={id} conversationId={id} />);
}

function QueueSender({ conversationId }: { conversationId: string }) {
  const { first, ready } = useQueue(conversationId);
  const sendQueued = useSendQueued(conversationId);
  useEffect(() => {
    if (ready && first) void sendQueued(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sendQueued reads current values.
  }, [first, ready]);
  return null;
}

/** Messages waiting to be sent, above the box. Sent one at a time as turns end. */
function Queue({ conversationId }: { conversationId: string }) {
  const { queue, first, paused } = useQueue(conversationId);
  const dequeue = useUi((s) => s.dequeue);
  const sendQueued = useSendQueued(conversationId);

  if (!queue || queue.length === 0) return null;
  return (
    <ul aria-label="Queued messages" className="mb-2 flex flex-col gap-1">
      {queue.map((message) => (
        <li
          key={message.id}
          className="anim-slide-up flex items-center gap-2 rounded-lg border border-dashed border-line-strong bg-surface/60 py-1 pr-1 pl-3 text-sm"
        >
          <Clock3 size={13} className="shrink-0 text-fg-3" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-fg-2" title={message.text}>
            {message.text}
          </span>
          {paused && message === first ? (
            <Button size="xs" variant="ghost" onClick={() => void sendQueued(message)}>
              Send now
            </Button>
          ) : (
            <span className="text-2xs text-fg-3">Queued</span>
          )}
          <IconButton
            label="Remove from queue"
            size="xs"
            onClick={() => dequeue(conversationId, message.id)}
          >
            <X size={13} aria-hidden />
          </IconButton>
        </li>
      ))}
    </ul>
  );
}

function ArchivedBar({ conversationId }: { conversationId: string }) {
  const api = useApi();
  const [pending, setPending] = useState(false);
  const toastError = useUi((s) => s.toastError);
  return (
    <div className="shrink-0 px-6 pb-4">
      <div className="mx-auto flex w-full max-w-reading items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 text-sm text-fg-2">
        <span className="flex-1">This conversation is archived. Restore it to continue.</span>
        <Button
          size="sm"
          pending={pending}
          onClick={() => {
            setPending(true);
            api
              .invoke('conversations.restore', { conversationId })
              .catch((error: unknown) => toastError(asUserError(error)))
              .finally(() => setPending(false));
          }}
        >
          Restore
        </Button>
      </div>
    </div>
  );
}
