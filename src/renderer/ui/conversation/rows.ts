import type { Item, ItemType } from '../../../shared/model';
import type { VirtualRow } from '../../lib/virtual/chatVirtualizer';

export type TranscriptRow =
  | (VirtualRow & { kind: 'load-earlier' })
  | (VirtualRow & { kind: 'item'; itemId: string; type: ItemType; author: boolean })
  | (VirtualRow & { kind: 'tools'; itemIds: string[]; author: boolean })
  | (VirtualRow & { kind: 'footer' });

/**
 * Turns the item list into display rows: consecutive tool calls of one turn become one group,
 * and the bot's name is shown above the first thing it says after the person speaks.
 *
 * Depends only on ids, types and turns, which never change for an item, so it runs when items
 * are added, not while text streams.
 */
export function deriveRows(
  itemIds: readonly string[],
  items: Readonly<Record<string, Item>>,
  hasMore: boolean,
): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  if (hasMore) rows.push({ key: 'load-earlier', kind: 'load-earlier' });
  let afterUser = true;
  let group: { itemIds: string[]; turnId: string; row: TranscriptRow & { kind: 'tools' } } | null =
    null;
  for (const id of itemIds) {
    const item = items[id];
    if (!item) continue;
    if (item.type === 'tool-call') {
      if (group && group.turnId === item.turnId) {
        group.itemIds.push(id);
        continue;
      }
      const row: TranscriptRow & { kind: 'tools' } = {
        key: `g:${id}`,
        kind: 'tools',
        itemIds: [id],
        author: afterUser,
      };
      group = { itemIds: row.itemIds, turnId: item.turnId, row };
      rows.push(row);
      afterUser = false;
      continue;
    }
    group = null;
    if (item.type === 'user-message') {
      rows.push({ key: id, kind: 'item', itemId: id, type: item.type, author: false });
      afterUser = true;
      continue;
    }
    const quiet = item.type === 'notice' && item.level === 'info';
    rows.push({ key: id, kind: 'item', itemId: id, type: item.type, author: afterUser && !quiet });
    if (!quiet) afterUser = false;
  }
  rows.push({ key: 'footer', kind: 'footer' });
  return rows;
}

const AUTHOR = 32;

/** A first guess of a row's height, refined by measurement. */
export function estimateRow(row: TranscriptRow, items: Readonly<Record<string, Item>>): number {
  switch (row.kind) {
    case 'load-earlier':
      return 56;
    case 'footer':
      return 40;
    case 'tools':
      return (row.author ? AUTHOR : 0) + 44;
    case 'item': {
      const item = items[row.itemId];
      const author = row.author ? AUTHOR : 0;
      if (!item) return 40;
      switch (item.type) {
        case 'user-message':
          return 56 + Math.ceil(item.text.length / 72) * 22;
        case 'bot-message': {
          const fences = (item.text.match(/```/g)?.length ?? 0) / 2;
          const lines = item.text.split('\n').length;
          return author + 20 + Math.ceil(item.text.length / 92) * 23 + lines * 4 + fences * 64;
        }
        case 'thought':
          return author + 40;
        case 'plan':
          return author + 76 + item.entries.length * 28;
        case 'approval-request':
          return author + (item.state === 'pending' ? 148 : 48);
        case 'notice':
          return author + (item.level === 'info' ? 36 : 64);
        default:
          return author + 40;
      }
    }
  }
}

function sameRow(a: TranscriptRow, b: TranscriptRow): boolean {
  if (a.kind !== b.kind || a.key !== b.key) return false;
  if (a.kind === 'item' && b.kind === 'item') return a.author === b.author && a.itemId === b.itemId;
  if (a.kind === 'tools' && b.kind === 'tools')
    return (
      a.author === b.author &&
      a.itemIds.length === b.itemIds.length &&
      a.itemIds.every((id, i) => id === b.itemIds[i])
    );
  return true;
}

/**
 * Keeps the previous row objects where nothing changed, so rows already on screen do not
 * render again when earlier messages load or a new one arrives.
 */
export function reuseRows(
  previous: readonly TranscriptRow[],
  next: TranscriptRow[],
): TranscriptRow[] {
  if (previous.length === 0) return next;
  const byKey = new Map(previous.map((row) => [row.key, row]));
  return next.map((row) => {
    const old = byKey.get(row.key);
    return old && sameRow(old, row) ? old : row;
  });
}
