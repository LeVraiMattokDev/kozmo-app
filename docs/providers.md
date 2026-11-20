# Providers and bot computers

How Kozmo runs Claude Code, Codex, OpenCode, Pi and Gemini CLI inside a bot's computer, how each signs in, and how a bot computer is built on Docker and Podman. The manifests in `src/main/providers/` and the code in `src/main/computers/` and `src/main/connections/` implement what is written here; `docs/ARCHITECTURE.md` is the contract.

First verified on 2026-11-19 on Linux x86_64 (Debian 13, kernel 6.12) with Docker Engine 26.1.5 (rootful) and Podman 5.4.2 (rootless), Node 24.22.3, `@agentclientprotocol/sdk` 2.8.0. No real account, token or API key was used, and no sign-in was completed.

Every statement is marked:

- **[tested]**: observed on that machine. Where a test in this repository proves it, the test is named (`tests/containers/…` run against real engines with `npm run test:containers`; `tests/unit/…`). Other [tested] facts come from the research run of 2026-11-19.
- **[docs]**: taken from the vendor's documentation or shipped source. Not exercised.
- **[unverified]**: needs a real account or a platform that was not available; says what is unknown.

## Summary

| | Claude Code | Codex | OpenCode | Pi | Gemini CLI |
| --- | --- | --- | --- | --- | --- |
| ACP command | `claude-agent-acp` | `codex-acp` | `opencode acp` | `pi-acp` | `gemini --acp` |
| Package (verified) | `@agentclientprotocol/claude-agent-acp` 0.109.0, bundles Claude Code 2.1.328 | `@agentclientprotocol/codex-acp` 2.8.0 + `@openai/codex` 0.170.0 | `opencode-ai` 1.19.6 (native) | `@earendil-works/pi-coding-agent` 1.5.2 + `pi-acp` 0.0.34 (community adapter) | `@google/gemini-cli` 0.69.0 (native) |
| Signed out in a container | prompt fails: not signed in [tested: `providers.test.ts`] | `session/new` fails: not signed in [tested] | answers with free models [tested: real OpenCode test] | `session/new` fails [tested] | `session/new` fails [tested] |
| Subscription sign-in | `claude setup-token` in a TTY, prints a 1-year token | `codex login --device-auth` (device code) | `opencode auth login` TTY menu: ChatGPT, Copilot, OpenCode Zen; **no Claude subscription** | `pi auth login <provider> --no-browser` in a TTY: Claude, ChatGPT, Copilot | interactive `gemini` in a TTY; not possible over ACP |
| Credential delivery | `env` (`CLAUDE_CODE_OAUTH_TOKEN`) | `shared-file` `~/.codex/auth.json` | `shared-file` `~/.local/share/opencode/auth.json` | `shared-file` `~/.pi/agent/auth.json` | `copied-file` `~/.gemini/oauth_creds.json` |
| API key | `ANTHROPIC_API_KEY` | `OPENAI_API_KEY` + ACP `authenticate` | by prefix: Anthropic, OpenAI, OpenRouter, Gemini | by prefix, same | `GEMINI_API_KEY` |
| Models | `configOptions` | `configOptions` + `models` | `configOptions` | `configOptions` + `models` | `models` only; chosen with `GEMINI_MODEL` |
| Brief | ACP `systemPrompt` (append) | ACP `systemPrompt` (append) | `~/.config/opencode/AGENTS.md` | `~/.pi/agent/APPEND_SYSTEM.md` | `~/.gemini/GEMINI.md` |
| Autonomy in a container | ask, auto-edit, full (session modes) | full only | ask, auto-edit, full (`OPENCODE_PERMISSION`) | full only | ask, auto-edit, full (session modes) |
| `session/load` | yes [tested] | yes, after `authenticate` [tested] | yes, full replay [tested] | yes [tested] | advertised; [unverified] for a completed turn |

On a local computer the same agents run from the person's own installation (the manifests name the programs and the `npm install -g` line to suggest), with their own sign-in; the brief goes to `AGENTS.md` (Gemini: `GEMINI.md`) in the bot's folder, never to the person's global files.

## How agents run in a bot computer

