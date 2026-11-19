import { memo } from 'react';
import type { Item } from '../../shared/model';
import { useApi, useKozmo } from '../store/store';

const EMPTY: string[] = [];

/**
 * The transcript. The scroller uses `column-reverse`, so the browser keeps it pinned to the
 * newest message while text streams in, without reading layout from script. Each row reads its
 * own item, so an append re-renders one row.
 */
export function TranscriptView({ conversationId }: { conversationId: string }) {
  const itemIds = useKozmo((s) => s.transcripts[conversationId]?.itemIds ?? EMPTY);
  const hasMore = useKozmo((s) => s.transcripts[conversationId]?.hasMore ?? false);
  const loadEarlier = useKozmo((s) => s.loadEarlier);
  const run = useKozmo((s) => s.run);
  return (
    <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto" data-testid="transcript">
      <ol className="flex flex-col gap-3 px-6 py-4" aria-label="Conversation">
        {hasMore ? (
          <li>
            <button
              type="button"
              className="text-sm text-muted underline"
              onClick={() => void run(() => loadEarlier(conversationId))}
            >
              Load earlier messages
            </button>
          </li>
        ) : null}
        {itemIds.map((id) => (
          <ItemRow key={id} conversationId={conversationId} itemId={id} />
        ))}
      </ol>
    </div>
  );
}

const ItemRow = memo(function ItemRow({
  conversationId,
  itemId,
}: {
  conversationId: string;
  itemId: string;
}) {
  const item = useKozmo((s) => s.transcripts[conversationId]?.items[itemId]);
  if (!item) return null;
  return (
    <li className="kz-item" data-testid="item" data-type={item.type}>
      <ItemBody item={item} />
    </li>
  );
});

function ItemBody({ item }: { item: Item }) {
  switch (item.type) {
    case 'user-message':
      return (
        <div className="ml-auto max-w-[80%] rounded-kz bg-surface-2 px-3 py-2 whitespace-pre-wrap">
          {item.text}
        </div>
      );
    case 'bot-message':
      // Markdown rendering belongs to the interface work; text is shown as data for now.
      return (
        <div className="whitespace-pre-wrap" data-testid="bot-message">
          {item.text}
        </div>
      );
    case 'thought':
      return <div className="text-sm whitespace-pre-wrap text-muted italic">{item.text}</div>;
    case 'tool-call':
      return (
        <div
          className="rounded-kz border border-line bg-surface px-3 py-2 text-sm"
          data-testid="tool-call"
          data-kind={item.kind}
          data-status={item.status}
        >
          <div className="flex gap-2">
            <span className="font-medium">{item.title}</span>
            <span className="text-muted">{item.status}</span>
          </div>
          {item.input ? <div className="font-mono text-xs text-muted">{item.input}</div> : null}
          {item.output ? (
            <pre className="mt-1 max-h-40 overflow-auto font-mono text-xs whitespace-pre-wrap">
              {item.output}
            </pre>
          ) : null}
          {item.diffs.map((diff, index) => (
            <pre
              key={index}
              className="mt-1 max-h-40 overflow-auto font-mono text-xs whitespace-pre-wrap"
            >
              {`${diff.path}\n- ${diff.oldText ?? '(new file)'}\n+ ${diff.newText}`}
            </pre>
          ))}
          {item.terminalOutput ? (
            <pre
              className="mt-1 max-h-40 overflow-auto rounded-kz bg-bg p-2 font-mono text-xs whitespace-pre-wrap"
              data-testid="terminal-output"
            >
              {item.terminalOutput}
            </pre>
          ) : null}
        </div>
      );
    case 'plan':
      return (
        <ul className="text-sm" data-testid="plan">
          {item.entries.map((entry, index) => (
            <li key={index}>
              {entry.status === 'completed' ? '✓' : entry.status === 'in-progress' ? '…' : '○'}{' '}
              {entry.content}
            </li>
          ))}
        </ul>
      );
    case 'approval-request':
      return <ApprovalCard item={item} />;
    case 'notice':
      return (
        <div
          role={item.level === 'error' ? 'alert' : 'status'}
          data-testid="notice"
          className={
            item.level === 'error'
              ? 'text-danger'
              : item.level === 'warning'
                ? 'text-warning'
                : 'text-muted'
          }
        >
          {item.message}
        </div>
      );
  }
}

function ApprovalCard({ item }: { item: Extract<Item, { type: 'approval-request' }> }) {
  const api = useApi();
  const run = useKozmo((s) => s.run);
  return (
    <div
      className="rounded-kz border border-accent px-3 py-2"
      data-testid="approval"
      data-state={item.state}
    >
      <div className="font-medium">{item.title}</div>
      {item.state === 'pending' ? (
        <div className="mt-2 flex gap-2">
          {item.options.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() =>
                void run(() =>
                  api.invoke('approvals.respond', {
                    approvalId: item.approvalId,
                    optionId: option.id,
                  }),
                )
              }
              className={`rounded-kz px-2 py-1 text-sm ${option.kind.startsWith('allow') ? 'bg-accent text-accent-text' : 'border border-line'}`}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : (
        <div className="text-sm text-muted">
          {item.state === 'answered'
            ? `Answered: ${item.options.find((o) => o.id === item.chosenOptionId)?.label ?? item.chosenOptionId ?? ''}`
            : 'Withdrawn'}
        </div>
      )}
    </div>
  );
}
