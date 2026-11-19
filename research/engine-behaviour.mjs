// Proves, on Docker Engine and on rootless Podman through their HTTP API (no CLI, no native module):
//  1. a hardened long-lived bot computer can be created: CapDrop ALL + a short CapAdd list,
//     no-new-privileges, memory and pids limits, no host network, a named home volume, the tools
//     volume read-only, one bind-mounted shared folder; and that apt-get still works inside;
//  2. which capabilities apt/dpkg really need (a small matrix of cap sets);
//  3. exec with piped stdio for a long-lived process: stdout and stderr arrive separated by the
//     8-byte multiplexing header, stdin EOF reaches the process, and what happens to the process
//     when the client vanishes (socket destroyed, or the client process SIGKILLed);
//  4. exec with a TTY and resize;
//  5. copying files in and out with the archive API;
//  6. stats; stop and start again with state intact (home volume and container rootfs);
//  7. file ownership in the shared folder on the host (rootful Docker vs rootless Podman);
//  8. (Podman only) what happens to an exec'd process when the API service restarts.
//
// Run:  node research/engine-behaviour.mjs docker|podman
//   Needs the tools volume from: node research/bootstrap-measure.mjs <engine> --keep
// Writes research/results/engine-<engine>.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connect, ensurePodmanService, socketFor, tar, untar, demux, stripAnsi } from './lib/engine.mjs';
import { PREFIX, REPO, BASE_IMAGE, CAPS, botComputerSpec } from './lib/computer.mjs';

const engineName = process.argv[2] || 'docker';
if (process.argv[3] === '--child-exec') {
  // Child mode: open a piped exec running `cat` (waits on stdin) and `sleep` (ignores stdin), print
  // their exec ids, then wait to be SIGKILLed by the parent.
  const e = await connect(engineName);
  const a = await e.execStream(process.argv[4], ['cat'], { tty: false });
  const b = await e.execStream(process.argv[4], ['sh', '-c', 'exec sleep 1000'], { tty: false });
  console.log(JSON.stringify({ cat: a.execId, sleep: b.execId }));
  setInterval(() => {}, 1000);
} else {
  await main();
}