Kozmo starts the agent with an exec (piped stdio, no TTY) through the pid-file wrapper, with this environment besides the container's (`PATH=/opt/kozmo/bin:…`, `HOME=/root`, `LANG=C.UTF-8`): the manifest's runtime environment, the autonomy level's environment, the model variable where the model is chosen per process, and the connection's secret. `initialize` declares `fs.readTextFile`, `fs.writeTextFile`, `terminal` and `elicitation.url`. All five agents answer protocol version 1 on both engines and **exit by themselves when their stdin is closed** [tested].

Session mode is set with `session/set_mode` on every new and loaded session [tested: `providers.test.ts`, Claude Code with `bypassPermissions` and `default`]. Model choice uses `session/set_config_option` on the `model` option when the bot has one [tested with the fake agent: `agents.test.ts`].

---

## Claude Code

**Entry point.** Claude Code has no ACP mode of its own; the maintained adapter is `@agentclientprotocol/claude-agent-acp` (Node ≥ 22). Its dependency `@anthropic-ai/claude-agent-sdk` carries the Claude Code binary (356 MB), which is also the `claude` CLI used for sign-in [tested]. `@zed-industries/claude-agent-acp` and `@zed-industries/claude-code-acp` are deprecated in its favour [tested].

**Auth methods** in `initialize` are terminal methods (`claude-ai-login`, `console-login`; with `NO_BROWSER` set, `claude-login`): the ids change with the environment, so Kozmo never relies on them [tested]. Signed out, `session/new` succeeds and the prompt fails with `-32000 Authentication required` [tested: `providers.test.ts`].

**Subscription.** `claude setup-token` ("long-lived (1-year) auth token") needs a TTY: in a plain exec it prints nothing [tested]. In the sign-in terminal it shows a `claude.com/cai/oauth/authorize?…&scope=user%3Ainference…` link and a "Paste code here" box [tested: `providers.test.ts` detects the link]. It cuts the link at the terminal's width and prints it as a terminal hyperlink, and prints the token on one line only when the terminal is wide: Kozmo reads the hyperlink and runs it in a 1000-column hidden terminal [tested: `signin-flow.test.ts`, `connections.spec.ts`]. A wrong code makes it print `OAuth error: …`, which ends the sign-in with that text [tested against Claude's server with a made-up code]. The printed token (`sk-ant-oat01-…`) is used through `CLAUDE_CODE_OAUTH_TOKEN` [docs: code.claude.com/docs/en/authentication]. Kozmo takes it from the terminal output only when it is complete and on one line; otherwise the person pastes it (`connections.setSubscriptionToken`) [unverified with a real account: how the token is laid out on screen].

**API key.** `ANTHROPIC_API_KEY` [tested]. With an obviously fake key the session is created and its mode set; the model call fails [tested: `providers.test.ts`].

**Checking.** ACP `auth/status` and `claude auth status --json` report `authenticated` for any token, real or not [tested with a fake token]. Kozmo's local-computer check runs `claude auth status --json` (exit 0 when signed in) [tested in research].

**Models.** `configOptions` `model`: `default`, `opus`, `fable`, `sonnet`, `haiku`; also `effort`, `fast`, `mode` [tested]. Whether the list grows with the account is [unverified].

**Brief.** `systemPrompt` with `append` is accepted [tested]; whether the model follows it is [unverified].

**Permissions.** Modes `default`, `acceptEdits`, `plan`, `auto` (the default of a new session), `bypassPermissions`; Kozmo maps `ask` → `default`, `auto-edit` → `acceptEdits`, `full` → `bypassPermissions` and sets it explicitly. As root, `bypassPermissions` is refused ("Mode bypassPermissions is not available in this session") unless `IS_SANDBOX=1` is set, which Kozmo sets in containers only [tested]. `session/request_permission` from Claude Code needs a model to observe [unverified].

**Resume.** `session/load` replays the user's messages after a restart; unknown ids give `-32002` [tested].

**Container notes.** `DISABLE_AUTOUPDATER=1` (read-only install) and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` [docs]. Install 431 MB; first-start home 152 KB [tested].

---

## Codex

**Entry point.** `@agentclientprotocol/codex-acp` (TypeScript, starts the Codex app server), with `@openai/codex` and its native binary (408 MB) [tested]. `@zed-industries/codex-acp` is deprecated [tested].

**Auth methods.** `api-key` (with `_meta: {"api-key": {"provider": "openai"}}`), `chat-gpt` (hidden when `NO_BROWSER` is set) and `chat-gpt-device-code` (only when the client declares `elicitation.url`) [tested]. Signed out, `session/new` fails with `-32000` [tested: `providers.test.ts`].

**Subscription.** `codex login --device-auth` prints the link `https://auth.openai.com/codex/device` and a one-time code and works without a TTY [tested: `providers.test.ts` detects both]. Over ACP, `authenticate` with the device-code method sends a URL-mode `elicitation/create` with the same link [tested]; Kozmo shows such links in the transcript. Device sign-in must be allowed in ChatGPT's security settings [docs: developers.openai.com/codex/auth]. Plain `codex login` waits on `localhost:1455`, which a browser on the host cannot reach [tested].

