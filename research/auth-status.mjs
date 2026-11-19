// Proves: which agents answer the unstable ACP `auth/status` request (a sign-in check that needs
// no extra CLI), and what each provider's own non-interactive sign-in check prints in a signed-out
// computer and with an obviously fake credential in the environment. No real credential is used.
//
// Run:  node research/auth-status.mjs docker|podman
//   Needs the tools volume from: node research/bootstrap-measure.mjs <engine> --keep
// Writes research/results/auth-status.json
import fs from 'node:fs';
import path from 'node:path';
import { connect, ensurePodmanService } from './lib/engine.mjs';
import { PREFIX, REPO, AGENT_ENV, botComputerSpec } from './lib/computer.mjs';
import { startAgent, errInfo } from './lib/acp-exec.mjs';

const engineName = process.argv[2] || 'docker';
const stopService = engineName === 'podman' ? await ensurePodmanService() : () => {};
const e = await connect(engineName);
const HOME = `${PREFIX}home-auth`;
const NAME = `${PREFIX}bot-auth`;
await e.remove(NAME).catch(() => {});
await e.removeVolume(HOME);
await e.createVolume(HOME);
const c = await e.createContainer(NAME, botComputerSpec({ home: HOME, tools: `${PREFIX}tools`, isPodman: e.isPodman }));
await e.start(c.Id);
await e.exec(c.Id, ['mkdir', '-p', '/root/work']);

const variants = {
  claude: { cmd: ['claude-agent-acp'], check: 'claude auth status --json', envs: { 'signed-out': [], 'fake CLAUDE_CODE_OAUTH_TOKEN': ['CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-FAKE'], 'fake ANTHROPIC_API_KEY': ['ANTHROPIC_API_KEY=sk-ant-api03-FAKE'] } },
  codex: { cmd: ['codex-acp'], check: 'codex login status', envs: { 'signed-out': [], 'fake OPENAI_API_KEY': ['OPENAI_API_KEY=sk-FAKE'] } },
  opencode: { cmd: ['opencode', 'acp'], check: 'opencode auth list', envs: { 'signed-out': [], 'fake ANTHROPIC_API_KEY': ['ANTHROPIC_API_KEY=sk-ant-FAKE'] } },
  pi: { cmd: ['pi-acp'], check: 'pi auth check --provider anthropic --json', envs: { 'signed-out': [], 'fake ANTHROPIC_API_KEY': ['ANTHROPIC_API_KEY=sk-ant-FAKE'] } },
  gemini: { cmd: ['gemini', '--acp'], check: 'test -s ~/.gemini/oauth_creds.json && echo signed-in || echo no-oauth-file', envs: { 'signed-out': [] } },
};
const out = {};
for (const [id, v] of Object.entries(variants)) {
  out[id] = {};
  for (const [label, extra] of Object.entries(v.envs)) {
    const env = [...AGENT_ENV, ...extra];
    const a = await startAgent(e, c.Id, v.cmd, { env });
    const init = await a.initialize();
    const res = await a.request('auth/status', {}, 20000).catch(errInfo);
    await a.stop();
    const cli = await e.exec(c.Id, ['sh', '-c', `${v.check}; echo "exit=$?"`], { env });
    out[id][label] = {
      authCapabilities: init.agentCapabilities?.auth ?? null,
      metaAuthStatus: init.agentCapabilities?._meta?.authStatus ?? null,
      acpAuthStatus: res,
      cliCheck: (cli.stdout + cli.stderr).replace(/\x1b\[[0-9;]*m/g, '').trim(),
    };
    console.log(id, label, JSON.stringify(out[id][label]).slice(0, 400));
  }
}
await e.remove(c.Id);
await e.removeVolume(HOME);
fs.writeFileSync(path.join(REPO, 'research/results/auth-status.json'), JSON.stringify(out, null, 2));
stopService();
