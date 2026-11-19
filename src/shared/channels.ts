/**
 * IPC channel names. Kept free of imports so the preload bridge can use them without bundling
 * the schemas.
 */
export const ipcChannels = {
  /** Renderer to main: `(name, input)`, answered with an `Envelope`. */
  call: 'kozmo:call',
  /** Main to renderer: `(name, payload)`. */
  event: 'kozmo:event',
} as const;