**Credential.** `~/.codex/auth.json` under `CODEX_HOME`, refreshed by Codex during use [docs]. Writes follow a symlinked `auth.json` and the lock file lands next to the target [tested with an API-key login], which is why Codex uses the shared auth volume. Whether ChatGPT token refreshes also write through the link is [unverified].

**API key.** `OPENAI_API_KEY` in the environment, **then** ACP `authenticate` with the API-key method; without it `session/new` still fails [tested]. Kozmo finds the method by its `_meta` declaration [tested: `providers.test.ts`, the fake key reaches OpenAI, which answers 401].

**Checking.** `codex login status` exits 1 even with `OPENAI_API_KEY` set; no ACP `auth/status` [tested].

**Models.** `configOptions` `model` (`gpt-6.2-sol` … `gpt-5.5`), `reasoning_effort`, and the unstable `models` field [tested with a fake key]. Whether a plan narrows the list is [unverified].

**Brief.** `systemPrompt` (append) accepted [tested]; effect [unverified]. History lives in `~/.codex/sessions` and several SQLite files, so only `auth.json` is shared between bots [tested].

**Permissions.** Modes `read-only`, `workspace-write`, `agent`, `agent-full-access` [tested]. Codex's sandbox (bubblewrap) cannot create namespaces in a bot computer ("No permissions to create a new namespace"), so every mode but `agent-full-access` would fail to run commands: a Codex bot in a container is `full` only, and Kozmo refuses other levels there [tested: research; `providers.test.ts` checks the refusal]. On a local computer `ask` → `read-only`, `auto-edit` → `agent`, `full` → `agent-full-access` [unverified: needs a model]. Note: rootless Podman's seccomp profile allows user namespaces, so bubblewrap might work there [unverified].

**Resume.** `session/load` works after a restart, but only after `authenticate` [tested].

**Container notes.** First start writes 107 MB into `~/.codex` (system skills, a plugins clone) [tested]. Install 425 MB [tested].

---

## OpenCode

**Entry point.** Native `opencode acp` [tested]. The npm package installs AVX2 and baseline builds; the bootstrap keeps the one the CPU runs [tested].

**Works signed out.** OpenCode's free models (`opencode/big-pickle` and others) answer without any account [tested: `KOZMO_TEST_REAL_OPENCODE=1`, on Docker and Podman: a real conversation where the bot ran `echo kozmo-real > /root/real.txt` with its shell tool and replied "DONE"]. "Connected" for OpenCode therefore means "a provider beyond the free models has a credential".

**Auth method.** `opencode-login` returns `{}` immediately and does nothing; the CLI is the way [tested].

**Subscription.** `opencode auth login` is a TTY menu ("Select provider") [tested: `providers.test.ts`]: OpenAI (ChatGPT headless device code), GitHub Copilot, OpenCode Zen/Go; Anthropic and Google are API key only, so **a Claude subscription cannot be used with OpenCode** [tested]. Credentials in `~/.local/share/opencode/auth.json`; writes follow a symlink [tested with an API key]. `OPENCODE_AUTH_CONTENT` can carry the whole credential JSON [tested]; whether OAuth entries passed that way refresh is [unverified].

**API key.** The provider's usual variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, …) [tested]; Kozmo picks it from the key's prefix.

**Checking.** `opencode auth list` always exits 0 [tested]; Kozmo checks that the shared file exists.

**Models.** `configOptions` `model` (`provider/model`, default `opencode/big-pickle`) and `mode` (`build`, `plan`) [tested].

**Brief.** `systemPrompt` is not advertised and was not followed [tested, weak evidence]. Kozmo writes `~/.config/opencode/AGENTS.md`: with it, the free model read `~/MEMORY.md` before acting, as the brief asks [tested: real OpenCode test, the transcript starts with a `read` of `/root/MEMORY.md`].

