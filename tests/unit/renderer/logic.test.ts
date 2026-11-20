import { describe, expect, it } from 'vitest';
import type { Item } from '../../../src/shared/model';
import { errorAction, errorMessage, errorTitle } from '../../../src/renderer/lib/errors';
import { formatBytes, formatCount, possessive } from '../../../src/renderer/lib/format';
import { languageForFence, languageForPath } from '../../../src/renderer/lib/highlight/protocol';
import { parseMarkdown } from '../../../src/renderer/lib/markdown/parse';
import { comboKeys } from '../../../src/renderer/lib/shortcuts';
import { stripAnsi } from '../../../src/renderer/lib/ansi';
import { deriveRows, reuseRows } from '../../../src/renderer/ui/conversation/rows';
import { fuzzyScore } from '../../../src/renderer/ui/palette/CommandPalette';
import { splitCommandLine } from '../../../src/renderer/ui/bots/BotEditor';
import { errorCodes } from '../../../src/shared/errors';

describe('incremental Markdown', () => {
  it('keeps finished blocks while text streams, and agrees with a full parse', () => {
    const key = `stream-${Math.random()}`;
    const full =
      '# Title\n\nFirst paragraph.\n\n- one\n- two\n\n```ts\nconst a = 1;\n```\n\nLast words here.';
    let previousStable: unknown[] = [];
    for (let i = 1; i <= full.length; i++) {
      const parsed = parseMarkdown(key, full.slice(0, i));
      // Stable blocks are only ever added to, never replaced.
      for (let j = 0; j < previousStable.length; j++)
        expect(parsed.stable[j]).toBe(previousStable[j]);
      previousStable = parsed.stable;
    }
    const streamed = parseMarkdown(key, full);
    const once = parseMarkdown(`once-${Math.random()}`, full);
    const types = (p: typeof once) => [...p.stable, ...p.tail].map((t) => t.type);
    expect(types(streamed)).toEqual(types(once));
    expect(streamed.stable.length).toBeGreaterThan(2);
  });
});

describe('rows', () => {
  const base = { conversationId: 'c', createdAt: 0 };
  const items: Record<string, Item> = {
    u: { ...base, id: 'u', seq: 0, turnId: 't', type: 'user-message', text: 'hi', author: null },
    a: {
      ...base,
      id: 'a',
      seq: 1,
      turnId: 't',
      type: 'tool-call',
      toolCallId: '1',
      kind: 'read',
      title: 'Read',
      status: 'completed',
      input: null,
      output: null,
      diffs: [],
      terminalOutput: null,
      locations: [],
      truncated: false,
    },
    b: {
      ...base,
      id: 'b',
      seq: 2,
      turnId: 't',
      type: 'tool-call',
      toolCallId: '2',
      kind: 'execute',
      title: 'Run',
      status: 'completed',
      input: null,
      output: null,
      diffs: [],
      terminalOutput: null,
      locations: [],
      truncated: false,
    },
    m: { ...base, id: 'm', seq: 3, turnId: 't', type: 'bot-message', text: 'Done' },
  };
  it('groups consecutive tool calls of a turn and shows the author once per reply', () => {
    const rows = deriveRows(['u', 'a', 'b', 'm'], items, true);
    expect(rows.map((r) => r.kind)).toEqual(['load-earlier', 'item', 'tools', 'item', 'footer']);
    const tools = rows[2];
    expect(tools?.kind === 'tools' ? tools.itemIds : []).toEqual(['a', 'b']);
    expect(tools?.kind === 'tools' ? tools.author : null).toBe(true);
    const reply = rows[3];
    expect(reply?.kind === 'item' ? reply.author : null).toBe(false);
  });

  it('keeps unchanged rows as the same objects when the list grows', () => {
    const before = deriveRows(['u', 'a'], items, false);
    const after = reuseRows(before, deriveRows(['u', 'a', 'b', 'm'], items, false));
    expect(after[0]).toBe(before[0]);
    // The tool group gained a call, so it is a new row.
    expect(after[1]).not.toBe(before[1]);
  });
});

describe('helpers', () => {
  it('formats numbers, names and keys', () => {
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatCount(38_400)).toBe('38k');
    expect(possessive('Ada')).toBe('Ada’s');
    expect(possessive('Linus')).toBe('Linus’');
    expect(comboKeys('Mod+Shift+N').length).toBe(3);
    expect(stripAnsi('\u001b[32mok\u001b[0m')).toBe('ok');
    expect(splitCommandLine('my-agent --name "two words"')).toEqual([
      'my-agent',
      '--name',
      'two words',
    ]);
  });

  it('finds languages', () => {
    expect(languageForPath('/root/src/app.ts')).toBe('typescript');
    expect(languageForPath('Dockerfile')).toBe('dockerfile');
    expect(languageForFence('sh')).toBe('bash');
    expect(languageForFence(undefined)).toBeNull();
  });

  it('ranks palette matches', () => {
    expect(fuzzyScore('New conversation', 'new')).toBeGreaterThan(fuzzyScore('Connections', 'new'));
    expect(fuzzyScore('Settings', 'xyz')).toBe(0);
    expect(fuzzyScore('Open the terminal', 'otr')).toBeGreaterThan(0);
  });

  it('has a plain heading and a message for every error code', () => {
    for (const code of errorCodes) {
      expect(errorTitle(code)).not.toBe('');
      expect(errorMessage({ code, message: '' })).not.toBe('');
    }
    expect(errorAction('NOT_SIGNED_IN')).toBe('open-connections');
    expect(errorAction('COMPUTER_UNAVAILABLE')).toBe('start-computer');
  });
});
