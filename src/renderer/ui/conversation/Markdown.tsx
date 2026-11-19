import { Check, Copy } from 'lucide-react';
import type { Token, Tokens } from 'marked';
import { Fragment, memo, useState, type ReactNode } from 'react';
import { copyText } from '../../lib/clipboard';
import { languageForFence, type Line } from '../../lib/highlight/protocol';
import { useHighlight } from '../../lib/highlight/client';
import { parseMarkdown } from '../../lib/markdown/parse';
import { useActions } from '../actions';
import { IconButton } from '../primitives/Button';

/**
 * Bot prose as Markdown. Untrusted: it is rendered as React elements from parsed tokens, never
 * as HTML, and raw HTML in the text is shown as text. Links open in the system browser through
 * the core's scheme check.
 */
export const Markdown = memo(function Markdown({
  id,
  text,
  streaming = false,
}: {
  /** Cache key for incremental parsing (the item id). */
  id: string;
  text: string;
  streaming?: boolean;
}) {
  const parsed = parseMarkdown(id, text);
  const stableCount = parsed.stable.length;
  return (
    <div className={`prose-kz${streaming ? ' kz-streaming' : ''}`}>
      {parsed.stable.map((token, index) => (
        <Block key={index} token={token} />
      ))}
      {parsed.tail.map((token, index) => (
        <Block
          key={stableCount + index}
          token={token}
          streaming={streaming && index === parsed.tail.length - 1}
        />
      ))}
    </div>
  );
});

const Block = memo(
  function Block({ token, streaming = false }: { token: Token; streaming?: boolean }) {
    return <>{renderBlock(token, streaming)}</>;
  },
  (a, b) => a.token === b.token && a.streaming === b.streaming,
);