**Permissions.** Configuration, not ACP modes. `OPENCODE_PERMISSION` per process works: with `{"edit":"ask","bash":"ask",…}` the agent sends `session/request_permission` before running a command, with options `once`, `always`, `reject`, and runs it after "once" [tested: real OpenCode test with autonomy `ask`]. Mapping: `ask` → edit and bash ask, `auto-edit` → edit allow, bash ask, `full` → allow.

**Resume.** `session/load` replays the whole turn; unknown ids give `-32603` [tested].

**Container notes.** First start installs a plugin with npm into `~/.config/opencode` (64 MB); Kozmo points `npm_config_cache` at `/tmp` so npm's cache (111 MB) stays out of the home [unverified that it suffices]. `OPENCODE_DISABLE_AUTOUPDATE=true`.

---

## Pi

**Entry point.** Pi has no ACP mode (`--mode acp` is refused); the adapter is the community `pi-acp` (one maintainer, on an older ACP SDK, protocol 1 negotiated fine) [tested]. `@mariozechner/pi-coding-agent` is deprecated in favour of `@earendil-works/pi-coding-agent` [tested].

**Signed out**, `session/new` fails with `-32000` and data that includes the terminal-login command [tested: `providers.test.ts`].

**Subscription.** `pi auth login <provider> --no-browser` needs a TTY [tested]. Kozmo's sign-in terminal first asks which account (Claude subscription, ChatGPT, GitHub Copilot) [tested: `providers.test.ts` chooses ChatGPT and gets the device link and code]. With `anthropic` it shows a Claude authorize link and asks for the code [tested up to the paste prompt]. Credentials in `~/.pi/agent/auth.json`; writes follow a symlink [tested with an API key]; concurrent refreshes are locked with `proper-lockfile` [unverified].

**API key.** Provider variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, …) [tested with Anthropic]; Kozmo picks it from the key's prefix.

**Checking.** `pi auth check --provider X --json` (exit 0 ready, 1 not configured, 2 invalid) [tested]; Kozmo checks the shared file.

**Models.** `configOptions` `model`, `thought_level`, and `models` [tested].

