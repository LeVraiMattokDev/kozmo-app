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