async function main() {
  const stopService = engineName === 'podman' ? await ensurePodmanService() : () => {};
  const e = await connect(engineName);
  const R = { engine: `${engineName} ${e.version.Version}`, apiVersion: e.version.ApiVersion, isPodman: e.isPodman };
  const HOME = `${PREFIX}home-engine`;
  const NAME = `${PREFIX}bot-engine`;
  const shared = fs.mkdtempSync(path.join(process.env.KOZMO_SCRATCH || os.tmpdir(), 'kozmo-research-shared-'));
  fs.writeFileSync(path.join(shared, 'from-host.txt'), 'hello from the host\n');
  await e.remove(NAME).catch(() => {});
  await e.removeVolume(HOME);
  await e.createVolume(HOME);

  // --- 1. hardened container ---
  const spec = botComputerSpec({ home: HOME, tools: `${PREFIX}tools`, shared, isPodman: e.isPodman, memory: 2 * 1024 ** 3, pids: 512, hostname: 'bot-engine' });
  R.spec = spec.HostConfig;
  let c;
  try {
    c = await e.createContainer(NAME, spec);
  } catch (err) {
    R.createError = err.message;
    throw err;
  }
  const t0 = performance.now();
  await e.start(c.Id);
  R.startMs = Math.round(performance.now() - t0);
  const insp = await e.inspect(c.Id);
  R.applied = {
    CapAdd: insp.HostConfig.CapAdd,
    CapDrop: insp.HostConfig.CapDrop,
    SecurityOpt: insp.HostConfig.SecurityOpt,
    Memory: insp.HostConfig.Memory,
    PidsLimit: insp.HostConfig.PidsLimit,
    NetworkMode: insp.HostConfig.NetworkMode,
    Init: insp.HostConfig.Init,
    Privileged: insp.HostConfig.Privileged,
    Mounts: insp.Mounts.map((m) => `${m.Type}:${m.Name || m.Source} -> ${m.Destination} rw=${m.RW}`),
  };
  const inside = await e.exec(c.Id, [
    'sh',
    '-c',
    'grep -E "^(CapEff|CapBnd|NoNewPrivs|Seccomp):" /proc/self/status; echo "memory.max=$(cat /sys/fs/cgroup/memory.max 2>/dev/null)"; echo "pids.max=$(cat /sys/fs/cgroup/pids.max 2>/dev/null)"; echo "pid1=$(cat /proc/1/comm)"; id; ls -ld /root /opt/kozmo /shared/work; cat /shared/work/from-host.txt; ls -ln /shared/work',
  ]);
  R.insideStatus = inside.stdout.trim().split('\n');

  // apt-get works with the reduced capability set (includes a package whose postinst calls setcap).
  let t = performance.now();
  const apt = await e.exec(c.Id, ['sh', '-c', 'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq --no-install-recommends iputils-ping sudo less >/tmp/apt.log 2>&1; echo "apt exit $?"; tail -n 3 /tmp/apt.log; getcap /usr/bin/ping 2>/dev/null || ls -l /usr/bin/ping']);
  R.aptInstall = { ms: Math.round(performance.now() - t), out: (apt.stdout + apt.stderr).trim().split('\n') };
  const net = await e.exec(c.Id, ['sh', '-c', 'curl -sS -o /dev/null -w "%{http_code}" https://registry.npmjs.org/ ; echo; ip -brief addr 2>/dev/null || cat /proc/net/route | head -3']);
  R.network = net.stdout.trim().split('\n');
  const sudoTry = await e.exec(c.Id, ['sh', '-c', 'useradd -m tester 2>&1; su tester -c "sudo -n true" 2>&1; echo "exit $?"']);
  R.setuidUnderNoNewPrivs = sudoTry.stdout.trim().split('\n');

  // pids limit: fork until the kernel refuses (limit 512), children exit after 3 s.
  const pids = await e.exec(c.Id, ['python3', '-c', `
import os, time
pids = []
err = None
try:
    while len(pids) < 1000:
        p = os.fork()
        if p == 0:
            time.sleep(3)
            os._exit(0)
        pids.append(p)
except OSError as x:
    err = str(x)
print("forked", len(pids), "then:", err)
for p in pids:
    os.waitpid(p, 0)
`]);
  R.pidsLimitTest = (pids.stdout + pids.stderr).trim();

  // --- 3. piped exec ---
  {
    const { execId, socket } = await e.execStream(c.Id, ['sh', '-c', 'echo to-stdout; echo to-stderr >&2; while read l; do echo "got:$l"; echo "err:$l" >&2; done; echo stdin-closed'], { tty: false });
    const got = [];
    const done = new Promise((res) => demux(socket, (s, ch) => got.push([s, ch.toString()]), res));
    socket.write('line1\nline2\n');
    await new Promise((r) => setTimeout(r, 500));
    socket.end(); // half-close: the process sees EOF on stdin
    await done;
    const info = await e.execInspect(execId);
    R.pipedExec = { frames: got, exitCode: info.ExitCode, running: info.Running };
  }
  // Raw frame header proof: first 8 bytes of a stderr frame.
  {
    const { socket } = await e.execStream(c.Id, ['sh', '-c', 'echo E >&2'], { tty: false, stdin: false });
    const raw = await new Promise((res) => {
      const bufs = [];
      socket.on('data', (d) => bufs.push(d));
      socket.on('end', () => res(Buffer.concat(bufs)));
      socket.on('close', () => res(Buffer.concat(bufs)));
    });
    R.rawFrameHeaderHex = raw.subarray(0, 10).toString('hex');
  }
  // Client vanishes: destroy the socket without closing stdin.
  {
    const a = await e.execStream(c.Id, ['cat'], { tty: false });
    const b = await e.execStream(c.Id, ['sh', '-c', 'exec sleep 1000'], { tty: false });
    await new Promise((r) => setTimeout(r, 500));
    a.socket.destroy();
    b.socket.destroy();
    await new Promise((r) => setTimeout(r, 2000));
    R.socketDestroyed = { catStillRunning: (await e.execInspect(a.execId)).Running, sleepStillRunning: (await e.execInspect(b.execId)).Running };
  }
  // Client process SIGKILLed (the app dies).
  {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), engineName, '--child-exec', c.Id], { stdio: ['ignore', 'pipe', 'inherit'] });
    const ids = await new Promise((res) => child.stdout.once('data', (d) => res(JSON.parse(d.toString()))));
    await new Promise((r) => setTimeout(r, 500));
    child.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 2000));
    R.clientKilled = { catStillRunning: (await e.execInspect(ids.cat)).Running, sleepStillRunning: (await e.execInspect(ids.sleep)).Running };
    const ps = await e.exec(c.Id, ['sh', '-c', 'ps -eo pid,ppid,stat,args --no-headers']);
    R.processesAfterClientDeath = ps.stdout.trim().split('\n');
    // ExecInspect.Pid: is it a pid in the container's namespace?
    const sl = await e.execInspect(ids.sleep);
    const k = await e.exec(c.Id, ['sh', '-c', `kill -TERM ${sl.Pid} 2>&1; echo exit $?`]);
    await new Promise((r) => setTimeout(r, 500));
    R.killByInspectPid = { inspectPid: sl.Pid, killOutput: k.stdout.trim(), stillRunning: (await e.execInspect(ids.sleep)).Running };
    await e.exec(c.Id, ['sh', '-c', 'pkill -f "sleep 1000"; true']);
    // The pattern Kozmo should use: a wrapper records the in-container pid, then exec's the agent.
    const w = await e.execStream(c.Id, ['sh', '-c', 'mkdir -p /run/kozmo; echo $$ > /run/kozmo/agent-test.pid; exec sleep 1000'], { tty: false });
    await new Promise((r) => setTimeout(r, 500));
    const k2 = await e.exec(c.Id, ['sh', '-c', 'kill -TERM "$(cat /run/kozmo/agent-test.pid)"; echo exit $?']);
    await new Promise((r) => setTimeout(r, 500));
    R.killByPidFile = { killOutput: k2.stdout.trim(), stillRunning: (await e.execInspect(w.execId)).Running, exitCode: (await e.execInspect(w.execId)).ExitCode };
    w.socket.destroy();
  }

  // --- 4. TTY exec + resize ---
  {
    const { execId, socket } = await e.execStream(c.Id, ['bash', '--norc', '-i'], { tty: true, env: ['TERM=xterm-256color', 'PS1=$ '] });
    let out = '';
    socket.on('data', (d) => (out += d.toString()));
    await new Promise((r) => setTimeout(r, 300));
    const resizeStatus = await e.execResize(execId, 100, 30);
    await new Promise((r) => setTimeout(r, 200));
    socket.write('stty size; tty; echo $TERM\n');
    await new Promise((r) => setTimeout(r, 500));
    const before = out;
    await e.execResize(execId, 132, 43);
    await new Promise((r) => setTimeout(r, 200));
    socket.write('stty size; exit\n');
    await new Promise((r) => socket.on('close', r));
    R.ttyExec = { resizeStatus, output: stripAnsi(out).split('\n').map((l) => l.trim()).filter(Boolean), multiplexed: before.charCodeAt(0) < 3 };
  }

  // --- 5. copy in / out ---
  {
    const payload = Buffer.from('x'.repeat(100000) + '\n');
    t = performance.now();
    await e.putArchive(c.Id, '/root', tar([{ name: 'work', type: 'dir' }, { name: 'work/upload.txt', data: payload, mode: 0o640, uid: 0, gid: 0 }, { name: 'work/sub', type: 'dir' }, { name: 'work/sub/b.txt', data: 'b\n' }]));
    const upMs = Math.round(performance.now() - t);
    const back = await e.getArchive(c.Id, '/root/work');
    const entries = untar(back.tar);
    const up = entries.find((x) => x.name === 'work/upload.txt');
    R.archive = { uploadMs: upMs, downloadedEntries: entries.map((x) => `${x.type} ${x.name} ${x.size} mode=${x.mode.toString(8)} uid=${x.uid}`), roundTripEqual: up && Buffer.compare(up.data, payload) === 0, stat: back.stat };
    // Writing into the read-only tools volume through the archive API must fail.
    R.archiveIntoReadOnly = await e.putArchive(c.Id, '/opt/kozmo', tar([{ name: 'x.txt', data: 'x' }])).then(() => 'accepted (!)', (err) => err.message.slice(0, 200));
  }

  // --- 6. stats, stop, start ---
  {
    const s = await e.stats(c.Id);
    R.stats = {
      memoryUsage: s.memory_stats?.usage,
      memoryLimit: s.memory_stats?.limit,
      pids: s.pids_stats?.current,
      pidsLimit: s.pids_stats?.limit,
      cpuTotal: s.cpu_stats?.cpu_usage?.total_usage,
      onlineCpus: s.cpu_stats?.online_cpus,
      networks: s.networks ? Object.keys(s.networks) : null,
      keys: Object.keys(s),
    };
    await e.exec(c.Id, ['sh', '-c', 'echo persisted > /root/home-file; echo persisted > /etc/rootfs-file']);
    const bg = await e.execStream(c.Id, ['sh', '-c', 'exec sleep 1000'], { tty: false });
    t = performance.now();
    await e.stop(c.Id, 5);
    R.stopMs = Math.round(performance.now() - t);
    R.execAfterStop = await e.execInspect(bg.execId).then((x) => ({ running: x.Running, exitCode: x.ExitCode }), (err) => err.message.slice(0, 120));
    t = performance.now();
    await e.start(c.Id);
    R.restartMs = Math.round(performance.now() - t);
    const st = await e.exec(c.Id, ['sh', '-c', 'cat /root/home-file /etc/rootfs-file; command -v ping; ls /root/work']);
    R.stateAfterRestart = st.stdout.trim().split('\n');
  }

  // --- 7. shared folder ownership ---
  {
    await e.exec(c.Id, ['sh', '-c', 'echo by-root > /shared/work/by-root.txt; mkdir -p /shared/work/dir-by-root; su tester -c "echo by-tester > /tmp/t.txt" ; cp /tmp/t.txt /shared/work/copied.txt; chown tester:tester /shared/work/copied.txt; echo appended >> /shared/work/from-host.txt']);
    const hostView = fs.readdirSync(shared).map((n) => {
      const st = fs.statSync(path.join(shared, n));
      return `${n} uid=${st.uid} gid=${st.gid}`;
    });
    const inView = await e.exec(c.Id, ['sh', '-c', 'ls -ln /shared/work; id tester']);
    R.sharedOwnership = { hostUid: os.userInfo().uid, hostView, containerView: inView.stdout.trim().split('\n') };
    let canDelete = true;
    try {
      fs.rmSync(path.join(shared, 'dir-by-root'), { recursive: true });
      fs.rmSync(path.join(shared, 'by-root.txt'));
    } catch (err) {
      canDelete = err.code;
    }
    R.sharedOwnership.hostUserCanDeleteRootFiles = canDelete;
  }

  // --- 2. capability matrix for apt/dpkg (fresh container per variant, no volumes) ---
  R.capsMatrix = {};
  const variants = { chosen: CAPS };
  for (const cap of ['SETFCAP', 'FOWNER', 'CHOWN', 'DAC_OVERRIDE', 'SETUID', 'FSETID', 'KILL']) variants[`without ${cap}`] = CAPS.filter((x) => x !== cap);
  for (const [label, caps] of Object.entries(variants)) {
    const name = `${PREFIX}caps-${label.replace(/\W+/g, '-').toLowerCase()}`;
    await e.remove(name).catch(() => {});
    const sp = botComputerSpec({ isPodman: e.isPodman });
    sp.HostConfig.CapAdd = caps;
    const cc = await e.createContainer(name, sp);
    await e.start(cc.Id);
    const out = await e.exec(cc.Id, ['sh', '-c', 'export DEBIAN_FRONTEND=noninteractive; apt-get update -qq >/tmp/u.log 2>&1; u=$?; apt-get install -y -qq --no-install-recommends sudo iputils-ping libcap2-bin >/tmp/i.log 2>&1; i=$?; echo "update=$u install=$i"; [ $i = 0 ] || grep -iE "error|fail|denied|not permitted" /tmp/i.log /tmp/u.log | head -3; [ $u = 0 ] || tail -2 /tmp/u.log']);
    R.capsMatrix[label] = out.stdout.trim().split('\n');
    await e.remove(cc.Id);
  }

  // --- 8. Podman: API service restart while an exec runs ---
  if (e.isPodman) {
    const bg = await e.execStream(c.Id, ['sh', '-c', 'exec sleep 1000'], { tty: false });
    const pid = (await e.execInspect(bg.execId)).Pid;
    stopService();
    await new Promise((r) => setTimeout(r, 1000));
    const stop2 = await ensurePodmanService();
    const e2 = await connect('podman');
    const ps = await e2.exec(c.Id, ['sh', '-c', 'ps -eo pid,args --no-headers | grep "sleep 1000" | grep -v grep || echo none']);
    R.podmanServiceRestart = { execPid: pid, processAfterServiceRestart: ps.stdout.trim(), oldExecInspect: await e2.execInspect(bg.execId).then((x) => ({ running: x.Running }), (err) => err.message.slice(0, 120)) };
    await e2.exec(c.Id, ['sh', '-c', 'pkill -f "sleep 1000"; true']);
    await e2.remove(c.Id);
    await e2.removeVolume(HOME);
    stop2();
  } else {
    await e.remove(c.Id);
    await e.removeVolume(HOME);
    stopService();
  }
  fs.rmSync(shared, { recursive: true, force: true });
  fs.mkdirSync(path.join(REPO, 'research/results'), { recursive: true });
  fs.writeFileSync(path.join(REPO, `research/results/engine-${engineName}.json`), JSON.stringify(R, null, 2));
  console.log(JSON.stringify(R, null, 2));
}
