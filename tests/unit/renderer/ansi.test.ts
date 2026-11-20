import { describe, expect, it } from 'vitest';
import { cleanLabel, stripAnsi } from '../../../src/renderer/lib/ansi';

describe('plain display of program output', () => {
  it('keeps what a terminal would leave on screen after carriage returns', () => {
    expect(stripAnsi('progress 10%\rprogress 100%\nnext\r\n')).toBe('progress 100%\nnext\n');
  });

  it('removes escape sequences, window titles, control and bidi override characters', () => {
    expect(stripAnsi('\u001b]0;evil title\u0007Run \u001b[32mgreen\u001b[0m\u0007\u0000')).toBe(
      'Run green',
    );
    expect(stripAnsi('file‮gnp.exe')).toBe('filegnp.exe');
  });

  it('makes a label of one line', () => {
    expect(cleanLabel('Edit /root/a\nb.txt')).toBe('Edit /root/a b.txt');
  });
});

describe('bot prose', () => {
  it('drops escape sequences and control characters before parsing', async () => {
    const { parseMarkdown } = await import('../../../src/renderer/lib/markdown/parse');
    const parsed = parseMarkdown('ansi-prose', 'Hi \u001b[31mred\u001b[0m\u0007 there');
    expect([...parsed.stable, ...parsed.tail].map((t) => t.raw).join('')).toBe('Hi red there');
  });
});
