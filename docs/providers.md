# Providers and bot computers: research findings

Verified on 2026-11-19 on Linux x86_64 (Debian 13, kernel 6.12) with Docker Engine 26.1.5 (rootful) and Podman 5.4.2 (rootless), Node 24.22.3, `@agentclientprotocol/sdk` 2.8.0. Every agent ran signed out, inside a hardened bot computer, started through the engine's HTTP API. No real account, token or API key was used and no sign-in was completed.

Every statement is marked:

- **[tested]**: observed here; the script that proves it is named, and its raw output is in `research/results/`.
- **[docs]**: taken from the vendor's own documentation or shipped source, with the link or file. Not exercised here.
- **[unverified]**: needs a real account or a working model; says what is still unknown.

Scripts live in `research/` (see `research/README.md`). The bootstrap and the pinned versions live in `computer/`.

## Summary

| | Claude Code | Codex | OpenCode | Pi | Gemini CLI |
| --- | --- | --- | --- | --- | --- |
| ACP command | `claude-agent-acp` | `codex-acp` | `opencode acp` | `pi-acp` | `gemini --acp` |
| Package (version verified) | `@agentclientprotocol/claude-agent-acp` 0.109.0, bundles Claude Code 2.1.328 | `@agentclientprotocol/codex-acp` 2.8.0 + `@openai/codex` 0.170.0 | `opencode-ai` 1.19.6 (native) | `@earendil-works/pi-coding-agent` 1.5.2 + `pi-acp` 0.0.34 (community adapter) | `@google/gemini-cli` 0.69.0 (native) |
| Subscription sign-in in a container | `claude setup-token` in a TTY: open URL, paste code, a token is printed | ChatGPT device code: over ACP (`authenticate` `chat-gpt-device-code`), or `codex login --device-auth` (no TTY needed) | ChatGPT (device code), Copilot, OpenCode Zen/Go in the `opencode auth login` TTY. **No Claude subscription** (Anthropic is API key only) | `pi auth login <provider> --no-browser` in a TTY: Anthropic (copy code), OpenAI Codex (device code), Copilot | Interactive `gemini` in a TTY with `NO_BROWSER=true`: open URL, paste code. Not possible over ACP |
| Long-lived token | **Yes**: 1-year `CLAUDE_CODE_OAUTH_TOKEN` | Only for ChatGPT Enterprise (`CODEX_ACCESS_TOKEN`) | `OPENCODE_AUTH_CONTENT` injects the whole credential JSON | `ANTHROPIC_OAUTH_TOKEN` exists [unverified with a Claude token] | No |
| Credential location | `~/.claude/.credentials.json` (`CLAUDE_CONFIG_DIR`) or env | `~/.codex/auth.json` (`CODEX_HOME`), refresh rewrites it | `~/.local/share/opencode/auth.json` (`XDG_DATA_HOME`) | `~/.pi/agent/auth.json` (`PI_CODING_AGENT_DIR`) | `~/.gemini/oauth_creds.json` (`GEMINI_CLI_HOME`), rewritten by rename on refresh |
| Sign-in check | ACP `auth/status`; `claude auth status --json` | `codex login status` | `opencode auth list` | `pi auth check --provider X --json` | none; file exists, or `session/new` succeeds |
| Models | `configOptions` (category `model`) | `configOptions` + unstable `models` | `configOptions` | `configOptions` + unstable `models` | unstable `models` only |
| Brief over ACP | `systemPrompt` (append and override) | `systemPrompt` (append) | no: `~/.config/opencode/AGENTS.md` | no: `~/.pi/agent/APPEND_SYSTEM.md` | no: `~/.gemini/GEMINI.md` |
| Permission modes | `default` / `acceptEdits` / `bypassPermissions` (+ `plan`, `auto`) | `read-only` / `workspace-write` / `agent` / `agent-full-access`; only full access works in a container | config `permission` (ask / allow / deny), not a mode | none: always full autonomy | `default` / `autoEdit` / `yolo` (+ `plan`), needs a trusted folder |
| `session/load` after restart | yes [tested] | yes [tested] | yes, full replay [tested] | yes [tested] | advertised; [unverified] |
| Initialize time in the container | 0.6 to 1.4 s | 1.0 to 1.2 s | 1.4 s | 0.3 s | 2.1 s |

