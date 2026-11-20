import {
  ArrowRightLeft,
  Brain,
  ChevronRight,
  CircleAlert,
  FilePen,
  FileText,
  Globe,
  Search,
  SquareTerminal,
  ToggleLeft,
  Trash2,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { memo, useState, type ReactNode } from 'react';
import type { ToolCallItem, ToolKind } from '../../../shared/model';
import { cleanLabel, stripAnsi } from '../../lib/ansi';
import { cx, plural } from '../../lib/format';
import { useKozmo } from '../../store/store';
import { Spinner } from '../primitives/Button';
import { DiffStat, DiffView, quickDiffStat } from './DiffView';

export const toolIcons: Record<ToolKind, LucideIcon> = {
  read: FileText,
  edit: FilePen,
  delete: Trash2,
  move: ArrowRightLeft,
  search: Search,
  execute: SquareTerminal,
  think: Brain,
  fetch: Globe,
  'switch-mode': ToggleLeft,
  other: Wrench,
};

const verbs: Record<ToolKind, [one: string, many: string]> = {
  read: ['read a file', 'read {n} files'],
  edit: ['edited a file', 'edited {n} files'],
  delete: ['deleted a file', 'deleted {n} files'],
  move: ['moved a file', 'moved {n} files'],
  search: ['searched once', 'searched {n} times'],
  execute: ['ran a command', 'ran {n} commands'],
  think: ['thought it through', 'thought {n} times'],
  fetch: ['fetched a page', 'fetched {n} pages'],
  'switch-mode': ['changed mode', 'changed mode {n} times'],
  other: ['used a tool', 'used {n} tools'],
};

function summarise(kinds: ToolKind[]): string {
  const counts = new Map<ToolKind, number>();
  for (const kind of kinds) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  const parts = [...counts.entries()].map(([kind, n]) => {
    const [one, many] = verbs[kind];
    return n === 1 ? one : many.replace('{n}', String(n));
  });
  const text = parts.length > 3 ? `${parts.slice(0, 3).join(', ')} and more` : parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A run of tool calls. One call shows as its own row; several fold into one summary line that
 * names what is happening now and opens to show each call.
 */
export const ToolGroup = memo(function ToolGroup({
  conversationId,
  itemIds,
}: {
  conversationId: string;
  itemIds: readonly string[];
}) {
  const [open, setOpen] = useState(false);
  // A compact signature: kinds and statuses, so the summary re-renders only when they change.
  const signature = useKozmo((s) => {
    const items = s.transcripts[conversationId]?.items;
    if (!items) return '';
    return itemIds
      .map((id) => {
        const item = items[id];
        return item?.type === 'tool-call' ? `${item.kind}:${item.status}` : '';
      })
      .join('|');
  });
  const currentTitle = useKozmo((s) => {
    const items = s.transcripts[conversationId]?.items;
    if (!items) return null;
    for (let i = itemIds.length - 1; i >= 0; i--) {
      const item = items[itemIds[i] ?? ''];
      if (item?.type === 'tool-call' && (item.status === 'running' || item.status === 'pending'))
        return cleanLabel(item.title);
    }
    return null;
  });

  const first = itemIds[0];
  if (itemIds.length === 1 && first)
    return <ToolRow conversationId={conversationId} itemId={first} />;

  const entries = signature.split('|').map((part) => part.split(':') as [ToolKind, string]);
  const failed = entries.filter(([, status]) => status === 'failed').length;
  const running = currentTitle !== null;
  const summary = summarise(entries.map(([kind]) => kind));
  const icons = [...new Set(entries.map(([kind]) => kind))].slice(0, 4);

  return (
    <div data-testid="tool-group" data-open={open}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="group/row flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm text-fg-2 hover:bg-hover hover:text-fg"
      >
        <span className="flex -space-x-1">
          {icons.map((kind) => {
            const Icon = toolIcons[kind];
            return (
              <span
                key={kind}
                className="flex size-5 items-center justify-center rounded-full border border-line bg-surface"
              >
                <Icon size={11} aria-hidden />
              </span>
            );
          })}
        </span>
        <span className="min-w-0 flex-1 truncate">
          {running ? (
            <>
              <span className="text-fg">{currentTitle}</span>
              <span className="text-fg-3"> · {plural(itemIds.length, 'step')}</span>
            </>
          ) : (
            summary
          )}
        </span>
        {failed > 0 ? (
          <span className="flex items-center gap-1 text-xs text-danger">
            <CircleAlert size={13} aria-hidden />
            {failed} failed
          </span>
        ) : null}
        {running ? <Spinner size={13} className="text-accent-text" /> : null}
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
        <div className="mt-0.5 ml-[18px] flex flex-col border-l border-line pl-2">
          {itemIds.map((id) => (
            <ToolRow key={id} conversationId={conversationId} itemId={id} />
          ))}
        </div>
      ) : null}
    </div>
  );
});

