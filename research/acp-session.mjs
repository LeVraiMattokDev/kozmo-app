// Proves, per agent and without any real account:
//  - whether `session/new` accepts an ACP `systemPrompt` (append mode) for the bot's brief;
//  - how models and permission modes are exposed and switched (`session/set_config_option`,
//    `session/set_mode`);
//  - whether `session/load` restores a session after the agent process was stopped and started
//    again (a new exec, as after an app restart), and what it replays;
//  - which files each agent writes in the bot's home (session history, config, caches);
//  - for OpenCode, whose free models answer without an account: a real tool call, and whether
//    `session/request_permission` arrives when its permission config says "ask".
// Agents other than OpenCode get an obviously fake API key so a session can be opened; their
// prompts fail with an authentication error, which is recorded.
//
// Run:  node research/acp-session.mjs docker|podman [agentId...]
//   Needs the tools volume from: node research/bootstrap-measure.mjs <engine> --keep
// Writes research/results/session-<agent>.json.
import fs from 'node:fs';
import path from 'node:path';
import { connect, ensurePodmanService, tar } from './lib/engine.mjs';
import { PREFIX, REPO, AGENT_ENV, botComputerSpec } from './lib/computer.mjs';
import { startAgent, errInfo } from './lib/acp-exec.mjs';

const AGENTS = {
  claude: { cmd: ['claude-agent-acp'], env: [] },
  codex: { cmd: ['codex-acp'], env: ['OPENAI_API_KEY=sk-FAKE-not-a-real-key'], authenticate: 'api-key' },
  opencode: { cmd: ['opencode', 'acp'], env: [], realPrompt: true },
  pi: { cmd: ['pi-acp'], env: ['ANTHROPIC_API_KEY=sk-ant-api03-FAKE-not-a-real-key'] },
  gemini: { cmd: ['gemini', '--acp'], env: ['GEMINI_API_KEY=FAKE-not-a-real-key', 'NO_BROWSER=true'] },
};
const BRIEF = 'You are Nova, a careful research bot. Always sign your replies with "-- Nova".';

const args = process.argv.slice(2);
const engineName = args[0] || 'docker';
const only = args.slice(1);
const stopService = engineName === 'podman' ? await ensurePodmanService() : () => {};
const e = await connect(engineName);
const outDir = path.join(REPO, 'research/results');
fs.mkdirSync(outDir, { recursive: true });

