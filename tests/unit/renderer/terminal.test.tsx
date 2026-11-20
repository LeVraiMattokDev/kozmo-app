// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KozmoApi } from '../../../src/shared/api';
import { ApiContext } from '../../../src/renderer/store/store';
import { ActionsContext, type Actions } from '../../../src/renderer/ui/actions';

// xterm needs a canvas; a stand-in that records nothing is enough here.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    loadAddon(): void {}
    attachCustomKeyEventHandler(): void {}
    open(): void {}
    focus(): void {}
    write(): void {}
    dispose(): void {}
    onData() {
      return { dispose: () => undefined };
    }
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit(): void {}
  },
}));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('../../../src/renderer/ui/computer/xtermTheme', () => ({
  terminalTheme: () => ({}),
  terminalFont: {},
  watchTheme: () => () => undefined,
  mirrorTerminalStyles: () => () => undefined,
}));

afterEach(cleanup);
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
} as unknown as typeof ResizeObserver;

describe('terminal tab', () => {
  it('closes a session that finishes opening after the tab is gone', async () => {
    const { default: TerminalTab } = await import('../../../src/renderer/ui/computer/TerminalTab');
    let resolveOpen: (value: unknown) => void = () => undefined;
    const calls: string[] = [];
    const api = {
      invoke: (name: string) => {
        calls.push(name);
        if (name === 'computers.openTerminal')
          return new Promise((resolve) => {
            resolveOpen = resolve;
          });
        return Promise.resolve(null);
      },
      on: () => () => undefined,
    } as unknown as KozmoApi;
    const view = render(
      <ApiContext.Provider value={api}>
        <ActionsContext.Provider value={{ openExternal: () => undefined } as unknown as Actions}>
          <TerminalTab computerId="c1" active />
        </ActionsContext.Provider>
      </ApiContext.Provider>,
    );
    expect(calls).toContain('computers.openTerminal');
    view.unmount();
    await act(async () => {
      resolveOpen({ id: 't1', computerId: 'c1', tty: true });
      await Promise.resolve();
    });
    expect(calls).toContain('terminals.close');
  });
});
