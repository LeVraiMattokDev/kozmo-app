import { mkdirSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';
import { contentSecurityPolicy } from './src/main/security';

/** Puts the production Content-Security-Policy in the page (files have no HTTP headers). */
function cspMeta(): Plugin {
  return {
    name: 'kozmo-csp-meta',
    apply: 'build',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: contentSecurityPolicy(null) },
        injectTo: 'head-prepend',
      },
    ],
  };
}

/**
 * Records which files from node_modules end up in a bundle (code and assets such as fonts), so
 * scripts/third-party-notices.mjs can list exactly the packages shipped in the app.
 */
function bundledModules(target: 'main' | 'preload' | 'renderer' | 'renderer-worker'): Plugin {
  // Module ids are absolute; asset sources are relative to the build's root.
  let root = import.meta.dirname;
  return {
    name: 'kozmo-bundled-modules',
    apply: 'build',
    configResolved(config) {
      root = config.root;
    },
    generateBundle(_options, bundle) {
      const files = new Set<string>();
      for (const output of Object.values(bundle)) {
        const sources = output.type === 'chunk' ? output.moduleIds : output.originalFileNames;
        for (const source of sources) {
          // Virtual modules start with a NUL byte; ids may carry a query.
          const file = source.replace(/^\0/, '').split('?')[0] ?? '';
          if (file.includes(`${sep}node_modules${sep}`) || file.startsWith(`node_modules${sep}`)) {
            files.add(relative(import.meta.dirname, resolve(root, file)));
          }
        }
      }
      const dir = resolve(import.meta.dirname, 'out/package/modules');
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, `${target}.json`), JSON.stringify([...files].sort(), null, 2));
    },
  };
}

export default defineConfig({
  main: {
    plugins: [bundledModules('main')],
    build: {
      outDir: 'out/main',
      // Bundle the core's dependencies too: the packaged app then ships no node_modules (which
      // were mostly type declarations and duplicate CommonJS builds) and loads one file.
      externalizeDeps: false,
      rolldownOptions: {
        input: { index: resolve(import.meta.dirname, 'src/main/index.ts') },
      },
    },
  },
  preload: {
    plugins: [bundledModules('preload')],
    build: {
      outDir: 'out/preload',
      // A sandboxed preload must be a single CommonJS file with everything bundled in.
      externalizeDeps: false,
      rolldownOptions: {
        input: { index: resolve(import.meta.dirname, 'src/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve(import.meta.dirname, 'src/renderer'),
    plugins: [react(), tailwindcss(), cspMeta(), bundledModules('renderer')],
    worker: { plugins: () => [bundledModules('renderer-worker')] },
    build: {
      outDir: resolve(import.meta.dirname, 'out/renderer'),
      minify: true,
      rolldownOptions: {
        input: { index: resolve(import.meta.dirname, 'src/renderer/index.html') },
      },
    },
  },
});
