/**
 * Where a Docker-compatible engine API listens. Kozmo only talks to local engines: a Unix
 * socket, a Windows named pipe, or plain HTTP on the loopback interface.
 */
export type Endpoint =
  | { kind: 'unix'; path: string }
  | { kind: 'npipe'; path: string }
  | { kind: 'tcp'; host: string; port: number };

export type ParsedEndpoint = { ok: true; endpoint: Endpoint } | { ok: false; reason: string };

const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Parses the forms people and tools write: `unix:///var/run/docker.sock`,
 * `npipe:////./pipe/docker_engine`, `tcp://127.0.0.1:2375`, `http://localhost:2375`, a bare
 * absolute socket path, or a bare `\\.\pipe\name`.
 */
export function parseEndpoint(value: string): ParsedEndpoint {
  const text = value.trim();
  if (text === '') return { ok: false, reason: 'empty' };
  if (text.startsWith('unix://')) {
    const path = text.slice('unix://'.length);
    if (!path.startsWith('/')) return { ok: false, reason: 'unix socket path must be absolute' };
    return { ok: true, endpoint: { kind: 'unix', path } };
  }
  if (text.startsWith('npipe://')) {
    // npipe:////./pipe/name and npipe:///./pipe/name both mean \\.\pipe\name.
    const rest = text.slice('npipe://'.length).replace(/^\/+/, '');
    const parts = rest.split('/').filter(Boolean);
    if (parts.length < 3 || parts[1]?.toLowerCase() !== 'pipe') {
      return { ok: false, reason: 'named pipe must look like npipe:////./pipe/name' };
    }
    return {
      ok: true,
      endpoint: { kind: 'npipe', path: `\\\\${parts[0]}\\pipe\\${parts.slice(2).join('\\')}` },
    };
  }
  if (/^\\\\[^\\]+\\pipe\\.+/i.test(text))
    return { ok: true, endpoint: { kind: 'npipe', path: text } };
  if (text.startsWith('tcp://') || text.startsWith('http://')) {
    let url: URL;
    try {
      url = new URL(text.replace(/^tcp:/, 'http:'));
    } catch {
      return { ok: false, reason: 'not a valid address' };
    }
    if (!loopbackHosts.has(url.hostname)) {
      return { ok: false, reason: 'Kozmo only uses a container engine on this machine' };
    }
    const port = url.port === '' ? 2375 : Number(url.port);
    return {
      ok: true,
      endpoint: { kind: 'tcp', host: url.hostname.replace(/^\[|\]$/g, ''), port },
    };
  }
  if (text.startsWith('https://') || text.startsWith('ssh://')) {
    return { ok: false, reason: 'TLS and SSH engine connections are not supported' };
  }
  if (text.startsWith('/')) return { ok: true, endpoint: { kind: 'unix', path: text } };
  return { ok: false, reason: 'unknown address format' };
}

/** The endpoint as a person would write it. */
export function describeEndpoint(endpoint: Endpoint): string {
  switch (endpoint.kind) {
    case 'unix':
      return `unix://${endpoint.path}`;
    case 'npipe':
      return `npipe://${endpoint.path.replace(/\\/g, '/')}`;
    case 'tcp':
      return `tcp://${endpoint.host.includes(':') ? `[${endpoint.host}]` : endpoint.host}:${endpoint.port}`;
  }
}

/** Options for `net.connect` / `http.request` that reach the endpoint. */
export function connectOptions(
  endpoint: Endpoint,
): { socketPath: string } | { host: string; port: number } {
  return endpoint.kind === 'tcp'
    ? { host: endpoint.host, port: endpoint.port }
    : { socketPath: endpoint.path };
}
