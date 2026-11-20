import { ArrowDown, History } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isTurnFinished } from '../../../shared/model';
import { formatCost, formatCount, possessive } from '../../lib/format';
import { useChatVirtualizer } from '../../lib/virtual/chatVirtualizer';
import { EMPTY_IDS, useKozmo, useKozmoStore } from '../../store/store';
import { useUi } from '../../store/ui';
import { Avatar } from '../bots/Avatar';
import { Button, Spinner } from '../primitives/Button';
import { ErrorState, Skeleton } from '../primitives/States';
import { AuthorLine, ItemView } from './Items';
import { deriveRows, estimateRow, reuseRows, type TranscriptRow } from './rows';
import { ToolGroup } from './ToolCalls';

/**
 * The conversation itself: a virtual list of rows that follows the bottom while the bot
 * writes, unless the person scrolled up to read.
 */
export function Transcript({
  conversationId,
  botId,
  active,
}: {
  conversationId: string;
  botId: string;
  active: boolean;
}) {
  const store = useKozmoStore();
  const itemIds = useKozmo((s) => s.transcripts[conversationId]?.itemIds ?? EMPTY_IDS);
  const hasMore = useKozmo((s) => s.transcripts[conversationId]?.hasMore ?? false);
  const loading = useKozmo((s) => s.transcripts[conversationId]?.loading ?? true);
  const error = useKozmo((s) => s.transcripts[conversationId]?.error ?? null);

  const [previousRows, setPreviousRows] = useState<readonly TranscriptRow[]>([]);
  const rows = useMemo(
    () =>
      reuseRows(
        previousRows,
        deriveRows(itemIds, store.getState().transcripts[conversationId]?.items ?? {}, hasMore),
      ),
    // Only the inputs that change the rows; `previousRows` is what they are compared with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [itemIds, hasMore, store, conversationId],
  );
  if (rows !== previousRows) setPreviousRows(rows);
  const estimate = useCallback(
    (row: TranscriptRow) =>
      estimateRow(row, store.getState().transcripts[conversationId]?.items ?? {}),
    [store, conversationId],
  );
  const loadEarlier = useCallback(() => {
    const transcript = store.getState().transcripts[conversationId];
    if (transcript?.hasMore && !transcript.loadingEarlier)
      void store.getState().run(() => store.getState().loadEarlier(conversationId));
  }, [store, conversationId]);

  const {
    scrollerRef,
    contentRef,
    measure,
    visible,
    before,
    after,
    pinned,
    scrollToBottom,
    scrollToKey,
  } = useChatVirtualizer({
    rows,
    estimate,
    cacheKey: conversationId,
    onNearTop: loadEarlier,
  });

  // "Go to the question waiting for you".
  const approvalFocus = useUi((s) => s.approvalFocus);
  const lastFocus = useRef(approvalFocus);
  useEffect(() => {
    if (!active || approvalFocus === lastFocus.current) return;
    lastFocus.current = approvalFocus;
    const s = store.getState();
    const transcript = s.transcripts[conversationId];
    if (!transcript) return;
    for (let i = transcript.itemIds.length - 1; i >= 0; i--) {
      const item = transcript.items[transcript.itemIds[i] ?? ''];
      if (item?.type === 'approval-request' && item.state === 'pending') {
        scrollToKey(item.id);
        break;
      }
    }
  }, [approvalFocus, active, conversationId, store, scrollToKey]);

  // The person sent a message: show the end of the conversation, where it appears.
  const followLatest = useUi((s) => s.followLatest);
  const lastFollow = useRef(followLatest);
  useEffect(() => {
    if (!active || followLatest === lastFollow.current) return;
    lastFollow.current = followLatest;
    scrollToBottom();
  }, [followLatest, active, scrollToBottom]);

  const botName = useKozmo((s) => s.bots[botId]?.name ?? 'the bot');
  const lastItemId = itemIds[itemIds.length - 1];

  if (error && itemIds.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <ErrorState
          error={error}
          title="This conversation did not load"
          onRetry={() => store.getState().reloadTranscript(conversationId)}
        />
      </div>
    );
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scrollerRef}
        tabIndex={0}
        role="region"
        aria-label={`Conversation with ${botName}`}
        data-testid="transcript"
        data-items={itemIds.length}
        data-loading={loading}
        className={`bot-tint absolute inset-0 overflow-y-auto focus-visible:outline-offset-[-2px] ${active ? '[will-change:scroll-position]' : ''}`}
      >
        <div ref={contentRef} className="mx-auto w-full max-w-reading px-6 pt-6">
          {loading && itemIds.length === 0 ? (
            <TranscriptSkeleton />
          ) : itemIds.length === 0 ? (
            <EmptyConversation botId={botId} />
          ) : null}
          <div style={{ height: before }} aria-hidden />
          {visible.map((row) => (
            <div
              key={row.key}
              ref={measure(row.key)}
              data-vkey={row.key}
              className={rowSpacing(row)}
            >
              <RowView
                row={row}
                conversationId={conversationId}
                botId={botId}
                isLast={row.kind === 'item' && row.itemId === lastItemId}
                onLoadEarlier={loadEarlier}
              />
            </div>
          ))}
          <div style={{ height: after }} aria-hidden />
        </div>
      </div>
      {!pinned && itemIds.length > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center">
          <Button
            size="sm"
            className="anim-pop-in pointer-events-auto rounded-full shadow-(--shadow-pop)"
            icon={<ArrowDown size={14} aria-hidden />}
            onClick={scrollToBottom}
          >
            Jump to latest
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function rowSpacing(row: TranscriptRow): string {
  switch (row.kind) {
    case 'item':
      if (row.type === 'user-message') return 'pt-5 pb-3';
      return row.author ? 'pt-2 pb-2' : 'pb-2';
    case 'tools':
      return row.author ? 'pt-2 pb-1' : 'pb-1';
    case 'footer':
      return 'pt-1 pb-6';
    default:
      return 'pb-3';
  }
}

const RowView = memo(function RowView({
  row,
  conversationId,
  botId,
  isLast,
  onLoadEarlier,
}: {
  row: TranscriptRow;
  conversationId: string;
  botId: string;
  isLast: boolean;
  onLoadEarlier: () => void;
}) {
  switch (row.kind) {
    case 'load-earlier':
      return <LoadEarlier conversationId={conversationId} onLoad={onLoadEarlier} />;
    case 'footer':
      return <TurnFooter conversationId={conversationId} botId={botId} />;
    case 'tools':
      return (
        <article aria-label="Steps" data-testid="item" data-type="tool-call">
          {row.author ? (
            <ToolAuthor
              conversationId={conversationId}
              botId={botId}
              firstId={row.itemIds[0] ?? ''}
            />
          ) : null}
          <ToolGroup conversationId={conversationId} itemIds={row.itemIds} />
        </article>
      );
    case 'item':
      return (
        <article
          data-testid="item"
          data-type={row.type}
          aria-label={row.type === 'user-message' ? 'You' : undefined}
        >
          <ItemView
            conversationId={conversationId}
            itemId={row.itemId}
            botId={botId}
            author={row.author}
            isLast={isLast}
          />
        </article>
      );
  }
});

function ToolAuthor({
  conversationId,
  botId,
  firstId,
}: {
  conversationId: string;
  botId: string;
  firstId: string;
}) {
  const createdAt = useKozmo((s) => s.transcripts[conversationId]?.items[firstId]?.createdAt ?? 0);
  return <AuthorLine botId={botId} createdAt={createdAt} />;
}

function LoadEarlier({ conversationId, onLoad }: { conversationId: string; onLoad: () => void }) {
  const loading = useKozmo((s) => s.transcripts[conversationId]?.loadingEarlier ?? false);
  return (
    <div className="flex justify-center">
      <Button
        size="sm"
        variant="ghost"
        pending={loading}
        icon={<History size={14} aria-hidden />}
        onClick={onLoad}
      >
        Load earlier messages
      </Button>
    </div>
  );
}

/** The state of the latest turn, under the last message. */
function TurnFooter({ conversationId, botId }: { conversationId: string; botId: string }) {
  const turn = useKozmo((s) => s.latestTurn[conversationId]);
  const bot = useKozmo((s) => s.bots[botId]);
  const computerState = useKozmo((s) => (bot ? s.computers[bot.computerId]?.state : undefined));
  const progressLabel = useKozmo((s) =>
    bot ? (s.progress[bot.computerId]?.latest.label ?? null) : null,
  );
  const lastIsStreamingText = useKozmo((s) => {
    const transcript = s.transcripts[conversationId];
    const last = transcript?.items[transcript.itemIds[transcript.itemIds.length - 1] ?? ''];
    return last?.type === 'bot-message' && last.text.length > 0;
  });
  const focusApproval = useUi((s) => s.focusApproval);
  if (!turn || !bot) return <div className="h-2" />;

  if (!isTurnFinished(turn.state)) {
    if (turn.state === 'waiting-approval') {
      return (
        <div className="flex items-center gap-2 text-sm text-warning" role="status">
          <Avatar avatar={bot.avatar} size={18} mood="waiting" />
          <span>Waiting for your answer</span>
          <Button size="xs" variant="ghost" onClick={focusApproval}>
            Answer
          </Button>
        </div>
      );
    }
    const label =
      turn.state === 'queued'
        ? computerState === 'creating'
          ? `Preparing ${possessive(bot.name)} computer`
          : computerState === 'starting' ||
              computerState === 'stopped' ||
              computerState === 'missing'
            ? `Starting ${possessive(bot.name)} computer`
            : 'Getting ready'
        : `${bot.name} is working`;
    if (turn.state === 'running' && lastIsStreamingText) return <div className="h-6" />;
    return (
      <div className="flex h-6 items-center gap-2.5 text-sm text-fg-2" role="status">
        <Avatar avatar={bot.avatar} size={18} mood="working" />
        <span>{label}</span>
        {turn.state === 'queued' && progressLabel ? (
          <span className="min-w-0 truncate text-fg-3" data-testid="footer-progress">
            {progressLabel}
          </span>
        ) : null}
        <span className="kz-dots flex items-center gap-1 text-fg-3" aria-hidden>
          <span />
          <span />
          <span />
        </span>
      </div>
    );
  }

  const usage = turn.usage;
  const parts: string[] = [];
  if (turn.state === 'cancelled')
    parts.push(turn.error?.code === 'APP_CLOSING' ? 'Stopped when Kozmo closed' : 'Stopped');
  if (usage?.contextUsed != null && usage.contextSize != null)
    parts.push(`${formatCount(usage.contextUsed)} of ${formatCount(usage.contextSize)} context`);
  else if (usage?.contextUsed != null) parts.push(`${formatCount(usage.contextUsed)} context`);
  if (usage?.costAmount != null) parts.push(formatCost(usage.costAmount, usage.costCurrency));
  if (parts.length === 0) return <div className="h-2" />;
  return (
    <div className="flex h-5 items-center gap-2 text-2xs text-fg-3 tnum" data-testid="turn-meta">
      {usage?.contextUsed != null && usage.contextSize ? (
        <span className="h-1 w-12 overflow-hidden rounded-full bg-hover" aria-hidden>
          <span
            className="block h-full origin-left rounded-full bg-fg-3"
            style={{ transform: `scaleX(${Math.min(1, usage.contextUsed / usage.contextSize)})` }}
          />
        </span>
      ) : null}
      {parts.join(' · ')}
    </div>
  );
}

function TranscriptSkeleton() {
  return (
    <div role="status" aria-label="Loading the conversation" className="flex flex-col gap-8 pt-4">
      <div className="flex justify-end">
        <Skeleton className="h-9 w-2/5 rounded-xl" />
      </div>
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <Skeleton className="size-5 rounded-full" />
          <Skeleton className="h-3 w-20" />
        </div>
        <Skeleton className="h-3 w-11/12" />
        <Skeleton className="h-3 w-10/12" />
        <Skeleton className="h-3 w-7/12" />
      </div>
      <div className="flex justify-end">
        <Skeleton className="h-9 w-1/3 rounded-xl" />
      </div>
      <div className="flex flex-col gap-2.5">
        <Skeleton className="h-8 w-1/2" />
        <Skeleton className="h-3 w-9/12" />
      </div>
    </div>
  );
}

function EmptyConversation({ botId }: { botId: string }) {
  return (
    <div className="flex flex-col items-center gap-3 pt-[12vh] pb-8 text-center">
      <BotIntro botId={botId} size={72} />
    </div>
  );
}

/** A bot's face, name, role and where it works, for a conversation with nothing in it yet. */
export function BotIntro({ botId, size }: { botId: string; size: number }) {
  const bot = useKozmo((s) => s.bots[botId]);
  const local = useKozmo((s) => (bot ? s.computers[bot.computerId]?.kind === 'local' : false));
  if (!bot) return null;
  return (
    <>
      <Avatar avatar={bot.avatar} size={size} />
      <div className="text-xl font-semibold tracking-[-0.01em] text-fg">{bot.name}</div>
      {bot.role ? <div className="-mt-2 text-sm text-fg-2">{bot.role}</div> : null}
      <p className="max-w-[380px] text-sm text-fg-2">
        {local
          ? `${bot.name} works in a folder on this machine. Ask for something and watch it happen there.`
          : `${bot.name} works on its own computer. Ask for something and watch it happen there.`}
      </p>
    </>
  );
}

export function TranscriptLoading() {
  return (
    <div className="flex flex-1 items-center justify-center text-fg-3">
      <Spinner />
    </div>
  );
}
