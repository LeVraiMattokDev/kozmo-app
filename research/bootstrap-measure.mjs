// Proves: computer/bootstrap.sh prepares a shared tools volume through the engine API only
// (pull, volume, installer container, archive upload, exec), is idempotent (second run skips
// everything), recovers from an interruption, and lets a new bot computer start in seconds.
// Measures: image pull time, cold bootstrap, warm re-run, interrupted + resumed run, warm start
// of a bot computer (create + start + first exec), and the disk used by the tools volume and an
// empty home volume.
//
// Run:  node research/bootstrap-measure.mjs docker|podman [--keep]
//   --keep          leave the tools volume (kozmo-research-tools) for the other scripts.
//   --no-interrupt  one uninterrupted cold run (true cold time) instead of interrupt + resume.
// Everything it creates is named kozmo-research-* and removed at the end unless --keep.
import { connect, ensurePodmanService } from './lib/engine.mjs';
import { PREFIX, BASE_IMAGE, TOOLS, runBootstrap, botComputerSpec } from './lib/computer.mjs';

const engineName = process.argv[2] || 'docker';
const keep = process.argv.includes('--keep');
const noInterrupt = process.argv.includes('--no-interrupt'); // measure one clean cold run instead
const stopService = engineName === 'podman' ? await ensurePodmanService() : () => {};
const e = await connect(engineName);
const TOOLS_VOL = `${PREFIX}tools`;
const HOME_VOL = `${PREFIX}home-measure`;
const t = () => performance.now();
const secs = (a, b) => ((b - a) / 1000).toFixed(1) + ' s';
const results = {};

const progress = (ev) => {
  if (ev.event === 'step') console.log(`  [${ev.index}/${ev.total}] ${ev.id} ${ev.state}${ev.label ? ' - ' + ev.label : ''}`);
  else console.log('  ' + JSON.stringify(ev));
};

console.log(`engine: ${engineName} ${e.version.Version} (podman=${e.isPodman})`);
let t0 = t();
const hadImage = await e.imageExists(BASE_IMAGE);
await e.ensureImage(BASE_IMAGE);
results.imagePull = hadImage ? 'already present' : secs(t0, t());
console.log('image:', results.imagePull);

await e.removeVolume(TOOLS_VOL);
await e.createVolume(TOOLS_VOL, { 'app.kozmo.research': '1' });

// 1. Cold bootstrap, interrupted part-way (we kill the installer while agents are installing).
console.log('cold bootstrap, interrupted during the second agent:');
t0 = t();
{
  const name = `${PREFIX}installer`;
  let killed = false;
  let removal = Promise.resolve();
  const run = runBootstrap(e, TOOLS_VOL, {
    name,
    onEvent: async (ev) => {
      progress(ev);
      if (!noInterrupt && !killed && ev.id === 'agent-codex' && ev.state === 'begin') {
        killed = true;
        removal = new Promise((res) => setTimeout(() => e.remove(name).then(res), 4000)); // force-remove mid npm ci
      }
    },
  }).catch((err) => ({ error: err.message }));
  const r = await run;
  await removal;
  if (noInterrupt) await e.remove(name);
  results.interruptedAfter = secs(t0, t());
  console.log('  interrupted run ended:', r.error || `exit ${r.code}`);
}
console.log('resumed bootstrap:');
const t1 = t();
let r = await runBootstrap(e, TOOLS_VOL, { onEvent: progress });
await r.remove();
if (r.code !== 0) throw new Error('bootstrap failed: ' + r.stderr);
results.resumedRun = secs(t1, t());
results.coldTotalIncludingInterruption = secs(t0, t());

// 2. Warm re-run: everything must be skipped.
t0 = t();
r = await runBootstrap(e, TOOLS_VOL, { onEvent: () => {} });
await r.remove();
results.warmRerun = secs(t0, t());
results.warmRerunSteps = r.events.filter((x) => x.event === 'step' && x.state !== 'begin').map((x) => `${x.id}:${x.state}`).join(' ');
results.versions = r.events.find((x) => x.event === 'done')?.versions;

// 3. Warm start of a new bot computer (tools volume read-only, fresh home volume).
await e.removeVolume(HOME_VOL);
t0 = t();
await e.createVolume(HOME_VOL, { 'app.kozmo.research': '1' });
const c = await e.createContainer(`${PREFIX}bot-measure`, botComputerSpec({ home: HOME_VOL, tools: TOOLS_VOL, isPodman: e.isPodman }));
await e.start(c.Id);
const first = await e.exec(c.Id, ['sh', '-c', 'node --version && claude --version && codex --version && opencode --version && pi --version && gemini --version && rg --version | head -1 && git --version && python3 --version']);
results.warmStartToFirstExec = secs(t0, t());
results.toolsInBotComputer = first.stdout.trim().split('\n');
const roCheck = await e.exec(c.Id, ['sh', '-c', `touch ${TOOLS}/x 2>&1 || true`]);
results.toolsVolumeReadOnly = roCheck.stdout.trim() || roCheck.stderr.trim();

// 4. Sizes.
const sizes = await e.exec(c.Id, ['sh', '-c', `du -sh ${TOOLS} ${TOOLS}/node ${TOOLS}/tools ${TOOLS}/agents/* /root 2>/dev/null; du -sh --apparent-size /root`]);
results.sizes = sizes.stdout.trim().split('\n');
const df = await e.json('GET', '/system/df').catch(() => null);
if (df?.Volumes) results.engineVolumeSizes = df.Volumes.filter((v) => v.Name.startsWith(PREFIX)).map((v) => `${v.Name}: ${(v.UsageData?.Size / 1e6).toFixed(0)} MB`);

await e.remove(c.Id);
await e.removeVolume(HOME_VOL);
if (!keep) await e.removeVolume(TOOLS_VOL);
console.log(JSON.stringify(results, null, 2));
stopService();
