// Proves how the "never ask" autonomy level can be selected over ACP inside a bot computer, where
// the agent runs as root:
//  - Claude: `session/set_mode` to `bypassPermissions`, with and without IS_SANDBOX=1 (the CLI
//    refuses --dangerously-skip-permissions as root unless it is set);
//  - Gemini: `session/set_mode` to `yolo` / `autoEdit` in an untrusted folder, then with
//    GEMINI_CLI_TRUST_WORKSPACE=true;
//  - Codex: its own sandbox (bubblewrap) inside the container, which decides whether the
//    `read-only` / `workspace-write` / `agent` modes can run commands at all.
// No real credential: fake API keys only, so sessions open but no model is called.
//
// Run:  node research/permission-modes.mjs docker|podman
// Writes research/results/permission-modes.json
import fs from 'node:fs';
import path from 'node:path';
import { connect, ensurePodmanService } from './lib/engine.mjs';
import { PREFIX, REPO, AGENT_ENV, botComputerSpec } from './lib/computer.mjs';
import { startAgent, errInfo } from './lib/acp-exec.mjs';

const engineName = process.argv[2] || 'docker';
const stopService = engineName === 'podman' ? await ensurePodmanService() : () => {};
const e = await connect(engineName);
const HOME = `${PREFIX}home-perm`;
const NAME = `${PREFIX}bot-perm`;
await e.remove(NAME).catch(() => {});
await e.removeVolume(HOME);
await e.createVolume(HOME);
const c = await e.createContainer(NAME, botComputerSpec({ home: HOME, tools: `${PREFIX}tools`, isPodman: e.isPodman }));
await e.start(c.Id);
await e.exec(c.Id, ['mkdir', '-p', '/root/work']);
const base = AGENT_ENV.filter((x) => !x.startsWith('IS_SANDBOX='));
const out = {};

async function trySetModes(label, cmd, env, modes) {
  const a = await startAgent(e, c.Id, cmd, { env });
  await a.initialize();
  const s = await a.request('session/new', { cwd: '/root/work', mcpServers: [] }).catch(errInfo);
  const r = { sessionNew: s.sessionId ? 'ok' : s };
  if (s.sessionId) {
    for (const m of modes) r[m] = await a.request('session/set_mode', { sessionId: s.sessionId, modeId: m }).then(() => 'ok', errInfo);
  }
  r.stderr = a.state.stderr.split('\n').filter((l) => /root|sandbox|trust|bypass|privileg/i.test(l)).slice(0, 5);
  await a.stop();
  out[label] = r;
  console.log(label, JSON.stringify(r).slice(0, 500));
}

await trySetModes('claude without IS_SANDBOX', ['claude-agent-acp'], base, ['bypassPermissions', 'acceptEdits', 'default']);
await trySetModes('claude with IS_SANDBOX=1', ['claude-agent-acp'], [...base, 'IS_SANDBOX=1'], ['bypassPermissions']);
await trySetModes('gemini untrusted folder', ['gemini', '--acp'], [...base, 'GEMINI_API_KEY=FAKE'], ['yolo', 'autoEdit', 'plan']);
await trySetModes('gemini GEMINI_CLI_TRUST_WORKSPACE=true', ['gemini', '--acp'], [...base, 'GEMINI_API_KEY=FAKE', 'GEMINI_CLI_TRUST_WORKSPACE=true'], ['yolo', 'autoEdit']);
const sb = await e.exec(c.Id, ['sh', '-c', 'codex sandbox -- sh -c "echo inside-codex-sandbox" 2>&1; echo "exit=$?"'], { env: base });
out['codex sandbox inside the container'] = sb.stdout.trim();
console.log('codex sandbox', sb.stdout.trim());

await e.remove(c.Id);
await e.removeVolume(HOME);
fs.writeFileSync(path.join(REPO, 'research/results/permission-modes.json'), JSON.stringify(out, null, 2));
stopService();
