// Shared helpers for the research scripts: the hardened container spec Kozmo should use for a
// bot computer, and the installer container that runs computer/bootstrap.sh into the tools volume.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tar } from './engine.mjs';

export const PREFIX = 'kozmo-research-';
export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const MANIFEST = JSON.parse(fs.readFileSync(path.join(REPO, 'computer/versions.json'), 'utf8'));
export const BASE_IMAGE = `${MANIFEST.baseImage.name}@${MANIFEST.baseImage.digest}`;
export const TOOLS = MANIFEST.toolsMount;
export const PATH_ENV = `PATH=${TOOLS}/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`;

// Capabilities a bot computer keeps. Everything else is dropped (CapDrop ALL).
// Tested by research/engine-behaviour.mjs: apt-get update/install (including packages whose
// maintainer scripts call setcap or chown) works with exactly this set.
export const CAPS = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'SETUID', 'SETGID', 'SETFCAP', 'KILL', 'NET_BIND_SERVICE'];

// Env every agent process gets: tools first on PATH, no self-updaters writing to the read-only volume.
export const AGENT_ENV = [
  PATH_ENV,
  'HOME=/root',
  'LANG=C.UTF-8',
  'DISABLE_AUTOUPDATER=1', // Claude Code
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
  'IS_SANDBOX=1', // Claude Code: allows bypassPermissions as root inside a sandbox
  'PI_OFFLINE=0',
  'OPENCODE_DISABLE_AUTOUPDATE=true',
];

export function botComputerSpec({ image = BASE_IMAGE, home, tools, shared, sharedRo = false, hostname = 'bot', memory = 4 * 1024 ** 3, pids = 1024, labels = {}, isPodman = false } = {}) {
  const mounts = [];
  if (home) mounts.push({ Type: 'volume', Source: home, Target: '/root' });
  if (tools) mounts.push({ Type: 'volume', Source: tools, Target: TOOLS, ReadOnly: true });
  if (shared) mounts.push({ Type: 'bind', Source: shared, Target: '/shared/work', ReadOnly: sharedRo });
  return {
    Image: image,
    Hostname: hostname,
    // PID 1 is tini from the tools volume (reaps zombies, forwards SIGTERM on stop). The engines'
    // own Init option is not portable: rootless Podman fails when catatonit is not installed.
    ...(tools ? { Entrypoint: [`${TOOLS}/bin/tini`, '-s', '--'] } : {}),
    Cmd: ['sleep', 'infinity'],
    Env: [PATH_ENV, 'LANG=C.UTF-8'],
    WorkingDir: '/root',
    Labels: { 'app.kozmo.research': '1', ...labels },
    HostConfig: {
      Mounts: mounts,
      CapDrop: ['ALL'],
      CapAdd: CAPS,
      SecurityOpt: ['no-new-privileges'],
      Memory: memory,
      MemorySwap: memory, // no extra swap
      PidsLimit: pids,
      ...(isPodman ? {} : { NetworkMode: 'bridge' }), // Podman: omit, so rootless uses its default (pasta)
      Privileged: false,
      ReadonlyRootfs: false,
      RestartPolicy: { Name: 'no' },
      LogConfig: isPodman ? undefined : { Type: 'json-file', Config: { 'max-size': '1m', 'max-file': '1' } },
    },
  };
}

// Packs computer/ (bootstrap.sh, versions.json, agents/*) into a tar for the archive API.
export function computerTar() {
  const root = path.join(REPO, 'computer');
  const entries = [{ name: 'kozmo-computer', type: 'dir' }];
  const walk = (dir, rel) => {
    for (const n of fs.readdirSync(dir)) {
      const p = path.join(dir, n);
      const r = `${rel}/${n}`;
      if (fs.statSync(p).isDirectory()) {
        entries.push({ name: r, type: 'dir' });
        walk(p, r);
      } else entries.push({ name: r, data: fs.readFileSync(p), mode: n.endsWith('.sh') ? 0o755 : 0o644 });
    }
  };
  walk(root, 'kozmo-computer');
  return tar(entries);
}

// Runs bootstrap.sh in a short-lived installer container with the tools volume read-write.
// onEvent receives each parsed KOZMO progress object.
export async function runBootstrap(engine, toolsVolume, { onEvent = () => {}, args = [], name = `${PREFIX}installer` } = {}) {
  await engine.remove(name).catch(() => {});
  const spec = botComputerSpec({ isPodman: engine.isPodman });
  spec.HostConfig.Mounts = [{ Type: 'volume', Source: toolsVolume, Target: TOOLS }];
  spec.HostConfig.Memory = spec.HostConfig.MemorySwap = 4 * 1024 ** 3;
  const c = await engine.createContainer(name, spec);
  await engine.start(c.Id);
  await engine.putArchive(c.Id, '/tmp', computerTar());
  let buf = '';
  const events = [];
  const res = await engine.exec(c.Id, ['/tmp/kozmo-computer/bootstrap.sh', '--dest', TOOLS, ...args], {
    onData: (s, chunk) => {
      if (s !== 'stdout') return;
      buf += chunk.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.startsWith('KOZMO ')) {
          const ev = JSON.parse(line.slice(6));
          events.push(ev);
          onEvent(ev);
        }
      }
    },
  });
  return { container: c.Id, code: res.code, stderr: res.stderr, events, remove: () => engine.remove(c.Id) };
}
