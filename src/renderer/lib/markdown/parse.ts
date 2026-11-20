/**
 * Incremental Markdown parsing for streaming messages.
 *
 * A message only grows while it streams. Top-level blocks that are followed by at least two
 * other blocks cannot change any more, so they are kept (same token objects, so their React
 * components skip rendering) and only the tail is parsed again when text arrives.
 */
import { Lexer, type Token } from 'marked';
import { stripAnsi } from '../ansi';

export interface ParsedMarkdown {
  text: string;
  /** Finished blocks. The array grows; its token objects never change. */
  stable: Token[];
  stableLength: number;
  /** Blocks that may still change. */
  tail: Token[];
}

const options = { gfm: true, breaks: false } as const;
const MAX_ENTRIES = 800;
const cache = new Map<string, ParsedMarkdown>();

function normalise(text: string): string {
  const lines = text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
  // Escape sequences and control characters are never meant to be read in prose.
  return unprintable.test(lines) ? stripAnsi(lines) : lines;
}

// eslint-disable-next-line no-control-regex -- matching control characters is the point.
const unprintable = /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;

function lex(source: string): Token[] {
  return Lexer.lex(source, options);
}

/** Parses `text`, reusing the previous parse of the same key when the text only grew. */
export function parseMarkdown(key: string, rawText: string): ParsedMarkdown {
  const text = normalise(rawText);
  const previous = cache.get(key);
  if (previous && previous.text === text) {
    // Refresh recency.
    cache.delete(key);
    cache.set(key, previous);
    return previous;
  }

  let stable: Token[] = [];
  let stableLength = 0;
  if (previous && text.startsWith(previous.text)) {
    stable = previous.stable;
    stableLength = previous.stableLength;
  }

  const tail = lex(text.slice(stableLength));
  // Keep the last two non-space blocks open: appended text can extend a list or a paragraph.
  let open = 0;
  let cut = 0;
  for (let i = tail.length - 1; i >= 0; i--) {
    if (tail[i]?.type !== 'space') open++;
    if (open === 2) {
      cut = i;
      break;
    }
  }
  let promoted = 0;
  for (let i = 0; i < cut; i++) promoted += tail[i]?.raw.length ?? 0;
  const consistent =
    text.slice(stableLength, stableLength + promoted) ===
    tail
      .slice(0, cut)
      .map((t) => t.raw)
      .join('');

  const result: ParsedMarkdown =
    cut > 0 && consistent
      ? {
          text,
          stable: stable.concat(tail.slice(0, cut)),
          stableLength: stableLength + promoted,
          tail: tail.slice(cut),
        }
      : { text, stable, stableLength, tail };

  cache.delete(key);
  cache.set(key, result);
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return result;
}

/** Plain text of inline tokens, for previews and accessible names. */
export function plainText(markdown: string, max = 160): string {
  const flat = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`~[\]()!|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
