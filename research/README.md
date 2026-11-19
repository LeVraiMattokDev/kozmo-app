# research/

Throwaway experiments behind `docs/providers.md`. They are meant to be read and re-run, not shipped. Each script's header says what it proves.

## Setup

```
export PATH="$HOME/.local/opt/node/bin:$PATH"   # Node 24
cd research && npm install && cd ..
```

Docker must be reachable at `/var/run/docker.sock`. For Podman the scripts start `podman system service` on `$XDG_RUNTIME_DIR/kozmo-research-podman.sock` themselves and stop it at the end. Everything they create is named `kozmo-research-*` and removed when they finish, except the tools volume when `--keep` is given.

Run the bootstrap first: the other scripts use its tools volume.

## Scripts

| Script | Proves |
| --- | --- |
| `bootstrap-measure.mjs <docker\|podman> [--keep] [--no-interrupt]` | `computer/bootstrap.sh` builds the tools volume through the engine API, resumes after being killed, skips everything on a re-run; measures pull, cold, warm and new-computer times and volume sizes. |
| `acp-probe.mjs <engine> [agent...] [--fake-key] [--auth <methodId>]` | Each agent's ACP entry point runs in a hardened bot computer via exec with piped stdio; records `initialize`, `session/new`, a prompt, `session/load`, auth methods, and whether the agent exits on stdin EOF. `--auth` calls `authenticate` and records elicitations (never completes a sign-in). |
| `acp-session.mjs <engine> [agent...]` | ACP `systemPrompt`, model and mode switching, `session/load` after restarting the agent process, the files each agent writes in the home, and (OpenCode, free models) a real `session/request_permission`. |
| `auth-status.mjs <engine>` | ACP `auth/status` support and each provider's CLI sign-in check, signed out and with fake credentials. |
| `permission-modes.mjs <engine>` | Selecting "never ask" as root: Claude `bypassPermissions` with and without `IS_SANDBOX`, Gemini `yolo` with and without folder trust, Codex's sandbox inside the container. |
| `engine-behaviour.mjs <engine>` | Hardened container spec, capability matrix for apt, limits, piped exec framing and process lifetime when the client dies, TTY exec and resize, archive copy in and out, stats, stop/start, shared folder ownership, Podman API service restart. |
| `tty-run.mjs <engine> <container> '<keys json>' -- <cmd...>` | Drives an interactive sign-in command through a TTY exec with scripted keys and prints the screen; used to record what each sign-in command asks. |

`lib/engine.mjs` is a minimal engine client over `node:http` (JSON calls, hijacked exec, stdout/stderr demultiplexing, tar writer and reader). `lib/computer.mjs` holds the bot computer spec and the installer runner. `lib/acp-exec.mjs` connects `@agentclientprotocol/sdk` to an agent running in an exec.

## Results

`results/` holds the raw results the documentation quotes: full JSON-RPC transcripts (`acp-*.json`, `session-*.json`), `auth-status.json`, `permission-modes.json`, `engine-docker.json`, `engine-podman.json`. They contain no credential: only fake keys and expired device codes.
