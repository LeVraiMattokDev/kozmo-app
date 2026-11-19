/**
 * The bridge between the sandboxed interface and the core. It exposes exactly one object,
 * `window.kozmo`, with two functions: `invoke` for calls and `subscribe` for events. The
 * renderer builds the typed API from it (`createApiClient`); it has no other way to reach the
 * system. Validation happens in the main process, which trusts nothing from here.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { ipcChannels } from '../shared/channels';
import type { KozmoBridge } from '../shared/ipc';

const bridge: KozmoBridge = {
  invoke: (name, input) => ipcRenderer.invoke(ipcChannels.call, name, input),
  subscribe: (listener) => {
    const handler = (_event: IpcRendererEvent, name: unknown, payload: unknown): void => {
      if (typeof name === 'string') listener(name, payload);
    };
    ipcRenderer.on(ipcChannels.event, handler);
    return () => {
      ipcRenderer.removeListener(ipcChannels.event, handler);
    };
  },
};

contextBridge.exposeInMainWorld('kozmo', bridge);