**Brief.** `systemPrompt` is accepted silently but the adapter cannot pass it [docs: README]. Kozmo writes `~/.pi/agent/APPEND_SYSTEM.md` [docs: Pi's configuration docs]; its effect is [unverified].

**Permissions.** None: no `session/request_permission`, the ACP modes are thinking levels [tested; docs: pi-acp README]. A Pi bot is always `full`, on both kinds of computer.

**Resume.** `session/load` works [tested].

**Container notes.** Pi downloads `fd` when it is missing; the tools volume ships it [tested]. Install 167 MB [tested].

---

## Gemini CLI

**Entry point.** Native `gemini --acp` [tested].

**Signed out**, `session/new` fails with `-32000 Gemini API key is missing or not configured` [tested: `providers.test.ts`].

**Subscription.** Over ACP, `authenticate` with `oauth-personal` writes the sign-in prompt onto stdout, which breaks the protocol; Kozmo never calls it [tested]. In a TTY, `gemini` (in a working folder, with `NO_BROWSER=true`) asks how to authenticate and prints a Google link and "Enter the authorization code" [tested: `providers.test.ts` up to the question]. The credential is `~/.gemini/oauth_creds.json`, rewritten **by rename** on every refresh, which would replace a symlink with a file [docs: the shipped bundle]: so Gemini uses a copied file per bot, with `settings.json` `security.auth.selectedType = oauth-personal`. Whether copies keep refreshing independently is [unverified]; Google refresh tokens are not rotated on use [docs].

**API key.** `GEMINI_API_KEY` [tested: `providers.test.ts`, the fake key reaches Google].

**Checking.** No command and no `auth/status` [tested]; Kozmo checks that the credential is stored.

**Models.** Only the unstable `models` field (`auto`, `gemini-3.1-pro-preview`, …) [tested]; per-session `session/set_model` is [unverified], so Kozmo chooses the model per process with `GEMINI_MODEL` [docs].

**Brief.** `systemPrompt` is not advertised [tested]; Kozmo writes `~/.gemini/GEMINI.md` [docs]; effect [unverified].

**Permissions.** Modes `default`, `autoEdit`, `yolo`, `plan`. In an untrusted folder `autoEdit` and `yolo` are refused ("Cannot enable privileged approval modes in an untrusted folder"); `GEMINI_CLI_TRUST_WORKSPACE=true` allows them [tested].

**Resume.** `session/load` of a session whose only turn failed is refused although a chat file exists [tested]; Kozmo then replays the transcript into a new session.

**Container notes.** The package has no `vendor/ripgrep`; the bootstrap links the shared `rg` where Gemini looks [tested]. Install 101 MB [tested].

---

## Connections

Facts behind the design:

- No agent validates a credential before using it: every check reports "signed in" for a fake token or key [tested]. Kozmo's check only says a credential is in place; a connection becomes `verified` after the first successful turn [tested: `tests/unit/main/connections.test.ts`].
- OAuth refreshes rewrite credential files for Codex, OpenCode, Pi and Gemini [docs]; Claude's setup token is never rewritten [docs].
- Codex replaces a symlinked `auth.json` with a file of its own when a ChatGPT sign-in completes (it writes a new file and renames it) [tested: `codex login --device-auth` against a local stand-in for the sign-in server]; Kozmo then moves that file to the shared volume and links again (`KEEP_SHARED_CREDENTIAL`) [tested: `keep-credential.test.ts`]. OpenCode and Pi write through the link with API-key logins [tested]; Gemini replaces its file by rename [docs].
- Each agent keeps its sessions next to its credentials, so whole config folders are never shared between bots [tested].

| Delivery | Providers | Where the secret is at rest | How it reaches the agent | Who in a computer can read it |
| --- | --- | --- | --- | --- |
| `env` (API keys, Claude token) | all (keys), Claude Code (subscription) | Kozmo's database, encrypted with the OS keychain (`safeStorage`), or with a key file where a Linux desktop has no keyring | environment of each agent exec (not the container's environment, not command lines) | root in that bot's computer, through the agent's `/proc/<pid>/environ` |
| `shared-file` | Codex, OpenCode, Pi | the provider's auth volume on the engine, as the agent wrote it (plain file) | a symlink in each bot's home to the volume, mounted only in that provider's bots; a file the agent wrote over the link (Codex saves by rename) is moved to the volume after sign-in, before each agent start and after each turn | root in any bot of that provider |
| `copied-file` | Gemini CLI | Kozmo's database, encrypted with the OS keychain | written with mode 0600 into each Gemini bot's home before its agent starts | root in that bot's computer |

Sign-in sessions run in a short-lived container like a bot's (hardened, tools volume read-only, the provider's auth volume when it has one), are cancellable, and the container is removed whatever happens [tested: `providers.test.ts` checks it is gone after each cancel]. Disconnect deletes the keychain copy, empties the auth volume, removes copied files from every bot of the provider (with a helper container for stopped ones) and stops that provider's agents [tested: `connections.test.ts`].

---

## The bot computer

### Base image and tools volume

**Base image: `docker.io/library/buildpack-deps:trixie`**, pinned by its multi-arch digest in `computer/versions.json`: git, curl, wget, gcc, make, python3, xz, unzip, ssh client, glibc 2.41; no `apt-get` at creation; the bot installs more with `apt-get` [tested: `computer.test.ts` installs `tree`]. 1.02 GB; the pull took 15 to 34 s here [tested].

**Tools volume** (`computer/bootstrap.sh`, run in an installer container with the volume read-write; bots mount it read-only at `/opt/kozmo`):

```
/opt/kozmo/
  bin -> bins/<time>           atomically switched set of shims: node npm npx tini rg jq fd claude claude-agent-acp codex codex-acp opencode pi pi-acp gemini
  node/<version>-<arch>/       Node.js (SHA-256 from versions.json), node/current
  tools/<id>-<ver>-<arch>/     tini, ripgrep, jq, fd (SHA-256 per architecture)
  agents/<id>/<hash>/          npm ci of computer/agents/<id>/package-lock.json, agents/<id>/current
  .kozmo-fingerprint           hash of the app's computer/ folder, written by Kozmo after success
```

- Verified downloads (SHA-256) and `npm ci --ignore-scripts` with lockfile integrity [tested].
- Idempotent and resumable: each component is built in `.staging/` and renamed into place; an interrupted run resumes [tested]. A `flock` serialises runs on one volume; in one Kozmo process concurrent needs share one run [tested: `computer.test.ts` prepares two computers at once on an empty volume].
- Kozmo runs the bootstrap only when the fingerprint differs (a no-op run costs 10 to 20 s) [tested]. While any bot computer runs, it passes `--no-prune` so nothing a running agent uses is removed, and prunes later with `--prune-only` [tested: script; pruning under load is not exercised by a test].
- 1.52 GB; cold bootstrap about 40 s on a fast link [tested].