Recommended connection per provider (detail in [Connections design](#connections-design)):

| Provider | Subscription connection | API-key connection |
| --- | --- | --- |
| Claude Code | **Token in the keychain**: run `claude setup-token`, keep the printed token, inject `CLAUDE_CODE_OAUTH_TOKEN` | `ANTHROPIC_API_KEY` |
| Codex | **Shared auth volume**: one `auth.json` per Codex connection, symlinked into each bot's `~/.codex` | `OPENAI_API_KEY`, then ACP `authenticate` `api-key` |
| OpenCode | **Shared auth volume** for OAuth providers (ChatGPT, Copilot) | `OPENCODE_AUTH_CONTENT` or the provider's own variable |
| Pi | **Shared auth volume** (`~/.pi/agent/auth.json` symlinked) | provider variable, for example `ANTHROPIC_API_KEY` |
| Gemini CLI | **Copied credential file**: keep `oauth_creds.json` in the keychain and write a copy into each bot's home | `GEMINI_API_KEY` |

## Changes this research asks of `docs/ARCHITECTURE.md`

1. **Package names changed.** All Zed adapter packages are deprecated on npm: `@zed-industries/claude-agent-acp` 0.23.1 and `@zed-industries/claude-code-acp` 0.16.2 now point to `@agentclientprotocol/claude-agent-acp` (0.109.0 today), and `@zed-industries/codex-acp` 0.16.0 to `@agentclientprotocol/codex-acp` (2.8.0). `@mariozechner/pi-coding-agent` 0.73.1 is deprecated in favour of `@earendil-works/pi-coding-agent` (1.5.2). [tested: `npm view ... deprecated`]
2. **No provider-wide "auth volume" rule.** Each provider needs a different model: a token in the keychain (Claude Code), a shared credential file (Codex, OpenCode, Pi), or a credential file copied into each bot (Gemini CLI). See [Connections design](#connections-design). The `Connection.method` values stay; the provider manifest needs a `credentialDelivery` field (`env`, `shared-file`, `copied-file`).
3. **OpenCode cannot use a Claude subscription.** Its Anthropic login is API key only [tested]. "Connect one subscription" in first run must say which agents a subscription unlocks.
4. **Pi has no permission system.** A Pi bot is always `full`. The bot settings must not offer `ask` or `auto-edit` for Pi. [docs: `pi-acp` README "Limitations"; tested: no `session/request_permission`, modes are thinking levels]
5. **Codex's own sandbox cannot run inside a container** (bubblewrap needs user namespaces). Codex bots in a container must run in `agent-full-access`; `ask` and `auto-edit` for Codex need the approval policy without the sandbox (see the Codex section). [tested]
6. **Default autonomy `full` needs two environment variables**: `IS_SANDBOX=1` for Claude Code (otherwise `bypassPermissions` is refused as root) and `GEMINI_CLI_TRUST_WORKSPACE=true` for Gemini CLI (otherwise `yolo` and `autoEdit` are refused). [tested]
7. **Agent auth methods are not stable identifiers.** `claude-agent-acp` advertises `claude-login` when `NO_BROWSER` is set and `claude-ai-login` otherwise; `codex-acp` hides `chat-gpt` when `NO_BROWSER` is set and adds `chat-gpt-device-code` only when the client declares URL elicitation. The client must read `authMethods` from `initialize` every time. [tested]
8. **The ACP client must implement `elicitation/create` (URL mode).** Codex's device-code sign-in arrives that way. [tested]
9. **Killing an agent needs an in-container pid.** `ExecInspect.Pid` is a host pid on both engines; `kill` inside the container fails with it. `Computer.spawn()` must start agents through a wrapper that writes `$$` to `/run/kozmo/<id>.pid` and then `exec`s the agent. [tested]
10. **Engine `Init: true` is not portable.** Rootless Podman fails to create the container when `catatonit` is not installed. The tools volume ships `tini`, used as the entrypoint. [tested]
11. **First start of some agents writes a lot into the home.** OpenCode installs a plugin SDK with npm (64 MB in `~/.config/opencode` plus 111 MB of npm cache), Codex writes 107 MB under `~/.codex`. Budget roughly 200 MB per bot home, or set `npm_config_cache=/tmp/...` for agent processes. [tested]
12. **Rootful Docker leaves root-owned files in shared folders.** Kozmo should hand them back to the host user (see [Shared folders and uid mapping](#shared-folders-and-uid-mapping)). [tested]
13. **The tools volume is about 1.5 GB**, larger than "seconds to install" suggests on a slow link: the native agent binaries are 200 to 400 MB each. [tested]

---

## How the agents were started

Every agent ran inside a bot computer created by `research/lib/computer.mjs` (`botComputerSpec`): base image `buildpack-deps:trixie` pinned by digest, `tini` as PID 1, the tools volume read-only at `/opt/kozmo`, a fresh named home volume at `/root`, `CapDrop: ALL` plus nine capabilities, `no-new-privileges`, memory and pids limits. The agent was started with `POST /containers/{id}/exec` (`AttachStdin`, `AttachStdout`, `AttachStderr`, `Tty: false`) and `POST /exec/{id}/start` hijacked to a raw stream. stdout carries the ACP stream inside Docker's 8-byte frame headers; the client strips them (`research/lib/engine.mjs` `demux`), feeds stdout to `ndJsonStream` and logs stderr separately. Environment for every agent process:

```
PATH=/opt/kozmo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
HOME=/root  LANG=C.UTF-8
DISABLE_AUTOUPDATER=1  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1  IS_SANDBOX=1
OPENCODE_DISABLE_AUTOUPDATE=true
```

`initialize` was sent with `protocolVersion: 1` and `clientCapabilities: { fs: {readTextFile, writeTextFile}, terminal: true, auth: { terminal: true }, elicitation: { form: {}, url: {} } }`. All five agents answered `protocolVersion: 1` on both engines, and all five **exited by themselves when their stdin was closed** [tested: `research/acp-probe.mjs`, `exitsOnStdinEof: true` for every agent on Docker and Podman].

---

## Claude Code

### 1. ACP entry point

- Claude Code has no native ACP mode: `claude --help` (2.1.328) lists no ACP flag or subcommand [tested].
- The current, maintained adapter is **`@agentclientprotocol/claude-agent-acp`** 0.109.0 (published the day of this research), command `claude-agent-acp`, Node ≥ 22. It depends on `@anthropic-ai/claude-agent-sdk` 0.3.328, whose platform package `@anthropic-ai/claude-agent-sdk-linux-x64` carries the Claude Code 2.1.328 binary (356 MB). That binary is also the `claude` CLI used for sign-in, so `@anthropic-ai/claude-code` does not need to be installed separately (the tools volume links `claude` to it; `claude --version` prints `2.1.328 (Claude Code)`) [tested].
- `@zed-industries/claude-agent-acp` 0.23.1 and `@zed-industries/claude-code-acp` 0.16.2 are deprecated: "This package has been renamed to @agentclientprotocol/claude-agent-acp" [tested].
- The adapter also publishes standalone executables (no Node needed) and honours `CLAUDE_CODE_EXECUTABLE` to use another CLI [docs: adapter README in the package].

`initialize` response (signed out, excerpt) [tested: `research/results/acp-claude-signed-out.json`]:

```json
{
  "protocolVersion": 1,
  "agentInfo": { "name": "@agentclientprotocol/claude-agent-acp", "title": "Claude Agent", "version": "0.109.0" },
  "agentCapabilities": {
    "loadSession": true,
    "promptCapabilities": { "image": true, "embeddedContext": true },
    "mcpCapabilities": { "http": true, "sse": true, "acp": true },
    "auth": { "logout": {}, "status": {} },
    "sessionCapabilities": { "additionalDirectories": {}, "close": {}, "delete": {}, "fork": {}, "list": {}, "options": {},
      "resume": {}, "status": {}, "systemPrompt": { "mode": { "override": {} } }, "title": {} }
  },
  "authMethods": [
    { "id": "claude-ai-login", "name": "Claude Subscription", "type": "terminal", "args": ["--cli", "auth", "login", "--claudeai"] },
    { "id": "console-login", "name": "Anthropic Console", "type": "terminal", "args": ["--cli", "auth", "login", "--console"] }
  ]
}
```

With `NO_BROWSER` set, the first method becomes `{ "id": "claude-login", "name": "Log in with Claude", "type": "terminal", "args": ["--cli"] }` (the full interactive TUI) [tested]. Both are **terminal** auth methods: the client runs `claude-agent-acp <args>` in a terminal; they are never passed to `authenticate`.

Signed out, `session/new` **succeeds** (session id, modes, config options) and the first `session/prompt` fails with `{"code": -32000, "message": "Authentication required"}` [tested].

### 2. Subscription sign-in in a container

- **Recommended: `claude setup-token`.** "Set up a long-lived authentication token (requires Claude subscription)". It prints a 1-year token once and saves nothing; the token is used through `CLAUDE_CODE_OAUTH_TOKEN` [docs: https://code.claude.com/docs/en/authentication.md, "Generate a long-lived token"]. In the container it shows a TUI: "This will guide you through long-lived (1-year) auth token setup for your Claude account", a `claude.com/cai/oauth/authorize?...&scope=user%3Ainference...` URL and a "Paste code here if prompted" box [tested: `research/tty-run.mjs`]. **It needs a TTY**: in a plain exec without a TTY it prints nothing [tested]. The OAuth scope requested is only `user:inference` [tested: seen in the URL].
- `claude auth login` (`--claudeai` default, `--console`, `--sso`, `--email`) prints "If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?..." and "Paste code here if prompted >"; it also works without a TTY, and exits when stdin is closed [tested]. The resulting login is written to `~/.claude/.credentials.json` (mode 0600) on Linux and refreshed automatically by Claude Code [docs: authentication.md, "Credential storage"; refresh: "Claude Code refreshes the profile's login automatically"].
- `CLAUDE_CONFIG_DIR` relocates settings, session history and `.credentials.json` together [docs: authentication.md and settings.md]. There is no variable that moves only the credential.
- Sharing `.credentials.json` between bots would mean several processes refreshing one OAuth login; the setup token avoids the question entirely because nothing is written.

### 3. API key

`ANTHROPIC_API_KEY` [tested: `claude auth status` → `"authMethod": "api_key", "apiKeySource": "ANTHROPIC_API_KEY"`]. `ANTHROPIC_AUTH_TOKEN` (bearer) and `apiKeyHelper` also exist [docs: authentication.md].

### 4. Checking sign-in

- Over ACP: `auth/status` (unstable ACP method; advertised as `agentCapabilities.auth.status`) [tested: `research/auth-status.mjs`]:
  - signed out: `{"state": "unauthenticated"}`
  - with `CLAUDE_CODE_OAUTH_TOKEN`: `{"state": "authenticated", "accounts": [{"label": "Claude subscription", "active": true, "description": "OAuth token"}]}`
  - with `ANTHROPIC_API_KEY`: `{"state": "authenticated", "accounts": [{"label": "Anthropic API key", "active": true, "description": "ANTHROPIC_API_KEY"}]}`
- CLI: `claude auth status --json` exits 1 with `{"loggedIn": false, "authMethod": "none", ...}` signed out, and exits 0 with `{"loggedIn": true, "authMethod": "oauth_token", ...}` with a token; `--text` prints "Not logged in. Run claude auth login to authenticate." [tested].
- **Neither check validates the credential.** A fake token reports `authenticated` / `loggedIn: true`. Only a request to the model proves it works [tested with a fake token]. Kozmo's "checking" state must end with a real (tiny) prompt or the first turn's error.

### 5. Models

`session/new` returns `configOptions` [tested]:

| id | category | values (signed out) |
| --- | --- | --- |
| `model` | `model` | `default`, `opus`, `fable`, `sonnet`, `haiku` |
| `effort` | `thought_level` | `default`, `low`, `medium`, `high`, `xhigh`, `max` |
| `fast` | `speed` | `off`, `on` |
| `ultracode` | `model_config` | `on`, `off` |
| `mode` | `mode` | `default`, `acceptEdits`, `plan`, `auto`, `bypassPermissions` |

`session/set_config_option {configId: "model", value: "opus"}` succeeded and returned the new value [tested]. Whether the list grows with the account's entitlements is [unverified].

### 6. Standing instructions and memory

- ACP `systemPrompt` on `session/new`, advertised with `mode.override`, so both `append` and `override` are accepted. `append` with a text block was accepted [tested]; whether the model follows it is [unverified] (no model).
- `~/.claude/CLAUDE.md` is the user-level instruction file loaded in every project [docs: https://code.claude.com/docs/en/memory.md].
- Session history: `~/.claude/projects/<cwd with / replaced by ->/<sessionId>.jsonl`, for example `/root/.claude/projects/-root-work/e194b154-....jsonl`; plus `~/.claude.json` and `~/.claude/backups/` [tested: files written in the bot's home]. Because everything is in the bot's own home volume and the subscription arrives as an environment variable, bots never share state.

### 7. Permissions

- Modes: `default` (always ask), `acceptEdits`, `plan`, `auto` ("Claude handles permission decisions", **the default mode of a new session**), `bypassPermissions`. Selected with `session/set_mode` or the `mode` config option [tested].
- `bypassPermissions` as root: refused with `{"code": -32602, "message": "Invalid params: Mode bypassPermissions is not available in this session"}` unless `IS_SANDBOX=1` is in the environment; with it, accepted [tested: `research/permission-modes.mjs`]. The CLI says the same: "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons" [tested].
- Mapping: `ask` → `default`, `auto-edit` → `acceptEdits`, `full` → `bypassPermissions`. Kozmo must set the mode explicitly on every new or loaded session because the default is `auto`, not `default`.
- `session/request_permission`: the adapter README lists "Tool calls (with permission requests)" [docs]; not observed here (no model) [unverified].

### 8. Resume

`loadSession: true`. After stopping the agent process and starting a new exec, `session/load` with the earlier session id returned `sessionId, modes, configOptions` and replayed the user message (`user_message_chunk`) [tested: `research/results/session-claude.json`]. An unknown id gives `{"code": -32002, "message": "Resource not found"}` [tested]. The adapter also advertises `session/list`, `resume`, `fork`, `close`, `delete`.

### 9. Container notes

- Runs as root, except `bypassPermissions` (needs `IS_SANDBOX=1`) [tested].
- `setup-token` needs a TTY [tested].
- Set `DISABLE_AUTOUPDATER=1` (the install is on a read-only volume) and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` [docs: env-vars.md].
- Install size 431 MB in the tools volume (356 MB native binary) [tested]. glibc build works on trixie (glibc 2.41); a musl build exists [tested: package list].
- First-start home footprint: 152 KB [tested].

---

## Codex

### 1. ACP entry point

- Codex 0.170.0 has no ACP flag or subcommand (`codex --help` lists `app-server`, `exec`, `mcp`, `sandbox`, … but no ACP) [tested].
- The current adapter is **`@agentclientprotocol/codex-acp`** 2.8.0 (TypeScript; it "starts the Codex App Server, translates ACP requests into Codex operations"), command `codex-acp`. It depends on `@openai/codex` ^0.170.0, which brings the native binary (`@openai/codex-linux-x64`, 408 MB); `CODEX_PATH` selects another binary [docs: adapter README in the package; tested: install]. `@zed-industries/codex-acp` 0.16.0 (the earlier Rust adapter) is deprecated [tested].

`initialize` (excerpt) [tested: `research/results/acp-codex-signed-out.json`, `acp-codex-auth-chat-gpt-device-code.json`]:

```json
{
  "protocolVersion": 1,
  "agentInfo": { "name": "@agentclientprotocol/codex-acp", "title": "Codex", "version": "2.8.0" },
  "agentCapabilities": {
    "loadSession": true, "auth": { "logout": {} },
    "promptCapabilities": { "embeddedContext": true, "image": true },
    "mcpCapabilities": { "acp": true, "http": true, "sse": false },
    "sessionCapabilities": { "resume": {}, "list": {}, "close": {}, "delete": {}, "fork": {}, "title": {}, "additionalDirectories": {}, "systemPrompt": {} }
  },
  "authMethods": [
    { "id": "api-key", "name": "API Key", "_meta": { "api-key": { "provider": "openai" } } },
    { "id": "chat-gpt", "name": "ChatGPT", "description": "Use ChatGPT to authenticate" },
    { "id": "chat-gpt-device-code", "name": "ChatGPT (device code)",
      "description": "Sign in to ChatGPT by opening a verification page and entering a one-time code" }
  ]
}
```

`chat-gpt` disappears when `NO_BROWSER` is set; `chat-gpt-device-code` appears only when the client declares `elicitation.url` [tested; docs: `getCodexAuthMethods` in `dist/index.js`]. Signed out, `session/new` fails with `{"code": -32000, "message": "Authentication required"}` [tested].

### 2. Subscription sign-in in a container

- **Over ACP, no terminal at all**: `authenticate {methodId: "chat-gpt-device-code"}` makes the agent send `elicitation/create` with `{"mode": "url", "url": "https://auth.openai.com/codex/device", "message": "Sign in to ChatGPT and enter this code: XXXX-XXXXX"}`. Answering `cancel` ends it with `{"code": -32000, "message": "Authentication required: Sign-in did not complete"}` [tested, cancelled before completion].
- **CLI**: `codex login --device-auth` prints "1. Open this link in your browser and sign in to your account https://auth.openai.com/codex/device 2. Enter this one-time code (expires in 15 minutes) XXXX-XXXXX" and works in a **plain exec without a TTY** [tested]. Plain `codex login` starts a callback server on `localhost:1455`, which a browser on the host cannot reach inside the container, and says "On a remote or headless machine? Use `codex login --device-auth` instead." [tested].
- Device-code login must first be enabled in the ChatGPT security settings (personal) or workspace permissions [docs: https://developers.openai.com/codex/auth, "Login on headless devices"].
- Credential: `~/.codex/auth.json` under `CODEX_HOME`, plaintext, or the OS keyring depending on `cli_auth_credentials_store` (`file` | `keyring` | `auto` | `ephemeral`); "Codex refreshes tokens automatically during use", rewriting the file [docs: same page, "Login caching", "Credential storage"]. There is no keyring in the container; set `cli_auth_credentials_store = "file"` to be explicit.
- Writes **follow a symlinked `auth.json`**, and the lock file `auth.json.lock` is created next to the symlink's target, so several bots pointing at one shared file also share its lock [tested with an API-key login: `~/.codex/auth.json -> /auth/codex/auth.json`, after `codex login --with-api-key` the target held the credential and `/auth/codex/auth.json.lock` existed; `codex logout` removed only the symlink]. Whether the ChatGPT token refresh path also writes through the symlink is [unverified].
- Long-lived token: `CODEX_ACCESS_TOKEN` piped to `codex login --with-access-token`, only for ChatGPT Enterprise workspaces whose admins allow access tokens [docs: codex/auth, "Use Codex access tokens for enterprise automation"].

### 3. API key

`CODEX_API_KEY` (preferred) or `OPENAI_API_KEY` in the environment, **then** ACP `authenticate {methodId: "api-key"}`; without the `authenticate` call `session/new` still fails with "Authentication required" [tested]. With a fake key and `authenticate`, `session/new` succeeded and the prompt failed at OpenAI with "401 Unauthorized: Incorrect API key provided" [tested]. `codex login --with-api-key` (stdin) stores the key in `auth.json` instead [tested].

### 4. Checking sign-in

`codex login status`: exit 1 "Not logged in" when signed out, **also with `OPENAI_API_KEY` set** (environment keys are not counted); exit 0 "API key configured - sk-FAKE-***l-key / Authentication is checked when you send a request." after `--with-api-key` [tested]. ACP `auth/status` is not implemented (`-32601 Method not found`) [tested]. Like Claude, nothing validates the credential before a request.

### 5. Models

After authentication, `session/new` returns `configOptions` [tested with a fake key]: `model` (`gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-5.5`), `reasoning_effort` (`low` … `ultra`), `fast-mode`, `mode`, `collaboration_mode` (`default`, `plan`), and the unstable `models` field with ids such as `gpt-6.2-sol[low]`. `session/set_config_option` on `model` succeeded [tested]. Whether a ChatGPT plan narrows the list is [unverified].

### 6. Standing instructions and memory

- ACP `systemPrompt` advertised as `{}` (append mode only); `append` accepted [tested]; effect on the model [unverified].
- Global instructions: `~/.codex/AGENTS.md` (or `AGENTS.override.md`) under `CODEX_HOME` [docs: https://developers.openai.com/codex/guides/agents-md].
- History: `~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<sessionId>.jsonl` plus SQLite state (`state_5.sqlite`, `thread_history_1.sqlite`, `memories_1.sqlite`, `goals_1.sqlite`, `logs_2.sqlite`) [tested]. These must stay per bot, which is why only `auth.json` is shared, not `CODEX_HOME`.

### 7. Permissions

- Modes: `read-only`, `workspace-write`, `agent` (default), `agent-full-access`; `session/set_mode` works [tested]. `INITIAL_AGENT_MODE` sets the starting mode, `CODEX_CONFIG` merges JSON into the session config [docs: adapter README].
- **Codex's sandbox cannot start in the bot computer**: `codex sandbox -- sh -c "echo inside"` fails with "bwrap: No permissions to create a new namespace, likely because the kernel does not allow non-privileged user namespaces" [tested, hardened and default containers]. Any mode that sandboxes commands (`read-only`, `workspace-write`, `agent`) will therefore fail to run commands. Use `agent-full-access` for `full`. For `ask` / `auto-edit`, the approval policy has to be combined with `sandbox_mode = "danger-full-access"` through `CODEX_CONFIG` [unverified: no model to trigger a command].
- `session/request_permission`: the README lists "permission request" events [docs]; not observed [unverified].

### 8. Resume

`session/load` after a process restart succeeded (response keys `models, modes, configOptions`; replayed `user_message_chunk`, `session_info_update`, `available_commands_update`), **but only after `authenticate`**; without it, `-32000 Authentication required` [tested].

### 9. Container notes

- Needs no TTY for device-code sign-in [tested].
- No keyring: use file storage [docs].
- First start writes 107 MB into `~/.codex`, including system skills and a git clone under `~/.codex/.tmp/plugins` (the `plugins` feature is on by default) [tested].
- Install 425 MB (408 MB native binary) [tested].

---

## OpenCode

### 1. ACP entry point

Native: **`opencode acp`** ("start ACP (Agent Client Protocol) server", options `--cwd`, `--pure`, `--log-level`, …) in `opencode-ai` 1.19.6 [tested]. The npm package selects a native binary from optional dependencies; on x64 it installs both an AVX2 build and a "baseline" build (206 MB each); the bootstrap keeps only the one the CPU runs [tested].

`initialize` (excerpt) [tested]:

```json
{
  "protocolVersion": 1,
  "agentInfo": { "name": "OpenCode", "version": "1.19.6" },
  "agentCapabilities": { "loadSession": true, "mcpCapabilities": { "http": true, "sse": true },
    "promptCapabilities": { "embeddedContext": true, "image": true },
    "sessionCapabilities": { "close": {}, "fork": {}, "list": {}, "resume": {} } },
  "authMethods": [ { "id": "opencode-login", "name": "Login with opencode", "description": "Run `opencode auth login` in the terminal" } ]
}
```

`authenticate {methodId: "opencode-login"}` returns `{}` immediately and does nothing [tested]; the description says to run the CLI in a terminal.

**OpenCode works without any sign-in**: signed out, `session/new` succeeds and a prompt is answered by OpenCode's free models (`opencode/big-pickle` and others ending in `-free`) [tested: `stopReason: end_turn`, usage reported].

### 2. Subscription sign-in in a container

`opencode auth login` is a TTY menu ("Select provider": OpenCode (recommended), OpenAI, GitHub Copilot, Google, Anthropic, OpenRouter, Vercel AI Gateway, …); `-p <provider>` and `-m <method>` skip the menus [tested]:

- `-p openai`: methods "ChatGPT Pro/Plus (browser)", "ChatGPT Pro/Plus (headless)", "Manually enter API Key". Headless prints "Go to: https://auth.openai.com/codex/device / Enter code: XXXX-XXXXX / Waiting for authorization" [tested].
- `-p github-copilot`: method "Login with GitHub Copilot" after choosing GitHub.com or Enterprise [tested].
- `-p anthropic`: **"Enter your API key" only**: no Claude subscription login [tested].
- `-p google`: API key only [tested].
- `-p opencode`: "Create an api key at https://opencode.ai/auth" then an API key (OpenCode Zen / Go) [tested].

Credentials: `~/.local/share/opencode/auth.json` (shown by `opencode auth list`: "Credentials ~/.local/share/opencode/auth.json") [tested]; `XDG_DATA_HOME` moves it [docs: XDG convention; unverified here]. Writes follow a symlinked `auth.json` [tested with an API key]. **`OPENCODE_AUTH_CONTENT`** supplies the whole credential JSON through the environment: with `OPENCODE_AUTH_CONTENT='{"anthropic":{"type":"api","key":"..."}}'` and no file, `opencode auth list` shows "Anthropic api" and `opencode models anthropic` lists Anthropic models [tested]. Whether OAuth entries supplied this way can refresh is [unverified].

### 3. API key

The provider's usual variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, …): `opencode auth list` shows it under "Environment" [tested], and the model list grows to that provider's models (with `ANTHROPIC_API_KEY`, `anthropic/claude-*` appear) [tested]. `OPENCODE_API_KEY` for OpenCode Zen/Go [docs: Pi's environment list names it; unverified for OpenCode itself].

### 4. Checking sign-in

`opencode auth list` always exits 0; it prints "0 credentials" or the list, plus an "Environment" section [tested]. ACP `auth/status` is not implemented [tested]. Since the free models answer without sign-in, "connected" for OpenCode means "the chosen model's provider has a credential".

### 5. Models

`configOptions`: `model` (`provider/model`, from models.dev plus configured providers; default `opencode/big-pickle`) and `mode` (`build`, `plan`); `session/set_config_option` on `model` succeeded [tested]. No ACP `modes`. CLI: `opencode models [provider]` [tested]. The catalogue comes from models.dev (6.5 MB cache in `~/.cache/opencode`); `OPENCODE_DISABLE_MODELS_FETCH` exists [tested: string in the binary; effect unverified].

### 6. Standing instructions and memory

- ACP `systemPrompt` is **not advertised**. Sending it does not fail, and the reply did not follow it (the brief asked for a signature; the answer was "done") [tested, weak evidence with a free model].
- Global instructions: `~/.config/opencode/AGENTS.md`; without it OpenCode falls back to `CLAUDE.md` files [docs: https://opencode.ai/docs/rules/]. `OPENCODE_DISABLE_CLAUDE_CODE` turns off reading Claude Code files [tested: string in the binary].
- History: one SQLite database `~/.local/share/opencode/opencode.db`, log in `~/.local/share/opencode/log/` [tested].

### 7. Permissions

Permissions are configuration, not ACP modes. With `/root/work/opencode.json` = `{"permission": {"bash": "ask", "edit": "ask"}}`, a real tool call sent `session/request_permission` with `toolCall.title = "echo kozmo-permission-test > /root/work/p.txt"`, `kind: "execute"` and options `once` (allow_once), `always` (allow_always), `reject` (reject_once); after "once" the command ran and wrote the file [tested: `research/results/session-opencode.json`]. `OPENCODE_PERMISSION` and `OPENCODE_CONFIG_CONTENT` exist to pass the same config through the environment [tested: strings in the binary; effect unverified]. Mapping: `ask` → bash ask + edit ask, `auto-edit` → bash ask + edit allow, `full` → allow.

### 8. Resume

`session/load` after a process restart succeeded and replayed the whole turn: user message, thought, `tool_call`, `tool_call_update`, agent message [tested]. Unknown id: `{"code": -32603, "message": "Internal error: OpenCode service failure"}` [tested].

### 9. Container notes

- On first start OpenCode runs an npm install of `@opencode-ai/plugin` into `~/.config/opencode/node_modules` (64 MB) and leaves 111 MB in `~/.npm`; neither `OPENCODE_DISABLE_DEFAULT_PLUGINS=1` nor `OPENCODE_PURE=1` prevents it; it happens once per home (a second start does not recreate the deleted npm cache) [tested]. Setting `npm_config_cache` to a temporary directory for agent processes keeps the 111 MB out of the home [unverified].
- Free models mean an unconfigured OpenCode bot still talks to opencode.ai [tested].
- No TTY needed for ACP; sign-in menus need one [tested].

---

## Pi

### 1. ACP entry point

- Pi (`@earendil-works/pi-coding-agent` 1.5.2, command `pi`) has no ACP mode: `--mode` accepts `text`, `json`, `rpc`; `--mode acp` → "Error: Invalid mode "acp"" [tested]. `@mariozechner/pi-coding-agent` (0.73.1) is deprecated in favour of the `@earendil-works` package [tested].
- Adapter: **`pi-acp`** 0.0.34 (github.com/svkozak/pi-acp, one community maintainer), command `pi-acp`; it spawns `pi --mode rpc` and needs `pi` ≥ 0.81 on `PATH` [docs: package README]. It is the adapter listed in the ACP registry for Pi [docs: README]. It depends on `@agentclientprotocol/sdk` ^0.26.0 (an old SDK), yet negotiated protocol 1 with SDK 2.8.0 without problems [tested].

`initialize` (excerpt) [tested]:

```json
{
  "protocolVersion": 1,
  "agentInfo": { "name": "pi-acp", "title": "pi ACP adapter", "version": "0.0.34" },
  "agentCapabilities": { "loadSession": true, "mcpCapabilities": { "http": false, "sse": false },
    "promptCapabilities": { "image": true, "audio": false, "embeddedContext": false },
    "sessionCapabilities": { "list": {}, "delete": {} } },
  "authMethods": [ { "id": "pi_terminal_login", "name": "Launch pi in the terminal", "type": "terminal", "args": ["--terminal-login"], "env": {} } ]
}
```

Signed out, `session/new` fails with `{"code": -32000, "message": "Authentication required: Configure an API key or log in with an OAuth provider.", "data": {"authMethods": [...]}}`; the data includes `_meta["terminal-auth"]` with the exact command (`/opt/kozmo/node/.../node .../pi-acp/dist/index.js --terminal-login`) [tested]. `pi-acp --terminal-login` opens the full Pi TUI, which says "Warning: No models available. Use /login to log into a provider via OAuth or API key." [tested].

### 2. Subscription sign-in in a container

`pi auth login <provider> [--api-key] [--no-browser]`, **TTY required** (without one: '"pi auth login <provider> [--api-key] [--no-browser]" requires an interactive terminal') [tested]:

- `anthropic --no-browser`: "Select Anthropic login method: Copy code login (headless) / Open this URL to sign in: https://claude.ai/oauth/authorize?... / Paste the code Anthropic shows after you sign in: (code#state)". So Pi can use a Claude subscription [tested up to the paste prompt].
- `openai-codex --no-browser`: "Device code login (headless) / Open https://auth.openai.com/codex/device and enter code: XXXX-XXXXX / Waiting for authentication..." [tested].
- `github-copilot`: asks for a GitHub Enterprise domain (blank for github.com) [tested].
- Providers list: amazon-bedrock, anthropic, azure, …, github-copilot, google, google-vertex, …, openai, openai-codex, opencode, opencode-go, openrouter, xai, zai, … (no Google account login: "Unknown provider "google-gemini-cli"") [tested].

Credentials in `~/.pi/agent/auth.json` (mode 0600), directory relocated by `PI_CODING_AGENT_DIR`; sessions separately by `PI_CODING_AGENT_SESSION_DIR` [docs: `pi --help`; tested: file written]. Writes follow a symlinked `auth.json` [tested with an API key]. Pi uses `proper-lockfile` (a dependency), so concurrent refreshes are probably locked [unverified]. `pi auth print-bearer-token` prints (and refreshes) an OAuth bearer token; `ANTHROPIC_OAUTH_TOKEN` is listed as "Anthropic OAuth token (alternative to API key)" [docs: `pi --help`]; whether a Claude `setup-token` token works there is [unverified].

### 3. API key

Provider variables, for example `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OPENCODE_API_KEY` (full list in `pi --help`) [tested: with `ANTHROPIC_API_KEY`, `pi auth check` reports ready and `session/new` succeeds]; or `pi auth login <provider> --api-key` (stores it in `auth.json`) [tested].

### 4. Checking sign-in

`pi auth check --provider anthropic --json`: exit 1 `{"status":"not_ready","provider":"anthropic","reason":"credentials_not_configured"}`; with a key exit 0 `{"status":"ready","provider":"anthropic","authType":"api_key"}`; exit 2 means invalid; `--no-refresh` avoids refreshing during the check [tested; docs: `pi auth --help`]. ACP `auth/status` not implemented [tested].

### 5. Models

`configOptions`: `model` (for Anthropic: `anthropic/claude-fable-5` … `anthropic/claude-sonnet-5-5`, default `anthropic/claude-opus-5-5`) and `thought_level`; the unstable `models` field lists the same; ACP `modes` are thinking levels (`low` … `max`, current `medium`) [tested]. `session/set_config_option` on `model` and `session/set_mode` succeeded [tested]. CLI: `pi --list-models [search]` [docs].

### 6. Standing instructions and memory

- ACP `systemPrompt` not advertised (accepted silently) [tested]; the adapter cannot pass `--append-system-prompt` [docs: README].
- `~/.pi/agent/APPEND_SYSTEM.md` "Adds instructions to Pi's system prompt" and `~/.pi/agent/AGENTS.md` is "User instructions applied across working directories"; `SYSTEM.md` replaces the default prompt [docs: `docs/configuration.md` in the package].
- History: `~/.pi/agent/sessions/--root-work--/<time>_<sessionId>.jsonl`, plus the adapter's map `~/.pi/pi-acp/session-map.json` [tested].

### 7. Permissions

None. "No ACP filesystem delegation (fs/*) and no ACP terminal delegation (terminal/*). pi reads/writes and executes locally." [docs: pi-acp README, Limitations]. No `session/request_permission` was seen and the ACP modes are thinking levels [tested]. A Pi bot is `full` by construction.

### 8. Resume

`session/load` after a restart succeeded (keys `configOptions, models, modes, _meta`, replayed the user message) [tested]. Unknown id: `{"code": -32602, "message": "Invalid params", "data": "Unknown sessionId: ..."}` [tested].

### 9. Container notes

- First start downloads `fd` into `~/.pi/agent/bin` when it is not on `PATH` ("fd not found. Downloading...") [tested]; the tools volume now ships `fd`.
- `pi-acp` checks npm for a newer Pi (`~/.npm/_update-notifier-last-checked`) [tested]; `PI_OFFLINE=1` disables startup network operations [docs: `pi --help`; effect on the adapter unverified].
- Install 167 MB [tested]. Home footprint 416 KB [tested].
- Single-maintainer adapter on an old ACP SDK: the riskiest dependency of the five.

---

## Gemini CLI

### 1. ACP entry point

Native: **`gemini --acp`** ("Starts the agent in ACP mode"; `--experimental-acp` is the deprecated alias) in `@google/gemini-cli` 0.69.0 [tested].

`initialize` (excerpt) [tested]:

```json
{
  "protocolVersion": 1,
  "agentInfo": { "name": "gemini-cli", "title": "Gemini CLI", "version": "0.69.0" },
  "agentCapabilities": { "loadSession": true, "promptCapabilities": { "image": true, "audio": true, "embeddedContext": true },
    "mcpCapabilities": { "http": true, "sse": true } },
  "authMethods": [
    { "id": "oauth-personal", "name": "Log in with Google", "description": "Log in with your Google account" },
    { "id": "gemini-api-key", "name": "Gemini API key", "_meta": { "api-key": { "provider": "google" } } },
    { "id": "vertex-ai", "name": "Vertex AI", "description": "Use an API key with Vertex AI GenAI API" },
    { "id": "gateway", "name": "AI API Gateway", "_meta": { "gateway": { "protocol": "google", "restartRequired": "false" } } }
  ]
}
```

Signed out, `session/new` fails with `{"code": -32000, "message": "Gemini API key is missing or not configured."}` [tested].

### 2. Subscription sign-in in a container

- "Sign in with Google" is for Google AI Pro / Ultra subscribers and Gemini Code Assist licences [docs: https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/authentication.mdx].
- **Over ACP it breaks the protocol**: `authenticate {methodId: "oauth-personal"}` (with `NO_BROWSER=true`) writes terminal control codes, "Please visit the following URL to authorize the application: https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=https%3A%2F%2Fcodeassist.google.com%2Fauthcode..." and "Enter the authorization code:" **onto stdout**, the ACP channel; the client sees parse errors and the request never answers [tested: `research/results/acp-gemini-auth-oauth-personal.json`].
- **In a TTY**: interactive `gemini` (in a working directory, not `/`) asks "Do you trust the files in this folder?", then "How would you like to authenticate for this project? 1. Sign in with Google 2. Use Gemini API Key 3. Vertex AI"; choosing Google prints the same URL and "Enter the authorization code:" [tested up to the code prompt]. There is no `gemini auth` subcommand [tested: `gemini --help`].
- Credential: `~/.gemini/oauth_creds.json`, written on every token refresh through a temporary file and `rename` [docs: `cacheCredentials` in the shipped bundle]. A rename **replaces a symlink with a regular file**, so a symlinked shared file would silently fork per bot. `settings.json` gets `{"security": {"auth": {"selectedType": "oauth-personal"}}}` [tested].
- `GEMINI_CLI_HOME` replaces the home directory for everything Gemini stores (`homedir()` in the bundle) [docs: shipped source]. Opt-in encrypted storage (`GEMINI_FORCE_ENCRYPTED_FILE_STORAGE=true`) derives its key from **hostname and user name**, so encrypted credentials cannot move between bot computers with different hostnames [docs: `FileKeychain.deriveEncryptionKey` in the bundle]. The native keychain (`@github/keytar`, a native module) is not built because the bootstrap disables install scripts; Gemini then falls back to files [docs: bundle; tested: no keytar build].
- No long-lived token. `GOOGLE_GENAI_USE_GCA` with `GOOGLE_CLOUD_ACCESS_TOKEN` accepts a short-lived access token [docs: bundle].

### 3. API key

`GEMINI_API_KEY` (or `GOOGLE_API_KEY`; Vertex AI with `GOOGLE_CLOUD_PROJECT` / `GOOGLE_GENAI_USE_VERTEXAI`) [docs: authentication.mdx]. With a fake `GEMINI_API_KEY`, `session/new` succeeded and the prompt failed with Google's `400 API key not valid` [tested]. `~/.gemini/.env` is also read [docs].

### 4. Checking sign-in

No command. ACP `auth/status` is not implemented [tested]. Check that `~/.gemini/oauth_creds.json` exists and `session/new` succeeds; the first prompt is the real proof.

### 5. Models

The unstable `models` field on `session/new`: `auto` ("Let Gemini CLI decide the best model for the task: gemini-3.1-pro-preview, gemini-3.8-flash"), `gemini-3.1-pro-preview`, `gemini-3-flash-preview`, `gemini-2.5-pro`, … [tested]. No `configOptions`. `gemini --list-models` and `gemini models` print the list [tested]. Per-session selection through the unstable `session/set_model` is [unverified]; `--model` / `GEMINI_MODEL` at start works per process [docs: `gemini --help`].

### 6. Standing instructions and memory

- ACP `systemPrompt` not advertised (accepted silently) [tested].
- Global instructions: `~/.gemini/GEMINI.md`; `context.fileName` in settings can add `AGENTS.md` [docs: bundled docs].
- History: `~/.gemini/tmp/<project>/chats/session-<time>-<id>.jsonl`, where `<project>` is the **base name of the working directory** (`work` for `/root/work`), plus `projects.json`, `history/` [tested]. Two bots sharing one `~/.gemini` with the same folder name would share chat directories: never share it.

### 7. Permissions

- Modes `default`, `autoEdit`, `yolo`, `plan`. In an untrusted folder `autoEdit` and `yolo` fail with "Cannot enable privileged approval modes in an untrusted folder."; with `GEMINI_CLI_TRUST_WORKSPACE=true` both succeed [tested: `research/permission-modes.mjs`]. Trust can also be stored in `~/.gemini/trustedFolders.json` (`{"/root/work": "TRUST_FOLDER"}`) [tested: written by the TUI].
- Mapping: `ask` → `default`, `auto-edit` → `autoEdit`, `full` → `yolo`.
- `session/request_permission` [unverified]: not observed without a model.

### 8. Resume

`loadSession: true`, but `session/load` of a session whose only turn failed (fake key) returned `{"code": -32603, "data": {"details": "Invalid session identifier \"...\". Searched for sessions in /root/.gemini/tmp/work/chats."}}` although a chat file existed [tested]. Loading a session with a completed turn is [unverified].

### 9. Container notes

- Folder trust gate (above) and a warning when started in `/` [tested].
- The npm package has no `vendor/ripgrep`, so Gemini logs "Ripgrep is not available. Falling back to GrepTool." even with `rg` on `PATH`; it only looks next to its bundle. The bootstrap links the shared `rg` there (`links` in `computer/versions.json`) [tested].
- A TTY session (`gemini` interactive) **keeps running after the exec connection is dropped**, unlike ACP mode [tested].
- Install 101 MB [tested]. Home footprint 48 KB [tested].

---

## Connections design

Facts that drive it:

- Agents check sign-in without validating it; the first model call is the only proof (all five) [tested].
- OAuth refresh rewrites credential files for Codex, OpenCode (OAuth providers), Pi (OAuth providers) and Gemini [docs]; Claude's setup token is never rewritten [docs].
- Codex, OpenCode and Pi write through a symlinked credential file, and Codex puts its lock beside the target [tested with API-key logins]; Gemini replaces the file by rename [docs: source].
- Each agent keeps sessions in its config directory, so sharing a whole config directory between bots shares and mixes their history [tested: file layouts above].

Recommended design, per provider:

| Provider | Delivery | How |
| --- | --- | --- |
| Claude Code (subscription) | `env` | Kozmo runs `claude setup-token` in a short-lived sign-in container with an in-app terminal, reads the `sk-ant-oat01-…` token from the terminal output (or asks the user to paste it), stores it with `safeStorage`, and passes `CLAUDE_CODE_OAUTH_TOKEN` in the `Env` of each agent exec (not in the container's `Env`, which `inspect` shows). No files, no refresh, no conflict between bots. Re-sign-in after a year. |
| Claude Code (API key), Codex/OpenCode/Pi/Gemini (API key) | `env` | Key in the keychain, injected per exec. Codex also needs ACP `authenticate {methodId: "api-key"}`. OpenCode can take any credential set through `OPENCODE_AUTH_CONTENT`. |
| Codex (ChatGPT) | `shared-file` | One auth volume per connection (`kozmo-auth-codex`), mounted read-write at `/opt/kozmo-auth/codex` in every Codex bot; `~/.codex/auth.json` is a symlink to it; `cli_auth_credentials_store = "file"`. Sign-in through ACP device code (no terminal needed) in the first bot or a sign-in container. Refresh writes and the lock land in the shared directory. |
| OpenCode (ChatGPT, Copilot) | `shared-file` | Same pattern with `~/.local/share/opencode/auth.json`. |
| Pi (Claude, ChatGPT, Copilot) | `shared-file` | Same pattern with `~/.pi/agent/auth.json`. |
| Gemini CLI (Google) | `copied-file` | Sign in in a sign-in container's TTY, read `oauth_creds.json` from that container's volume (Kozmo's own volume, never the user's home), store it in the keychain, and write a copy (mode 0600) into each Gemini bot's `~/.gemini/oauth_creds.json` with `settings.json` `selectedType: oauth-personal` before starting the agent. Each copy refreshes its own access token; Google refresh tokens are not rotated on use, so copies stay valid until revoked [unverified]. |

Trade-offs:

- **Token in the keychain + env**: no shared mutable state, works on every engine, survives "Erase computer", but exists only for Claude Code (and API keys). The token is visible to anything running as root in that bot's computer (true of every option).
- **Shared auth volume**: one sign-in serves every bot of that provider, and refreshes are seen by all. Costs: a bot can read (and corrupt) the shared credential; concurrent refresh safety depends on the agent's own locking (Codex: lock beside the target, tested; Pi: `proper-lockfile`, unverified; OpenCode: unknown); an agent change from write-through to rename would silently fork the file, so Kozmo should check at start that `~/.<agent>/auth.json` is still a symlink and re-link it. Logging out from one bot (`codex logout`) removes only that bot's symlink [tested].
- **Copied file**: no shared write path at all; only safe when refresh tokens do not rotate (Google). Revoking the connection means deleting the copies.
- **Per-bot sign-in** stays possible for every provider as the fallback when a shared credential breaks (Codex's rotating refresh tokens are the main risk).

---

## The bot computer

### 10. Base image and bootstrap

**Base image: `docker.io/library/buildpack-deps:trixie`**, pinned by its multi-arch index digest `sha256:188a9dfa…cef2eb354` in `computer/versions.json`. It is a Docker official image for amd64 and arm64, ships git 2.47, curl, wget, gcc, g++, make, python3 3.13, xz, unzip, ssh client, glibc 2.41, and needs **no `apt-get` at bot creation** [tested]. Not included: pip, jq, ripgrep, sudo, less, vim; the bot can `apt-get install` them (6 s for three packages) [tested]. Size 1.02 GB uncompressed; pull took 33.7 s with Docker and 14.7 s with Podman on this machine [tested]. The alternative (`debian:trixie-slim` plus `apt-get install` of the toolset in every new computer) would put a network-dependent minute into each bot's first start.

**Tools volume** (`computer/bootstrap.sh`, run in a short-lived installer container from the same image, volume mounted read-write at `/opt/kozmo`; bot computers mount it read-only):

```
/opt/kozmo/
  bin/              shims on PATH: node npm npx tini rg jq fd claude claude-agent-acp codex codex-acp opencode pi pi-acp gemini
  node/24.22.3-x64/ Node.js (checksum from versions.json)   + node/current -> 24.22.3-x64
  tools/<id>-<ver>-<arch>/   tini, ripgrep, jq, fd (static binaries, checksums from versions.json)
  agents/<id>/<hash>/node_modules   npm ci of computer/agents/<id>/package-lock.json   + agents/<id>/current -> <hash>
  versions.json     copy of the manifest that was installed
  logs/bootstrap-<time>.log
```

- **Pinned in one manifest**: `computer/versions.json` (base image digest, Node, static tools with SHA-256 per architecture, agents) plus one `package.json` / `package-lock.json` per agent in `computer/agents/<id>/`.
- **Verified**: downloads are checked against the manifest's SHA-256; agents are installed with `npm ci --ignore-scripts`, which checks every tarball's integrity hash from the lockfile [tested].
- **Idempotent and resumable**: each component goes into a directory named after the hash of what defines it, built in `.staging/` and renamed into place; existence of the directory is the only "done" marker. A run killed in the middle of the second agent was resumed and skipped the finished parts [tested: interrupted run, then `node/tini/ripgrep/jq/fd/agent-claude: skipped`]. Downloads stay in `.cache/` until success. A lock (`flock`) serialises concurrent runs.
- **Quiet**: stdout carries only lines like `KOZMO {"event":"step","id":"agent-codex","label":"Codex","index":7,"total":11,"state":"begin"}`, then `{"event":"done","versions":{...}}` or `{"event":"error","step":...,"log":...,"tail":...}`; everything else goes to the log file [tested].
- Old versions not referenced by the manifest are deleted after a successful run.

Measurements (this machine, fast network) [tested: `research/bootstrap-measure.mjs`]:

| | Docker 26 | Podman 5.4 rootless |
| --- | --- | --- |
| Base image pull (first time) | 33.7 s | 14.7 s |
| Cold bootstrap (empty volume, image present, no interruption) | 38.2 s | not measured clean (see next line) |
| Interrupted + resumed bootstrap | 18.4 s + 27.1 s | 27.8 s + 27.2 s |
| Re-run with nothing to do | 9.9 s | 19.7 s |
| New bot computer: create volume + container, start, first exec running all six `--version` | 3.6 s | 3.6 s |
| Container start alone | 0.5 s | 0.3 s |
| Tools volume | 1.52 GB | 1.52 GB |
| Empty home volume | 0 MB (100 KB on disk) | same |

Tools volume breakdown: Node 208 MB, static tools 13 MB, Claude 431 MB, Codex 425 MB, OpenCode 206 MB, Pi 167 MB, Gemini 101 MB [tested]. Home after first use of each agent: Claude 152 KB, Codex 107 MB, OpenCode 181 MB, Pi 416 KB, Gemini 48 KB [tested].

The no-op re-run costs 10 to 20 s (it runs every agent's `--version`): Kozmo should compare `/opt/kozmo/versions.json` with its own manifest and skip the bootstrap when they match.

### 11. Engine behaviour

All through the HTTP API from Node with `node:http` only (`research/lib/engine.mjs`: JSON calls, hijacked exec, frame demultiplexing, a 60-line tar writer and reader). **No `dockerode` and no native module are needed** [tested]. Both engines accepted the `/v1.41` path prefix (Docker reports API 1.45, Podman's compatibility layer 1.41) [tested].

**Hardened container** (`botComputerSpec` in `research/lib/computer.mjs`) [tested on both: `research/engine-behaviour.mjs`, `research/results/engine-*.json`]:

```js
{
  Image: 'docker.io/library/buildpack-deps:trixie@sha256:188a…',
  Entrypoint: ['/opt/kozmo/bin/tini', '-s', '--'], Cmd: ['sleep', 'infinity'],
  Env: ['PATH=/opt/kozmo/bin:…', 'LANG=C.UTF-8'], WorkingDir: '/root', Hostname: 'bot',
  HostConfig: {
    Mounts: [ { Type: 'volume', Source: '<home>', Target: '/root' },
              { Type: 'volume', Source: '<tools>', Target: '/opt/kozmo', ReadOnly: true },
              { Type: 'bind', Source: '<host folder>', Target: '/shared/<name>', ReadOnly: false } ],
    CapDrop: ['ALL'],
    CapAdd: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'FSETID', 'SETUID', 'SETGID', 'SETFCAP', 'KILL', 'NET_BIND_SERVICE'],
    SecurityOpt: ['no-new-privileges'], Memory: 4 GiB, MemorySwap: 4 GiB, PidsLimit: 1024,
    NetworkMode: 'bridge' /* Docker; omitted on Podman */, Privileged: false, RestartPolicy: { Name: 'no' }
  }
}
```

Inside: `CapEff 00000000800004fb`, `NoNewPrivs 1`, `Seccomp 2` (default profile), `memory.max` and `pids.max` as set, PID 1 `tini`, uid 0 [tested, both engines]. Outbound HTTPS works; no host network [tested].

**Capability set and why** [tested: capability matrix, `apt-get update` + `install sudo iputils-ping libcap2-bin` in a fresh container per variant, identical on both engines]:

| Removed from the set | apt result |
| --- | --- |
| nothing (the set above) | works |
| `CHOWN` | install fails: "chown to _apt:root of directory /var/lib/apt/lists/partial failed" |
| `DAC_OVERRIDE` | update fails: "Problem unlinking the file /var/lib/apt/lists/partial/…" |
| `SETUID` | update fails: "seteuid 42 failed - seteuid (1: Operation not permitted)" |
| `SETFCAP`, `FOWNER`, `FSETID`, `KILL` | works for these packages |

`CHOWN`, `DAC_OVERRIDE`, `SETUID`, `SETGID` are required. `FOWNER`, `FSETID`, `SETFCAP`, `KILL`, `NET_BIND_SERVICE` are kept because they are in Docker's default set and common maintainer scripts and dev servers use them (chmod of files owned by system users, setgid directories, `setcap`, killing processes of other users, binding port 80). Dropped from Docker's defaults: `MKNOD`, `NET_RAW`, `SETPCAP`, `SYS_CHROOT`, `AUDIT_WRITE`. `no-new-privileges` does not break apt (apt drops privileges, it does not gain them) but **does break setuid programs**: `sudo` from a non-root user fails with 'The "no new privileges" flag is set, which prevents sudo from running as root.' [tested]. Acceptable because the bot is root.

**Limits**: with `PidsLimit: 512`, forking stopped at 509 children with `EAGAIN` [tested, both]. `memory.max` inside equals the limit [tested, both]. Rootless Podman without a systemd user session uses the cgroupfs manager and still applied both limits here [tested].

**Exec with piped stdio** [tested, both]:

- stdout and stderr arrive separated by the 8-byte header `[stream, 0, 0, 0, size (uint32 big-endian)]`; raw bytes of a stderr frame: `02 00 00 00 00 00 00 02 45 0a`. Half-closing the socket delivers EOF to the process's stdin.
- When the client disappears (socket destroyed, or the client process `SIGKILL`ed), the engine closes the process's stdin: `cat` exited; a process that ignores stdin (`sleep`) **kept running** on both engines. All five agents exit on stdin EOF, so agents die with the app; anything else must be killed explicitly.
- `ExecInspect.Pid` is a **host** pid on both engines (766553 / 776329); `kill` inside the container fails with "No such process". A wrapper that writes `$$` to a pid file before `exec`ing the agent gives a usable pid: `kill -TERM $(cat /run/kozmo/agent.pid)` stopped it (exit 143).
- Kozmo's kill sequence: ACP `session/cancel` → close stdin → wait → `kill -TERM` by pid file → `kill -KILL`. On app start, kill leftovers listed in `/run/kozmo/*.pid`. `/run` is part of the container's own filesystem here (no tmpfs), so it survives stop/start: Kozmo must empty `/run/kozmo` each time it starts the container.
- Killing the container's main process stops the container: `pkill sleep` inside a bot killed `sleep infinity` and the container exited [tested, Docker]. Kozmo must treat an unexpected `exited` state as "start again" rather than an error.

**Exec with a TTY**: `Tty: true` gives one raw, unmultiplexed stream; `POST /exec/{id}/resize?h=30&w=100` then `stty size` → `30 100`, after a second resize `43 132`; `tty` → `/dev/pts/0` [tested, both]. Docker answers resize with 200, Podman with 201.

**Files**: `PUT /containers/{id}/archive?path=/root` with a tar (100 KB file and a directory) took 8 to 11 ms; `GET …/archive?path=/root/work` returned the tree with modes and the `X-Docker-Container-Path-Stat` header; content round-tripped byte for byte; uploading into the read-only tools volume is refused ("mounted volume is marked read-only" / "read-only file system") [tested, both].

**Stats**: `GET /containers/{id}/stats?stream=false` returns `memory_stats.usage/limit`, `pids_stats.current`, `cpu_stats`, `networks` on both; Podman omits `pids_stats.limit` and reports much smaller memory usage under rootless cgroupfs (151 KB vs 54 MB for the same idle container) [tested].

**Stop and start**: stop 0.4 to 0.6 s (tini forwards SIGTERM), start 0.3 to 0.5 s; files in the home volume **and** in the container's own filesystem (`/etc/…`, apt-installed packages) survived; exec'd processes were killed (exit 137) [tested, both]. So "Reset computer" (recreate the container) is what loses installed packages; stop/start does not.

**Engine restart** [Podman tested, Docker from documentation]:

- Podman: the API service is just a process. Killing and restarting `podman system service` while an exec'd process ran left the process running and its exec session still inspectable as running [tested]. Kozmo loses the stream and must re-attach by pid file.
- Docker: "By default, when the Docker daemon terminates, it shuts down running containers", which kills every exec'd process; with `live-restore` containers keep running [docs: https://docs.docker.com/engine/daemon/live-restore/]. What happens to an attached exec stream and its process under `live-restore` is [unverified]: restarting `dockerd` needs root, which this machine did not allow. Kozmo should handle both: container stopped (start it again) and stream lost (kill by pid file, start a new agent, `session/load`).

**Podman compatibility-API differences** [tested]:

1. `HostConfig.Init: true` fails at create: 'container create: lookup init binary: exec: "catatonit": executable file not found in $PATH'. Hence `tini` from the tools volume as the entrypoint.
2. `inspect` reports capabilities relative to Podman's default set (`CapAdd: []`, `CapDrop: ["SETPCAP", "SYS_CHROOT"]`) instead of what was sent; the effective set inside is identical.
3. Exec resize returns 201; Docker returns 200.
4. The archive stat header has extra `isDir` and a `linkTarget` equal to the path.
5. Exec inspect after the container is gone: HTTP 500 "no such container".
6. `NetworkMode` omitted → rootless default network, reported as `bridge`; outbound works.
7. Pulling by digest: `POST /images/create?fromImage=name@sha256:…` works (the tag parameter must be omitted).

### Shared folders and uid mapping

[tested: `sharedOwnership` in `research/results/engine-*.json`; host user uid 1004]

| | Host file (uid 1004) seen inside | File created by container root, seen on host | File created by container uid 1000, seen on host |
| --- | --- | --- | --- |
| Docker rootful | uid 1004 (root can still write: `DAC_OVERRIDE`) | **uid 0** | uid 1000 |
| Podman rootless | uid 0 | uid 1004 (the user) | uid 297607 (from `/etc/subuid`) |

On rootful Docker the user ends up with root-owned files they cannot edit (they could delete them here only because the folder itself is theirs). Recommendation: after each turn and on stop, run `find /shared/<name> -xdev -uid 0 -exec chown <hostUid>:<hostGid> {} +` in the bot computer (it has `CHOWN`). Rootless Podman (and rootless Docker [docs]) map container root to the user and need nothing.

### 12. Engine discovery

Probe each candidate with `GET /_ping`, then `GET /version` to identify it (`Components[].Name` is "Engine" for Docker, "Podman Engine" for Podman). Node's `http` accepts a Windows named pipe as `socketPath` (`\\.\pipe\docker_engine`) [docs: Node.js `net` IPC paths; untested here].

Order:

1. The user's explicit setting.
2. `DOCKER_HOST` (`unix://…` or `npipe://…`).
3. The Docker CLI's current context: `currentContext` in `~/.docker/config.json`, endpoint in `~/.docker/contexts/meta/<sha256 of the name>/meta.json` (`Endpoints.docker.Host`). Docker Desktop (`desktop-linux`), Colima, Rancher Desktop (`rancher-desktop`) and OrbStack all register a context [docs: Docker Desktop for Linux install page; Colima FAQ; Rancher Desktop preferences page].
4. Platform defaults:

| Platform | Engine | Socket or pipe | Source |
| --- | --- | --- | --- |
| Linux | Docker Engine (rootful) | `/var/run/docker.sock` | **tested** |
| Linux | Docker Engine (rootless) | `$XDG_RUNTIME_DIR/docker.sock` | docs: https://docs.docker.com/engine/security/rootless/ |
| Linux | Docker Desktop | `~/.docker/desktop/docker.sock` (context `desktop-linux`) | docs: Docker Desktop for Linux install page (context); path from Docker docs, not re-read here |
| Linux | Podman rootless | `$XDG_RUNTIME_DIR/podman/podman.sock` (`systemctl --user enable --now podman.socket`) | docs: https://github.com/containers/podman/blob/main/docs/tutorials/socket_activation.md. **Tested** with the same API on a socket started by `podman system service` (no systemd user session here) |
| Linux | Podman system | `/run/podman/podman.sock` | docs: same tutorial (system unit) |
| Linux, macOS | Rancher Desktop | `/var/run/docker.sock` with administrative access, otherwise `~/.rd/docker.sock` | docs: https://docs.rancherdesktop.io/ui/preferences/application/general |
| Linux, macOS | Colima | `~/.colima/default/docker.sock` (0.4.0 and later; `~/.colima/<profile>/docker.sock` for other profiles) | docs: https://github.com/abiosoft/colima/blob/main/docs/FAQ.md |
| macOS | Docker Desktop | `~/.docker/run/docker.sock`; `/var/run/docker.sock` only if the symlink option is enabled | docs: https://docs.docker.com/desktop/setup/install/mac-permission-requirements/ |
| macOS | OrbStack | `~/.orbstack/run/docker.sock`, plus `/var/run/docker.sock` symlink | docs: https://docs.orbstack.dev/docker/ mentions the `/var/run/docker.sock` symlink; the `~/.orbstack` path is OrbStack's documented default but was not seen on the page fetched here |
| macOS | Podman machine | `podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}'`, for example `$TMPDIR/podman/podman-machine-default-api.sock` | docs: https://github.com/containers/podman/blob/main/docs/source/markdown/podman-machine-inspect.1.md |
| Windows | Docker Desktop, Rancher Desktop (moby), Podman with API forwarding | `npipe:////./pipe/docker_engine` | docs: Podman for Windows tutorial ("API forwarding listening on: npipe:////./pipe/docker_engine") |
| Windows | Podman machine | `npipe:////./pipe/podman-machine-default` | docs: https://github.com/containers/podman/blob/main/docs/tutorials/podman-for-windows.md |

Within step 4: Linux tries Docker rootful, Docker rootless, Podman rootless, Podman system, Docker Desktop, Rancher Desktop, Colima; macOS tries Docker Desktop, OrbStack, Colima, Rancher Desktop, Podman machine, then `/var/run/docker.sock`; Windows tries `docker_engine`, then `podman-machine-default`. A socket that exists but refuses the connection (permission denied on `/var/run/docker.sock` when the user is not in the `docker` group) must be reported as such, not skipped silently.

---

## What remains unverified without real accounts

- That each subscription credential actually works for model calls from inside the bot computer: Claude `CLAUDE_CODE_OAUTH_TOKEN` through `claude-agent-acp`, Codex ChatGPT `auth.json`, Pi with an Anthropic subscription, OpenCode with ChatGPT, Gemini with a Google AI subscription.
- Refresh behaviour under sharing: whether Codex, OpenCode and Pi write OAuth refreshes through a symlink (only API-key writes were tested) and whether two bots refreshing at once stay consistent; whether copied Gemini credentials keep refreshing independently.
- `session/request_permission` from Claude Code, Codex and Gemini (needs a working model); Codex `ask` / `auto-edit` with the sandbox disabled.
- Whether `systemPrompt` (Claude, Codex) actually reaches the model.
- Gemini `session/load` of a session with a completed turn; Gemini per-session model selection.
- Model lists as seen by real accounts (they may differ from the signed-out or fake-key lists above).
- Docker daemon restart behaviour (needs root), Windows named pipes and every macOS engine (only Linux was available).
