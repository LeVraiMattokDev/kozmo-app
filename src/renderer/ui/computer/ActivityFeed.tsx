import { CircleAlert, Radio } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import type { Item, ToolKind } from '../../../shared/model';
import { cleanLabel } from '../../lib/ansi';
import { cx, formatRelative } from '../../lib/format';
import { useKozmo, type KozmoState } from '../../store/store';
import { useActions } from '../actions';
import { toolIcons } from '../conversation/ToolCalls';
import { useNow } from '../hooks';
import { Button, Spinner } from '../primitives/Button';
import { Segmented } from '../primitives/Form';
import { EmptyState } from '../primitives/States';

type Filter = 'all' | 'commands' | 'files';
const fileKinds: readonly ToolKind[] = ['edit', 'delete', 'move', 'read'];
const LIMIT = 200;

// Tool-call ids per transcript id list. Id lists only change when items are added, so the scan
// runs once per new item, not per streamed chunk.
const scanCache = new WeakMap<readonly string[], string[]>();
function toolIds(itemIds: readonly string[], items: Readonly<Record<string, Item>>): string[] {
  let ids = scanCache.get(itemIds);
  if (!ids) {
    ids = itemIds.filter((id) => items[id]?.type === 'tool-call');
    scanCache.set(itemIds, ids);
  }
  return ids;
}

/** "conversationId itemId" pairs of the bot's tool calls, newest first, as one string. */
function feedKey(s: KozmoState, botId: string): string {
  const conversations = new Set(s.conversationsByBot[botId] ?? []);
  if (s.selectedBotId === botId && s.selectedConversationId)
    conversations.add(s.selectedConversationId);
  const entries: [number, string][] = [];
  for (const conversationId of conversations) {
    const transcript = s.transcripts[conversationId];
    if (!transcript) continue;
    for (const id of toolIds(transcript.itemIds, transcript.items)) {
      const item = transcript.items[id];
      if (item)
        entries.push([
          item.createdAt * 10_000 + (item.seq % 10_000),
          `${conversationId} ${id} ${item.type === 'tool-call' ? item.kind : 'other'}`,
        ]);
    }
  }
  entries.sort((a, b) => b[0] - a[0]);
  return entries
    .slice(0, LIMIT)
    .map((e) => e[1])
    .join('\n');
}

/** What the bot is doing on its computer: commands and file changes, live, newest first. */
export function ActivityFeed({ botId }: { botId: string }) {
  const key = useKozmo((s) => feedKey(s, botId));
  const [filter, setFilter] = useState<Filter>('all');
  // The newest entries first; more on request, so opening the panel stays instant.
  const [shown, setShown] = useState(40);
  const entries = useMemo(() => {
    const all = key
      ? key.split('\n').map((line) => line.split(' ') as [string, string, ToolKind])
      : [];
    return all.filter(([, , kind]) =>
      filter === 'all'
        ? true
        : filter === 'commands'
          ? kind === 'execute'
          : fileKinds.includes(kind),
    );
  }, [key, filter]);
  const botName = useKozmo((s) => s.bots[botId]?.name ?? 'The bot');
  const now = useNow(30_000);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-3 pb-2">
        <Segmented<Filter>
          label="Show"
          size="sm"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'commands', label: 'Commands' },
            { value: 'files', label: 'Files' },
          ]}
        />
        <LiveBadge botId={botId} />
      </div>
      {entries.length === 0 ? (
        <EmptyState size="sm" icon={<Radio size={20} aria-hidden />} title="Nothing yet">
          Commands {botName} runs and files it changes appear here as they happen.
        </EmptyState>
      ) : (
        <ol aria-label="Activity" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {entries.slice(0, shown).map(([conversationId, itemId]) => (
            <FeedRow key={itemId} conversationId={conversationId} itemId={itemId} now={now} />
          ))}
          {entries.length > shown ? (
            <li className="flex justify-center pt-2">
              <Button size="sm" variant="ghost" onClick={() => setShown(shown + 80)}>
                Show earlier activity
              </Button>
            </li>
          ) : null}
        </ol>
      )}
    </div>
  );
}

function LiveBadge({ botId }: { botId: string }) {
  const working = useKozmo((s) => s.activity[botId]?.state === 'working');
  if (!working) return null;
  return (
    <span className="flex items-center gap-1.5 text-xs text-accent-text">
      <span className="relative flex size-2">
        <span className="kz-ring text-accent" />
        <span className="relative size-2 rounded-full bg-accent" />
      </span>
      Live
    </span>
  );
}

const FeedRow = memo(function FeedRow({
  conversationId,
  itemId,
  now,
}: {
  conversationId: string;
  itemId: string;
  now: number;
}) {
  const item = useKozmo((s) => s.transcripts[conversationId]?.items[itemId]);
  const conversationTitle = useKozmo((s) => s.conversations[conversationId]?.title ?? '');
  const actions = useActions();
  if (item?.type !== 'tool-call') return null;
  const Icon = toolIcons[item.kind];
  const target =
    item.kind === 'execute'
      ? item.input
      : (item.diffs[0]?.path ?? item.locations[0]?.path ?? item.input ?? null);
  return (
    <li className="[contain-intrinsic-size:auto_64px] [content-visibility:auto]">
      <button
        type="button"
        onClick={() => actions.selectConversation(conversationId)}
        className="group/feed flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left hover:bg-hover"
      >
        <span
          className={cx(
            'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md',
            item.status === 'failed' ? 'bg-danger-soft text-danger' : 'bg-hover text-fg-2',
          )}
        >
          <Icon size={13} aria-hidden />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-2">
            <span
              className="min-w-0 flex-1 truncate text-sm text-fg"
              title={cleanLabel(item.title)}
            >
              {cleanLabel(item.title)}
            </span>
            {item.status === 'running' ? (
              <Spinner size={12} className="text-accent-text" />
            ) : item.status === 'failed' ? (
              <CircleAlert size={13} className="text-danger" aria-label="Failed" />
            ) : null}
          </span>
          {target && target !== item.title ? (
            <span className="truncate font-mono text-2xs text-fg-2" title={cleanLabel(target)}>
              {cleanLabel(target)}
            </span>
          ) : null}
          <span className="truncate text-2xs text-fg-3">
            {formatRelative(item.createdAt, now)} · {conversationTitle}
          </span>
        </span>
      </button>
    </li>
  );
});