### Container

The spec (`src/main/computers/container/spec.ts`) [tested on both engines: `computer.test.ts`]:

- `Entrypoint: /opt/kozmo/bin/tini -s --`, `Cmd: sleep infinity`, `WorkingDir /root`, hostname `computer`.
- Mounts: home volume at `/root`, tools volume read-only at `/opt/kozmo`, the provider's auth volume (named after the installation and the provider) at `/opt/kozmo-auth/<provider>`, shared folders at `/shared/<name>`, a 1 MB tmpfs at `/run/kozmo` for pid files.
- `CapDrop: ALL` + the nine capabilities; inside, `CapEff 00000000800004fb`, `NoNewPrivs 1`, `Seccomp 2`, PID 1 `tini`, uid 0.
- Limits: memory = swap (half of this machine, 1 to 8 GiB), pids 2048, CPUs on Docker only; `memory.max` and `pids.max` inside match.
- Docker: `NetworkMode: bridge` and a small json-file log; Podman: network left to its rootless default.

Probes a bot cannot get past [tested on both engines: `computer.test.ts`]: no engine socket, no host home, no `mount`, no `mknod`, no `chroot`, read-only tools, read-only `/proc/sys`, no network administration, no raw sockets, no kernel memory. Docker refuses new user namespaces; **Podman's default seccomp profile allows them** [tested]; they grant nothing outside the container.

Why these capabilities [tested: research matrix, identical on both engines]: without `CHOWN`, `DAC_OVERRIDE`, `SETUID` (and `SETGID`) `apt-get` fails; `FOWNER`, `FSETID`, `SETFCAP`, `KILL`, `NET_BIND_SERVICE` are Docker defaults that maintainer scripts and dev servers use. `no-new-privileges` breaks `sudo` from a non-root user, which a root bot does not need [tested].

### Engine behaviour

- Exec with piped stdio: stdout and stderr arrive in 8-byte-header frames (`[stream, 0, 0, 0, size]`); half-closing the socket gives the process EOF [tested: `engine.test.ts`, `tests/unit/main/engine/mux.test.ts`]. Both engines answer the exec start with `101 UPGRADED` [tested]; Kozmo's client writes the request itself and accepts `200` too.
- An exec'd process is a session and group leader (pgid = pid) on both engines, and `ExecInspect.Pid` is a host pid [tested]: hence the pid-file wrapper and group kill.
- When the client goes away the engine closes the process's stdin; a process that ignores stdin keeps running [tested]. The lifeline exec turns that into a clean end of everything the Kozmo instance started [tested: `agents.test.ts` kills a Kozmo process with SIGKILL and checks that the agent and an extra `sleep` are gone, with their pid files].
- Exec with a TTY gives a raw stream; resize works (Docker answers 200, Podman 201); Podman applies a size sent right after start late, so Kozmo waits for the first resize before input [tested: `computer.test.ts`].
- Stop and start keep the home **and** the container's filesystem; reset (recreate) loses installed packages [tested: `computer.test.ts`]. Killing the container's `sleep` stops it; Kozmo starts it again on the next operation [tested].
- Stats: memory, limit, pids, CPU on both; Podman omits the pid limit and reports much smaller memory under rootless cgroupfs [tested].
- Engine restart: Podman's API service is just a process; when it is restarted, containers and their processes keep running and Kozmo reconnects [tested: `engine.test.ts`]. Docker stops containers when the daemon stops unless `live-restore` is on [docs]; restarting `dockerd` needs root and was not tested [unverified].
- API versions: Docker 26 reports 1.45, Podman's compatibility layer 1.41 [tested]; Docker 29 raised its minimum to 1.44 [docs], hence the negotiation.
- Podman differences: `HostConfig.Init: true` fails without `catatonit` (hence `tini`); `inspect` shows capabilities relative to Podman's defaults; exec resize answers 201; archive stat headers differ; exec inspect after the container is gone answers 500; pulling by digest needs the `tag` parameter left out [tested].

### Shared folders and ownership

| | Host file seen inside | File created by container root, on the host |
| --- | --- | --- |
| Docker rootful | the host uid | **uid 0** |
| Podman rootless | uid 0 | the user |

