import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Whether the interface may load `url`: the app's own files (the folder the interface was built
 * into, nothing else of this machine: Chromium lets a `file:` page read and run any `file:`
 * URL), `data:` and `blob:` URLs, devtools, and the dev server in development.
 */
export function isAllowedRendererRequest(
  url: string,
  rendererDir: string,
  devServerOrigin: string | null,
): boolean {
  if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('devtools:'))
    return true;
  if (devServerOrigin !== null) {
    const ws = devServerOrigin.replace(/^http/, 'ws');
    for (const origin of [devServerOrigin, ws]) {
      if (url === origin || url.startsWith(`${origin}/`)) return true;
    }
  }
  if (!url.startsWith('file:')) return false;
  let file: string;
  try {
    file = path.resolve(fileURLToPath(url));
  } catch {
    return false;
  }
  const relative = path.relative(path.resolve(rendererDir), file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** Schemes Kozmo opens in the system browser. Everything else is refused. */
const SAFE_SCHEMES = new Set(['https:', 'http:', 'mailto:']);

/** True when `url` parses and uses `https`, `http` or `mailto`. */
export function isSafeExternalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!SAFE_SCHEMES.has(parsed.protocol)) return false;
  if (parsed.protocol !== 'mailto:' && parsed.hostname === '') return false;
  return true;
}

/**
 * The Content-Security-Policy of the interface. Production allows nothing but the app's own
 * files; development also allows the Vite dev server and its hot reload.
 */
export function contentSecurityPolicy(devServerOrigin: string | null): string {
  const self = devServerOrigin ? `'self' ${devServerOrigin}` : "'self'";
  const directives = [
    "default-src 'none'",
    `script-src ${self}${devServerOrigin ? " 'unsafe-inline'" : ''}`,
    `style-src ${self}${devServerOrigin ? " 'unsafe-inline'" : ''}`,
    `img-src ${self} data: blob:`,
    `font-src ${self} data:`,
    `connect-src ${self}${devServerOrigin ? ` ${devServerOrigin.replace(/^http/, 'ws')}` : ''}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
  ];
  return directives.join('; ');
}