async function run(id) {
  const def = AGENTS[id];
  const HOME = `${PREFIX}home-session-${id}`;
  const NAME = `${PREFIX}bot-session-${id}`;
  await e.remove(NAME).catch(() => {});
  await e.removeVolume(HOME);
  await e.createVolume(HOME);
  const c = await e.createContainer(NAME, botComputerSpec({ home: HOME, tools: `${PREFIX}tools`, isPodman: e.isPodman, hostname: `bot-${id}` }));
  await e.start(c.Id);
  await e.exec(c.Id, ['sh', '-c', 'mkdir -p /root/work && touch /tmp/marker && sleep 1']);
  if (id === 'opencode') {
    // Project config: ask before shell commands and edits.
    await e.putArchive(c.Id, '/root/work', tar([{ name: 'opencode.json', data: JSON.stringify({ $schema: 'https://opencode.ai/config.json', permission: { bash: 'ask', edit: 'ask' } }) }]));
  }
  const env = [...AGENT_ENV, ...def.env];
  const r = { agent: id, engine: `${engineName} ${e.version.Version}` };

  // --- first process ---
  let a = await startAgent(e, c.Id, def.cmd, {
    env,
    onPermission: (p) => {
      const allow = p.options.find((o) => o.kind === 'allow_once') || p.options[0];
      return { outcome: { outcome: 'selected', optionId: allow.optionId } };
    },
  });
  const init = await a.initialize();
  r.sessionCapabilities = init.agentCapabilities?.sessionCapabilities ?? null;
  if (def.authenticate) r.authenticate = await a.request('authenticate', { methodId: def.authenticate }).catch(errInfo);
  const sp = { mode: 'append', content: [{ type: 'text', text: BRIEF }] };
  let s;
  try {
    s = await a.request('session/new', { cwd: '/root/work', mcpServers: [], systemPrompt: sp });
    r.systemPromptAccepted = true;
  } catch (err) {
    r.systemPromptError = errInfo(err);
    s = await a.request('session/new', { cwd: '/root/work', mcpServers: [] }).catch((err2) => ((r.sessionNewError = errInfo(err2)), null));
  }
  if (!s) {
    r.stop1 = await a.stop();
    return finish(r, c, HOME);
  }
  r.sessionId = s.sessionId;
  r.configOptions = (s.configOptions || []).map((o) => ({ id: o.id, category: o.category, currentValue: o.currentValue, values: (o.options || []).map((x) => x.value ?? x.name) }));
  r.modes = s.modes ? { current: s.modes.currentModeId, available: s.modes.availableModes.map((m) => m.id) } : null;
  r.modelsField = s.models ? { current: s.models.currentModelId, count: s.models.availableModels.length, first: s.models.availableModels.slice(0, 3) } : null;

  // Switch the model through the config option API (the stable ACP way), and the mode both ways.
  const modelOpt = (s.configOptions || []).find((o) => o.category === 'model');
  if (modelOpt) {
    const values = (modelOpt.options || []).map((x) => x.value);
    const target = values.find((v) => v !== modelOpt.currentValue);
    r.setModel = await a.request('session/set_config_option', { sessionId: s.sessionId, configId: modelOpt.id, value: target }).then(
      (res) => ({ to: target, ok: true, newValue: res.configOptions?.find((o) => o.id === modelOpt.id)?.currentValue }),
      (err) => ({ to: target, error: errInfo(err) }),
    );
    // Put it back for the prompt.
    await a.request('session/set_config_option', { sessionId: s.sessionId, configId: modelOpt.id, value: modelOpt.currentValue }).catch(() => {});
  }
  if (s.modes) {
    const target = s.modes.availableModes.find((m) => m.id !== s.modes.currentModeId)?.id;
    r.setMode = await a.request('session/set_mode', { sessionId: s.sessionId, modeId: target }).then(() => ({ to: target, ok: true }), (err) => ({ to: target, error: errInfo(err) }));
    await a.request('session/set_mode', { sessionId: s.sessionId, modeId: s.modes.currentModeId }).catch(() => {});
  }

  const promptText = def.realPrompt
    ? 'Use your shell tool to run exactly: echo kozmo-permission-test > /root/work/p.txt  Then reply with the word done.'
    : 'Reply with the single word: pong';
  r.prompt = await a.request('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: promptText }] }, 120000).catch(errInfo);
  r.permissionRequests = a.state.permissionRequests.map((p) => ({ toolCall: { title: p.toolCall?.title, kind: p.toolCall?.kind }, options: p.options }));
  r.updateKinds = count(a.state.updates.map((u) => u.sessionUpdate));
  r.agentText = a.state.updates.filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => u.content?.text ?? '').join('').slice(0, 300);
  if (def.realPrompt) r.fileWritten = (await e.exec(c.Id, ['sh', '-c', 'cat /root/work/p.txt 2>&1'])).stdout.trim();
  if (init.agentCapabilities?.sessionCapabilities?.list) r.sessionList = await a.request('session/list', {}).then((x) => x.sessions?.map((y) => ({ sessionId: y.sessionId, cwd: y.cwd, title: y.title })), errInfo);
  r.stop1 = await a.stop();

  // --- second process: resume ---
  a = await startAgent(e, c.Id, def.cmd, { env });
  await a.initialize();
  if (def.authenticate) await a.request('authenticate', { methodId: def.authenticate }).catch(() => {});
  r.load = await a.request('session/load', { sessionId: s.sessionId, cwd: '/root/work', mcpServers: [] }).then(
    (res) => ({ ok: true, responseKeys: Object.keys(res || {}), replayedUpdates: count(a.state.updates.map((u) => u.sessionUpdate)) }),
    (err) => ({ error: errInfo(err) }),
  );
  r.stop2 = await a.stop();

  // Files the agent wrote in the home directory (session history, config, caches).
  const files = await e.exec(c.Id, ['sh', '-c', 'find /root -newer /tmp/marker -type f 2>/dev/null | grep -v "/node_modules/" | head -80; echo; du -sh /root 2>/dev/null; for d in /root/.[a-z]* /root/*; do du -sh "$d" 2>/dev/null; done']);
  r.homeFiles = files.stdout.trim().split('\n');
  r.stderrTail = a.state.stderr.slice(-1500);
  return finish(r, c, HOME);
}

async function finish(r, c, HOME) {
  await e.remove(c.Id);
  await e.removeVolume(HOME);
  fs.writeFileSync(path.join(outDir, `session-${r.agent}.json`), JSON.stringify(r, null, 2));
  return r;
}

function count(list) {
  const m = {};
  for (const k of list) m[k] = (m[k] || 0) + 1;
  return m;
}

for (const id of only.length ? only : Object.keys(AGENTS)) {
  process.stdout.write(`${id}... `);
  try {
    const r = await run(id);
    console.log(JSON.stringify({ systemPrompt: r.systemPromptAccepted ?? r.systemPromptError?.message, setModel: r.setModel, setMode: r.setMode, prompt: r.prompt?.stopReason ?? r.prompt?.message, permissions: r.permissionRequests?.length, load: r.load, stops: [r.stop1, r.stop2] }));
  } catch (err) {
    console.log('FAILED', err.message);
  }
}
stopService();
