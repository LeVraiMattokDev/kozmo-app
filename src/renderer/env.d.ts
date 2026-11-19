import type { KozmoBridge } from '../shared/ipc';

declare global {
  interface Window {
    /** Set by the preload script in Electron; absent in a plain browser. */
    kozmo?: KozmoBridge;
  }
}
