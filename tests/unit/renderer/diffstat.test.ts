import { describe, expect, it } from 'vitest';
import { quickDiffStat } from '../../../src/renderer/ui/conversation/DiffView';

describe('quickDiffStat', () => {
  it('counts lines like the diff view does, ignoring the final newline', () => {
    expect(
      quickDiffStat([
        {
          path: '/src/app.ts',
          oldText: 'const a = 1;\n',
          newText: 'const a = 2;\n',
          truncated: false,
        },
        { path: '/src/new.ts', oldText: null, newText: 'export {};\n', truncated: false },
      ]),
    ).toEqual({ added: 2, removed: 1 });
  });

  it('counts an empty new file as no lines', () => {
    expect(quickDiffStat([{ path: '/a', oldText: null, newText: '', truncated: false }])).toEqual({
      added: 0,
      removed: 0,
    });
  });
});