function renderBlock(token: Token, streaming: boolean): ReactNode {
  switch (token.type) {
    case 'space':
    case 'def':
      return null;
    case 'heading': {
      const t = token as Tokens.Heading;
      const Tag = `h${Math.min(6, Math.max(1, t.depth))}` as 'h1';
      return <Tag>{inline(t.tokens)}</Tag>;
    }
    case 'paragraph': {
      const t = token as Tokens.Paragraph;
      return <p className={streaming ? 'kz-caret' : undefined}>{inline(t.tokens)}</p>;
    }
    case 'text': {
      const t = token as Tokens.Text;
      return <p>{t.tokens ? inline(t.tokens) : t.text}</p>;
    }
    case 'code': {
      const t = token as Tokens.Code;
      return <CodeBlock code={t.text} info={t.lang} streaming={streaming} />;
    }
    case 'blockquote': {
      const t = token as Tokens.Blockquote;
      return (
        <blockquote>
          {t.tokens.map((child, i) => (
            <Fragment key={i}>{renderBlock(child, false)}</Fragment>
          ))}
        </blockquote>
      );
    }
    case 'list': {
      const t = token as Tokens.List;
      const items = t.items.map((item, i) => <ListItem key={i} item={item} loose={t.loose} />);
      return t.ordered ? (
        <ol start={typeof t.start === 'number' && t.start !== 1 ? t.start : undefined}>{items}</ol>
      ) : (
        <ul>{items}</ul>
      );
    }
    case 'table': {
      const t = token as Tokens.Table;
      return (
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                {t.header.map((cell, i) => (
                  <th key={i} style={{ textAlign: t.align[i] ?? undefined }}>
                    {inline(cell.tokens)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {t.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, i) => (
                    <td key={i} style={{ textAlign: t.align[i] ?? undefined }}>
                      {inline(cell.tokens)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case 'hr':
      return <hr />;
    case 'html':
      return <p>{(token as Tokens.HTML).text}</p>;
    default:
      return 'raw' in token ? <p>{token.raw}</p> : null;
  }
}

function ListItem({ item, loose }: { item: Tokens.ListItem; loose: boolean }) {
  const children = item.tokens.map((child, i) => {
    if (!loose && child.type === 'text') {
      const t = child as Tokens.Text;
      return <Fragment key={i}>{t.tokens ? inline(t.tokens) : t.text}</Fragment>;
    }
    if (child.type === 'checkbox') return null;
    return <Fragment key={i}>{renderBlock(child, false)}</Fragment>;
  });
  if (item.task) {
    return (
      <li className="task">
        <span className="inline-flex items-start gap-2">
          <span
            aria-label={item.checked ? 'Done' : 'Not done'}
            role="img"
            className={`mt-[5px] inline-flex size-3.5 shrink-0 items-center justify-center rounded-xs border ${item.checked ? 'border-accent bg-accent text-white' : 'border-line-strong'}`}
          >
            {item.checked ? <Check size={10} strokeWidth={3} aria-hidden /> : null}
          </span>
          <span>{children}</span>
        </span>
      </li>
    );
  }
  return <li>{children}</li>;
}

function inline(tokens: Token[] | undefined): ReactNode {
  if (!tokens) return null;
  return tokens.map((token, i) => <Fragment key={i}>{renderInline(token)}</Fragment>);
}

function renderInline(token: Token): ReactNode {
  switch (token.type) {
    case 'text': {
      const t = token as Tokens.Text;
      return t.tokens ? inline(t.tokens) : t.text;
    }
    case 'escape':
      return (token as Tokens.Escape).text;
    case 'strong':
      return <strong>{inline((token as Tokens.Strong).tokens)}</strong>;
    case 'em':
      return <em>{inline((token as Tokens.Em).tokens)}</em>;
    case 'del':
      return <del>{inline((token as Tokens.Del).tokens)}</del>;
    case 'codespan':
      return <code>{(token as Tokens.Codespan).text}</code>;
    case 'br':
      return <br />;
    case 'link': {
      const t = token as Tokens.Link;
      return <ExternalLink href={t.href}>{inline(t.tokens)}</ExternalLink>;
    }
    case 'image': {
      const t = token as Tokens.Image;
      // Remote images are not loaded; the link is offered instead.
      return <ExternalLink href={t.href}>{t.text ? `Image: ${t.text}` : 'Image'}</ExternalLink>;
    }
    case 'html':
      return (token as Tokens.HTML).text;
    default:
      return 'raw' in token ? token.raw : null;
  }
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  const actions = useActions();
  const safe = /^(https?:|mailto:)/i.test(href);
  if (!safe) return <span title={href}>{children}</span>;
  return (
    <a
      href={href}
      title={href}
      onClick={(event) => {
        event.preventDefault();
        actions.openExternal(href);
      }}
    >
      {children}
    </a>
  );
}

/** A fenced code block: language, copy, and highlighting from the worker. */
export function CodeBlock({
  code,
  info,
  streaming = false,
  language: forcedLanguage,
  maxHeight,
}: {
  code: string;
  info?: string | undefined;
  streaming?: boolean;
  language?: string | null;
  maxHeight?: number;
}) {
  const language = forcedLanguage !== undefined ? forcedLanguage : languageForFence(info);
  const lines = useHighlight(code, language, !streaming);
  const label = (info ?? '').trim().split(/\s+/)[0] || 'text';
  return (
    <div className="group/code overflow-hidden rounded-lg border border-line bg-code">
      <div className="flex h-8 items-center justify-between border-b border-line pr-1 pl-3">
        <span className="font-mono text-2xs text-fg-3">{label}</span>
        <CopyButton text={code} label="Copy code" />
      </div>
      <pre
        className="code-kz selectable overflow-x-auto px-3 py-2.5"
        style={maxHeight ? { maxHeight, overflowY: 'auto' } : undefined}
      >
        <code>{lines ? <HighlightedLines lines={lines} /> : code}</code>
      </pre>
    </div>
  );
}

export function HighlightedLines({ lines }: { lines: readonly Line[] }) {
  return (
    <>
      {lines.map((line, i) => (
        <Fragment key={i}>
          {line.map(([className, text], j) =>
            className ? (
              <span key={j} className={className}>
                {text}
              </span>
            ) : (
              <Fragment key={j}>{text}</Fragment>
            ),
          )}
          {i < lines.length - 1 ? '\n' : null}
        </Fragment>
      ))}
    </>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      label={copied ? 'Copied' : label}
      size="xs"
      onClick={() => {
        void copyText(text).then((ok) => {
          setCopied(ok);
          if (ok) setTimeout(() => setCopied(false), 1400);
        });
      }}
    >
      {copied ? (
        <Check size={13} className="text-success" aria-hidden />
      ) : (
        <Copy size={13} aria-hidden />
      )}
    </IconButton>
  );
}
