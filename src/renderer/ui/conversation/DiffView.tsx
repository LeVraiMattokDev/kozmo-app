import { FilePlus2, FileText } from 'lucide-react';
import { Fragment } from 'react';
import type { Diff } from '../../../shared/model';
import { cleanLabel } from '../../lib/ansi';
import { useDiff } from '../../lib/highlight/client';
import { languageForPath } from '../../lib/highlight/protocol';
import { cx } from '../../lib/format';
import { Pill, Skeleton } from '../primitives/States';

/** A unified diff of one file, computed and highlighted in the worker. */
export function DiffView({ diff }: { diff: Diff }) {
  const language = languageForPath(diff.path);
  const result = useDiff(diff.oldText ?? '', diff.newText, language);
  const isNew = diff.oldText === null;
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-code">
      <div className="flex h-8 items-center gap-2 border-b border-line px-3">
        {isNew ? (
          <FilePlus2 size={13} className="shrink-0 text-success" aria-hidden />
        ) : (
          <FileText size={13} className="shrink-0 text-fg-3" aria-hidden />
        )}
        <span
          className="min-w-0 flex-1 truncate font-mono text-xs text-fg-2"
          title={cleanLabel(diff.path)}
        >
          {cleanLabel(diff.path)}
        </span>
        {isNew ? <Pill tone="success">New file</Pill> : null}
        {result ? <DiffStat added={result.added} removed={result.removed} /> : null}
      </div>
      <div className="code-kz selectable max-h-[420px] overflow-auto py-1">
        {result ? (
          <table className="w-full border-collapse">
            <tbody>
              {result.rows.map((row, i) =>
                row.kind === 'gap' ? (
                  <tr key={i}>
                    <td colSpan={3} className="bg-sunken px-3 py-0.5 text-2xs text-fg-3">
                      {row.hidden} unchanged {row.hidden === 1 ? 'line' : 'lines'}
                    </td>
                  </tr>
                ) : (
                  <tr
                    key={i}
                    className={cx(
                      row.kind === 'add' && 'bg-(--diff-add)',
                      row.kind === 'del' && 'bg-(--diff-del)',
                    )}
                  >
                    <td className="w-10 pr-2 pl-3 text-right align-top text-fg-3 tnum select-none">
                      {row.oldLine ?? ''}
                    </td>
                    <td className="w-10 pr-2 text-right align-top text-fg-3 tnum select-none">
                      {row.newLine ?? ''}
                    </td>
                    <td className="pr-4 align-top whitespace-pre">
                      <span
                        aria-hidden
                        className={cx(
                          'mr-2 inline-block w-2 select-none',
                          row.kind === 'add' && 'text-(--diff-add-strong)',
                          row.kind === 'del' && 'text-(--diff-del-strong)',
                        )}
                      >
                        {row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '}
                      </span>
                      <span className="sr-only">
                        {row.kind === 'add' ? 'Added: ' : row.kind === 'del' ? 'Removed: ' : ''}
                      </span>
                      {row.segments.map(([className, text], j) =>
                        className ? (
                          <span key={j} className={className}>
                            {text}
                          </span>
                        ) : (
                          <Fragment key={j}>{text}</Fragment>
                        ),
                      )}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        ) : (
          <div
            className="flex flex-col gap-2 px-3 py-2"
            aria-label="Preparing the diff"
            role="status"
          >
            <Skeleton className="h-3 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        )}
        {diff.truncated ? (
          <div className="px-3 py-1.5 text-2xs text-fg-3">
            The change was too long to keep in full; the start is shown.
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function DiffStat({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 font-mono text-2xs tnum">
      <span className="text-(--diff-add-strong)">+{added}</span>
      <span className="text-(--diff-del-strong)">−{removed}</span>
    </span>
  );
}

/** The lines of a text, where a final newline ends the last line rather than starting one. */
function lines(text: string): string[] {
  if (text === '') return [];
  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
}

/** Lines added and removed, counted cheaply on the main thread for the collapsed row. */
export function quickDiffStat(diffs: readonly Diff[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const diff of diffs) {
    const oldLines = diff.oldText === null ? [] : lines(diff.oldText);
    const newLines = lines(diff.newText);
    const before = new Map<string, number>();
    for (const line of oldLines) before.set(line, (before.get(line) ?? 0) + 1);
    for (const line of newLines) {
      const count = before.get(line) ?? 0;
      if (count > 0) before.set(line, count - 1);
      else added++;
    }
    for (const count of before.values()) removed += count;
  }
  return { added, removed };
}