On a rootful engine on Linux (Docker, or Podman as root) Kozmo walks each read-write shared folder after each turn and before stopping, with the tools volume's Node.js (a `find` on the bot's `PATH` could be the bot's own), without following links or leaving the folder's file system: what belongs to uid 0 is handed to the person and set-user and set-group bits of files are cleared [tested: `computer.test.ts` checks the host owner on both engines; `escape.test.ts` checks that programs made set-user as root, as another uid and set-group root lose those bits on Docker; Podman as root untested]. Rootless engines, Docker Desktop and Podman machines need nothing (root in the computer is the person there). A rootful engine cannot stop root in the computer from leaving such a program between two clean-ups, so a read-write share on a rootful engine is only as safe as the bot [tested: the window exists by construction]. Before every start Kozmo checks that each shared folder still resolves to the real path recorded when it was shared, and covers Kozmo's data and engine socket folders inside a share with an empty read-only tmpfs (`notmpcopyup` on Podman, whose tmpfs otherwise copies in what it covers) [tested on both engines: `escape.test.ts`]. Read-only folders refuse writes [tested]. Changing shared folders recreates the container from a saved image of it, so installed packages survive [tested].

### Engine discovery

Order: the person's setting (never replaced), `DOCKER_HOST`, the Docker CLI's current context, then the platform defaults [tested: `tests/unit/main/engine/discovery.test.ts` with fake environments and fake sockets; Linux Docker and Podman sockets tested for real]:

| Platform | Engine | Socket or pipe | Source |
| --- | --- | --- | --- |
| Linux | Docker Engine | `/var/run/docker.sock` | **tested** |
| Linux | Docker rootless | `$XDG_RUNTIME_DIR/docker.sock` | docs |
| Linux | Podman rootless | `$XDG_RUNTIME_DIR/podman/podman.sock` | docs; the same API **tested** on a socket started by `podman system service` |
| Linux | Podman system | `/run/podman/podman.sock` | docs |
| Linux | Docker Desktop | `~/.docker/desktop/docker.sock` (context `desktop-linux`) | docs |
| Linux, macOS | Rancher Desktop | `~/.rd/docker.sock` | docs |
| Linux, macOS | Colima | `~/.colima/default/docker.sock` (older: `~/.colima/docker.sock`) | docs |
| macOS | Docker Desktop | `~/.docker/run/docker.sock` | docs |
| macOS | OrbStack | `~/.orbstack/run/docker.sock` | docs |
| macOS | Podman machine | `$TMPDIR/podman/podman-machine-default-api.sock` | docs |
| macOS | any | `/var/run/docker.sock` | docs |
| Windows | Docker Desktop, Rancher Desktop, Podman API forwarding | `\\.\pipe\docker_engine` | docs |
| Windows | Podman machine | `\\.\pipe\podman-machine-default` | docs |

Node accepts a named pipe as a socket path [docs: Node.js `net`]; Windows was not available [unverified]. A socket this user may not use is reported with the fix ("add yourself to the docker group") [tested with a fake socket]. Engines in Windows-containers mode and engines outside Kozmo's API range are reported as unusable [tested with fake sockets].

---

## What remains unverified without real accounts or other platforms

- Each subscription actually working from a bot computer: Claude Code with `CLAUDE_CODE_OAUTH_TOKEN`, Codex with a ChatGPT `auth.json`, Pi and OpenCode with their OAuth logins, Gemini with a copied Google credential. Also how `claude setup-token` lays the token out on screen (Kozmo falls back to a pasted token).
- Refreshes under sharing: whether ChatGPT, Copilot and Claude refreshes write through the symlinks, and whether two bots refreshing at once stay consistent; whether copied Gemini credentials keep refreshing.
- `session/request_permission` from Claude Code, Codex and Gemini (needs a working model); Codex `ask` and `auto-edit` on a local computer; whether Codex's sandbox works on rootless Podman.
- Whether `systemPrompt` (Claude Code, Codex), `APPEND_SYSTEM.md` (Pi) and `GEMINI.md` (Gemini) change what the model does (OpenCode's `AGENTS.md` does).
- Gemini `session/load` of a completed turn and per-session model choice; model lists as real accounts see them.
- Docker daemon restarts, Docker Desktop, OrbStack, Colima, Podman machines, Windows named pipes and Windows path translation for shared folders.
