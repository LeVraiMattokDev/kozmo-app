// @vitest-environment jsdom
import * as Tooltip from '@radix-ui/react-tooltip';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ActionsContext, type Actions } from '../../../src/renderer/ui/actions';
import { Markdown } from '../../../src/renderer/ui/conversation/Markdown';

afterEach(cleanup);

function renderMarkdown(text: string) {
  const actions = { openExternal: () => undefined } as unknown as Actions;
  return render(
    <ActionsContext.Provider value={actions}>
      <Tooltip.Provider>
        <Markdown id={`md-${Math.random()}`} text={text} />
      </Tooltip.Provider>
    </ActionsContext.Provider>,
  );
}

describe('Markdown from a bot', () => {
  it('keeps a long code block to a bounded height that scrolls on its own', () => {
    const code = Array.from({ length: 5000 }, (_, i) => `print(${i})`).join('\n');
    const { container } = renderMarkdown('```python\n' + code + '\n```');
    const pre = container.querySelector('pre');
    expect(pre?.style.maxHeight).toBe('560px');
    expect(pre?.tabIndex).toBe(0);
  });

  it('renders raw HTML and unsafe links as inert text', () => {
    const { container } = renderMarkdown(
      'Hi <img src="https://x.example/a.png" onerror="alert(1)"> [js](javascript:alert(1)) [ok](https://example.com)',
    );
    expect(container.querySelector('img')).toBeNull();
    expect([...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      'https://example.com',
    ]);
  });
});