/** One tool call: a compact line that expands into its details. */
export const ToolRow = memo(function ToolRow({
  conversationId,
  itemId,
}: {
  conversationId: string;
  itemId: string;
}) {
  const item = useKozmo((s) => s.transcripts[conversationId]?.items[itemId]);
  const [open, setOpen] = useState(false);
  if (item?.type !== 'tool-call') return null;
  const Icon = toolIcons[item.kind];
  const title = cleanLabel(item.title);
  const hasDetails =
    item.input !== null ||
    item.output !== null ||
    item.terminalOutput !== null ||
    item.diffs.length > 0 ||
    item.locations.length > 0;
  const stat = item.diffs.length > 0 ? quickDiffStat(item.diffs) : null;
  const statusLabel =
    item.status === 'failed'
      ? 'Failed'
      : item.status === 'running'
        ? 'Running'
        : item.status === 'pending'
          ? 'Waiting'
          : 'Done';
  return (
    <div data-testid="tool-call" data-kind={item.kind} data-status={item.status}>
      <button
        type="button"
        aria-expanded={hasDetails ? open : undefined}
        disabled={!hasDetails}
        onClick={() => setOpen(!open)}
        className={cx(
          'group/row flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm disabled:cursor-default',
          hasDetails && 'hover:bg-hover',
          item.status === 'failed' ? 'text-danger' : 'text-fg-2',
        )}
      >
        <span
          className={cx(
            'flex size-5 shrink-0 items-center justify-center rounded-full border',
            item.status === 'failed' ? 'border-danger/40 bg-danger-soft' : 'border-line bg-surface',
          )}
        >
          <Icon size={11} aria-hidden />
        </span>
        <span
          className={cx(
            'min-w-0 flex-1 truncate',
            item.status === 'running' || item.status === 'pending' ? 'text-fg' : '',
          )}
          title={title}
        >
          {title || 'Tool'}
        </span>
        {stat ? <DiffStat added={stat.added} removed={stat.removed} /> : null}
        <span className="sr-only">{statusLabel}</span>
        {item.status === 'running' ? (
          <Spinner size={13} className="text-accent-text" />
        ) : item.status === 'pending' ? (
          <span className="size-1.5 rounded-full bg-fg-3" aria-hidden />
        ) : item.status === 'failed' ? (
          <CircleAlert size={13} aria-hidden />
        ) : null}
        {hasDetails ? (
          <ChevronRight
            size={14}
            aria-hidden
            className={cx(
              'shrink-0 text-fg-3 opacity-0 transition-[opacity,transform] duration-(--dur-fast) group-hover/row:opacity-100 group-focus-visible/row:opacity-100',
              open && 'rotate-90 opacity-100',
            )}
          />
        ) : null}
      </button>
      {open ? <ToolDetails item={item} /> : null}
    </div>
  );
});

function ToolDetails({ item }: { item: ToolCallItem }) {
  const sections: ReactNode[] = [];
  if (item.input && item.kind === 'execute') {
    sections.push(
      <pre
        key="in"
        className="code-kz selectable overflow-x-auto rounded-md bg-code px-3 py-2 text-fg"
      >
        <span className="text-fg-3 select-none">$ </span>
        {item.input}
      </pre>,
    );
  } else if (item.input && item.diffs.length === 0) {
    sections.push(
      <div key="in" className="font-mono text-xs break-all text-fg-2 selectable">
        {item.input}
      </div>,
    );
  }
  if (item.locations.length > 0 && item.diffs.length === 0) {
    sections.push(
      <ul key="loc" className="flex flex-col gap-0.5 font-mono text-xs text-fg-2">
        {item.locations.slice(0, 20).map((location, i) => (
          <li key={i} className="truncate">
            {location.path}
            {location.line !== null ? <span className="text-fg-3">:{location.line}</span> : null}
          </li>
        ))}
      </ul>,
    );
  }
  for (const [i, diff] of item.diffs.entries())
    sections.push(<DiffView key={`d${i}`} diff={diff} />);
  if (item.terminalOutput) {
    sections.push(
      <pre
        key="term"
        data-testid="terminal-output"
        className="code-kz selectable max-h-[320px] overflow-auto rounded-md border border-line bg-code px-3 py-2 text-fg"
      >
        {stripAnsi(item.terminalOutput)}
      </pre>,
    );
  }
  if (item.output) {
    sections.push(
      <pre
        key="out"
        className={cx(
          'code-kz selectable max-h-[320px] overflow-auto rounded-md border px-3 py-2 whitespace-pre-wrap',
          item.status === 'failed'
            ? 'border-danger/30 bg-danger-soft text-fg'
            : 'border-line bg-code text-fg-2',
        )}
      >
        {stripAnsi(item.output)}
      </pre>,
    );
  }
  if (item.truncated) {
    sections.push(
      <p key="trunc" className="text-2xs text-fg-3">
        The output was too long to keep here in full. The bot’s computer has all of it.
      </p>,
    );
  }
  return <div className="anim-fade-in mt-1 mb-2 ml-9 flex flex-col gap-2">{sections}</div>;
}
