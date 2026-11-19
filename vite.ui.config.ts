import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * `npm run dev:ui`: the interface in a plain browser, on the in-browser mock of the API
 * (`src/renderer/dev/mockApi.ts`). No Electron, no core.
 */
export default defineConfig({
  root: resolve(import.meta.dirname, 'src/renderer'),
  mode: 'mock',
  plugins: [react(), tailwindcss()],
  server: { port: 5199, strictPort: false },
});
