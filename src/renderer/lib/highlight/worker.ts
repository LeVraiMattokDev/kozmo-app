/**
 * Syntax highlighting and diffs, off the main thread. Results are plain data (lines of
 * segments), never HTML: the interface renders them as text with class names.
 */
import { diffLines } from 'diff';
import type { Element, ElementContent, Root } from 'hast';
import { common, createLowlight } from 'lowlight';
import type { DiffRow, Line, Segment, WorkerRequest, WorkerResponse } from './protocol';

const lowlight = createLowlight(common);
const MAX_HIGHLIGHT = 200_000;

function classOf(element: Element): string | null {
  const names = element.properties['className'];
  if (!Array.isArray(names)) return null;
  for (const name of names) {
    if (typeof name === 'string' && name.startsWith('hljs-')) return `hl-${name.slice(5)}`;
  }
  return null;
}

function toLines(root: Root): Line[] {
  const lines: Segment[][] = [[]];
  const visit = (nodes: ElementContent[], className: string | null): void => {
    for (const node of nodes) {
      if (node.type === 'text') {
        const parts = node.value.split('\n');
        parts.forEach((part, index) => {
          if (index > 0) lines.push([]);
          if (part) lines[lines.length - 1]?.push([className, part]);
        });
      } else if (node.type === 'element') {
        visit(node.children, classOf(node) ?? className);
      }
    }
  };
  visit(root.children as ElementContent[], null);
  return lines;
}

function plainLines(code: string): Line[] {
  return code.split('\n').map((line) => (line ? [[null, line] as Segment] : []));
}

function highlight(code: string, language: string | null): Line[] {
  if (!language || code.length > MAX_HIGHLIGHT || !lowlight.registered(language))
    return plainLines(code);
  try {
    return toLines(lowlight.highlight(language, code));
  } catch {
    return plainLines(code);
  }
}

function diff(
  oldText: string,
  newText: string,
  language: string | null,
  context: number,
): { rows: DiffRow[]; added: number; removed: number } {
  const oldLines = highlight(oldText, language);
  const newLines = highlight(newText, language);
  const changes = diffLines(oldText, newText);
  const all: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let added = 0;
  let removed = 0;
  for (const change of changes) {
    const count = change.count;
    for (let i = 0; i < count; i++) {
      if (change.added) {
        all.push({
          kind: 'add',
          oldLine: null,
          newLine: newNo + 1,
          segments: newLines[newNo] ?? [],
        });
        newNo++;
        added++;
      } else if (change.removed) {
        all.push({
          kind: 'del',
          oldLine: oldNo + 1,
          newLine: null,
          segments: oldLines[oldNo] ?? [],
        });
        oldNo++;
        removed++;
      } else {
        all.push({
          kind: 'context',
          oldLine: oldNo + 1,
          newLine: newNo + 1,
          segments: newLines[newNo] ?? [],
        });
        oldNo++;
        newNo++;
      }
    }
  }
  // Collapse long unchanged runs, keeping `context` lines around each change.
  const keep = new Array<boolean>(all.length).fill(false);
  all.forEach((row, index) => {
    if (row.kind === 'context') return;
    for (let j = Math.max(0, index - context); j <= Math.min(all.length - 1, index + context); j++)
      keep[j] = true;
  });
  const rows: DiffRow[] = [];
  let hidden = 0;
  all.forEach((row, index) => {
    if (keep[index]) {
      if (hidden > 0) {
        rows.push({ kind: 'gap', oldLine: null, newLine: null, segments: [], hidden });
        hidden = 0;
      }
      rows.push(row);
    } else {
      hidden++;
    }
  });
  if (hidden > 0) rows.push({ kind: 'gap', oldLine: null, newLine: null, segments: [], hidden });
  return { rows, added, removed };
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: WorkerResponse) => void;
};

scope.onmessage = (event) => {
  const request = event.data;
  let response: WorkerResponse;
  try {
    response =
      request.kind === 'highlight'
        ? { id: request.id, kind: 'highlight', lines: highlight(request.code, request.language) }
        : {
            id: request.id,
            kind: 'diff',
            result: diff(request.oldText, request.newText, request.language, request.context),
          };
  } catch {
    response = { id: request.id, kind: 'error' };
  }
  scope.postMessage(response);
};
