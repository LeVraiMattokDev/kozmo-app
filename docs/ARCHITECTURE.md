# Kozmo architecture

This document is the contract for everyone building Kozmo. When the code and this document disagree, fix one of them in the same change.

## What Kozmo is

Kozmo is a desktop app for a small team of AI bots. Each bot has a face, a job description, a model and **its own computer**. You talk to a bot, it works on its computer, and you watch, steer and approve.

Bots run on the AI subscriptions and accounts the user already has. Kozmo drives the official agent programs (Claude Code, Codex, OpenCode, Pi, Gemini CLI, and any agent that speaks the Agent Client Protocol) and never proxies or stores model traffic itself.

Three things must be true of every release:

1. **Fluid.** The interface never stutters. See the budgets below; they are tested.
2. **Clean.** Few features, each finished. No setting that most people would never touch. No dead ends, no raw error text.
3. **Predictable.** A bot only touches its own computer and the folders the user shared with it.

Kozmo runs on Linux (including Arch), Windows and macOS.

## Stack

| Part | Choice | Why |
| --- | --- | --- |
| Shell | Electron | The same Chromium on every platform, so rendering speed and behaviour are identical on Arch, Windows and macOS, and the packaged app can be driven by end-to-end tests. |
| Language | TypeScript, strict, everywhere | One language for the interface, the core and the tests. |
| Build | electron-vite, electron-builder | AppImage, deb, rpm, pacman, NSIS and dmg from one configuration (`electron-builder.config.mjs`; see `docs/releasing.md`). |
| Interface | React 19, Tailwind v4 with design tokens as CSS variables, Radix primitives for dialogs, menus and popovers | Accessible behaviour from maintained primitives; all visual design is ours. |
| State | Zustand stores fed by typed events from the core | Small, selector-based, no accidental re-renders. |
| Agents | Agent Client Protocol (`@agentclientprotocol/sdk`) | One client for every agent instead of one hand-written adapter per vendor. |
| Computers | Docker-compatible engines through their API (Docker Engine, Docker Desktop, Podman, OrbStack, Colima) | The one isolation layer that exists on all three platforms. |
| Storage | SQLite in the app data directory | One file, transactional, easy to back up. Prefer Node's built-in `node:sqlite`; use a native module only if the built-in one is unavailable in the shipped Electron. |
| Tests | Vitest, Playwright driving the real Electron app | The suite runs against the app users get, on all three platforms in CI. |

Avoid native Node modules. Each one is a build risk on three platforms. Add one only when there is no pure alternative, and prove in CI that it builds everywhere.

## Processes and trust

```
renderer (sandboxed, no Node)  ──typed IPC──►  main process (the core)
                                                   ├── storage (SQLite)
                                                   ├── computers (container engine API, or local folders)
                                                   ├── agents (one ACP process per live conversation, inside the bot's computer)
                                                   └── connections (credentials in the OS keychain)
```

- The renderer is untrusted. `contextIsolation` on, `sandbox` on, `nodeIntegration` off, a strict Content-Security-Policy, no remote content, and no file of this machine but the interface's own (Chromium lets a `file:` page read and run any `file:` URL, so the core refuses every other one). It can only call the API in `src/shared/api.ts` through the preload bridge.
- The main process validates every IPC payload against the schema in `src/shared` before acting. It never trusts ids, paths or sizes from the renderer. Host paths never come from the renderer at all: folders are picked with a system dialog shown by the core, which hands the renderer an opaque folder token; uploads, downloads and shared folders open their dialogs in the core too.
- Agent output is untrusted. Text, file names, tool titles, links and terminal bytes from a bot are rendered as data. Links open in the system browser after a scheme check (`https`, `http`, `mailto` only).
- Secrets (tokens, API keys) are encrypted with Electron `safeStorage` and never sent to the renderer. The renderer only learns "connected" or "not connected".
- Nothing leaves the machine except what the agent programs and the container engine do themselves. No telemetry.

## Domain model

All types live in `src/shared/model.ts`, with a schema for each.

- **Bot**: `id`, `name`, `avatar` (body, face, palette, accessory), `role` (short label), `instructions` (the bot's standing brief), `providerId`, `model`, `autonomy` (`ask` | `auto-edit` | `full`), `computerId`, `agentCommand` (only for the custom agent: the command that starts it), `createdAt`, `updatedAt`, `archivedAt`, `position` (the person's order of the team, kept by the core and changed with `bots.reorder`; a new bot goes last, an archived one keeps its place).
- **Computer**: `id`, `kind` (`container` | `local`), `state` (`missing` | `creating` | `stopped` | `starting` | `running` | `error`), `image`, `sharedFolders` (host path, name, read-only flag), `error`. One computer belongs to exactly one bot.
- **Connection**: `providerId`, `state` (`connected` | `disconnected` | `checking` | `error`), `method` (`subscription` | `api-key` | `local-login`), `detail` (account label when the provider reports one), `verified` and `verifiedAt` (a bot's request already succeeded with this credential; until then the interface says "signed in, not verified yet"). Never the secret. Providers describe each way to connect to the interface (`ProviderInfo.connectionMethods`: label, instructions, what it unlocks, which kinds of computer it serves, whether a subscription token may be pasted), the autonomy levels they honour per kind of computer, whether their program is installed on this machine, and whether they work without any sign-in.
- **Provider**: static manifest in `src/main/providers/`: how the agent starts in ACP mode on each kind of computer (`runtimes`), the environment and ACP session mode of each autonomy level it supports, where its brief goes, how its model is chosen, each way to sign in with how the credential is delivered (`env`, `shared-file`, `copied-file`), whether it works signed out, whether an API key needs ACP `authenticate`, and the versions verified. Every difference between agents lives in the manifests; the rest of the core is provider-agnostic, so adding one does not touch it.
- **Conversation**: `id`, `botId`, `title`, `titleIsCustom` (set once the person or the agent named it, so Kozmo stops naming it from the first message), `agentSessionId`, `createdAt`, `updatedAt`, `archivedAt`.
- **Item**: one entry of a transcript, append-only with in-place updates while streaming: `user-message`, `bot-message` (Markdown text), `thought`, `tool-call` (kind, title, status, input summary, output, diff, terminal output), `plan`, `approval-request`, `notice` (errors and system notes). Every item has a stable `id`, a `seq` number per conversation and a `turnId`.
- **Turn**: `id`, `conversationId`, `state` (`queued` while the agent starts | `running` | `waiting-approval` | `completed` | `cancelled` | `failed`), stop reason, usage when the agent reports it, the user-safe error of a failed turn, start and end times.
- **Approval**: a pending question from the agent (`allow once`, `always allow`, `deny`), tied to a tool call.

## Computers

Each bot has its own computer. That is the product's central promise, so the default must be real isolation.

**Container computer (default).** One long-lived container per bot and one named volume for its home directory (`/root`). The home volume is the bot's disk: its files, its memory and its agent's own state survive restarts and app updates. The container is created from a public base image pinned by digest (`buildpack-deps:trixie`, in `computer/versions.json`: git, compilers, Python, curl; nothing installed at creation) and uses a shared, read-only **tools volume** mounted at `/opt/kozmo` (Node.js, `tini`, ripgrep, jq, fd, and every agent with its ACP adapter). The tools volume is prepared once per engine by `computer/bootstrap.sh` in a short-lived installer container, and again only when the app's `computer/` folder changes (a fingerprint of it is stored in the volume). Quitting the app while the volume is being prepared removes the installer at once (the quit does not wait for it, and nothing keeps downloading afterwards); the bootstrap is resumable, so the next start carries on from what is complete. No local image build. `computer/` ships with the app as an extra resource.

- Engine discovery: find a Docker-compatible API in this order: the user's explicit setting (never replaced by another engine), `DOCKER_HOST`, the Docker CLI's current context (`~/.docker/config.json`; Docker Desktop, Colima, Rancher Desktop and OrbStack register one), then the platform's sockets and named pipes (Linux: Docker rootful and rootless, Podman rootless and system, Docker Desktop, Rancher Desktop, Colima; macOS: Docker Desktop, OrbStack, Colima, Rancher Desktop, Podman machine, `/var/run/docker.sock`; Windows: `docker_engine`, then `podman-machine-default`). Each candidate is asked `/_ping` and `/version`; the API version is negotiated (Kozmo speaks 1.41 to 1.47, so Docker 29's minimum of 1.44 and Podman's 1.41 both work). A socket this user may not use is reported as such with the fix. Kozmo re-checks on demand, after a request fails because the engine is gone, and every few seconds while container computers exist, and tells the interface (`engine.changed`).
- The engine client is `node:http` only (no dockerode, no native module): typed errors, timeouts, image pulls with progress, and exec streams hijacked by hand with a decoder for Docker's multiplexed stdout/stderr frames.
- Hardening: `CapDrop: ALL` plus `CHOWN DAC_OVERRIDE FOWNER FSETID SETUID SETGID SETFCAP KILL NET_BIND_SERVICE` (what `apt-get` and common maintainer scripts need), `no-new-privileges`, the engine's default seccomp profile, memory (half of this machine, 1 to 8 GiB) and process (2048) limits, CPUs on Docker, no host network, no engine socket, no host path except shared folders, `tini` from the tools volume as PID 1 (the engines' own init is not portable to rootless Podman). The bot is root inside its own computer so it can install software; on rootless Podman that root is the user on the host. Podman's default seccomp profile lets a bot create nested user namespaces (Docker's refuses); they give no privilege outside the container.
- Shared folders: the user can share a host folder with a bot (read-only or read-write). It appears under `/shared/<name>`. This is the only way a bot reaches the user's files. Kozmo keeps the folder's real path and checks before every start that it still resolves to exactly that folder, because the engine follows links when it mounts: a bot that can write next to a shared folder could otherwise replace it with a link to any folder of this machine. Kozmo's data directory and every folder that holds a container engine socket Kozmo knows of are never visible to a bot: such a folder cannot be shared, and inside a shared folder that contains one it is covered by an empty, read-only folder (any engine socket gives control of this machine). A change applies the next time the computer starts: the container is saved to an image first and recreated from it, so what the bot installed survives. On a rootful engine on Linux (Docker, or Podman run as root), files the bot creates there belong to root on the host, so after each turn and before stopping Kozmo hands them back to the user and clears set-user and set-group bits of files, using the tools volume's Node.js rather than programs the bot could replace. Between two of these clean-ups, and against a bot that subverts its own computer's system libraries, root in the computer can leave a program there that runs as root (or as another user) on this machine: on a rootful engine, share a folder read-write only with a bot you trust, or use rootless Docker or Podman.
- Lifecycle: created on first use (with progress: `computer.progress`), started when a conversation needs it, stopped after the idle time in the settings (only when no turn runs and no terminal is open; a message sent while it stops waits for the stop and then starts it again) and when the app quits (unless the settings keep computers running; then only Kozmo's processes in them end). "Reset computer" deletes the container and recreates it, keeping the home volume (installed packages are lost); "Erase computer" also deletes the home volume.
- Recovery: a container stopped, whose main process was killed, or removed behind Kozmo's back is started or recreated (with its home) by the next operation that needs it; when the engine comes back, every computer's state is read again.
- Processes: everything Kozmo starts in a computer runs through a wrapper that writes its pid (also its process group) to `/run/kozmo` (a tmpfs), because the pid the engine reports is a host pid. Cancel and kill signal the group from inside the container. One **lifeline** exec per computer and Kozmo process keeps its stdin open; when Kozmo exits or crashes the engine closes it and the lifeline ends every process that instance started. Agents also exit on stdin EOF.
- Terminal and files: a terminal is an exec with a TTY through the engine API (no local PTY module), resized with the exec resize call. Files go through a small script run by the tools volume's Node.js inside the computer, and uploads and downloads through `tar` inside the computer, so a bot's symlinks resolve inside its own computer; Kozmo's tar reader never creates links or writes outside the destination on this machine.
- Names and labels: every engine object Kozmo creates is named `kozmo-…` (`kozmo-test-…` in tests) and labelled `app.kozmo.managed`, `app.kozmo.role` and `app.kozmo.owner` (a random id of the installation). Kozmo only lists, changes or removes objects with its own owner label, and removes its leftovers (installer and sign-in containers, computers of deleted bots) when it finds the engine.

**Local computer.** For users without a container engine, or who want a bot to work directly on this machine: a folder (by default one per bot under the app data directory, or one the user picks). The agent runs as the user with no isolation. The interface says so in plain words wherever the choice is made, and the default autonomy for a local computer is `ask`.

Both kinds implement one interface, `Computer` in `src/main/computers/`: `ensure()`, `start()`, `stop()`, `exec()`, `spawn()` (a long-lived process with piped stdio, used for agents), `openTerminal()`, `files.*`, `stats()`, `destroy()`, `settle()` (end of a turn: hand shared files back) and `lastActivityAt()`. Everything above it is unaware of the kind.

Paths: the API and `Computer.files` use **computer paths**, absolute POSIX paths inside the computer (`/root/notes.md` in a container; in a local computer `/` is the bot's folder). A program running in the computer sees **agent paths**; `Computer.toAgentPath()` and `fromAgentPath()` convert at the boundary with agents, and every file operation proves, through symlinks, that it stays inside the computer.

The interface only ever shows computer paths. On a local computer an agent names files by this machine's paths, so the transcript normalisation (`src/main/agents/transcript.ts`, with `hostPathsToComputerPaths` in `computers/paths.ts`) rewrites the computer's folder into computer paths in everything that reaches the interface: tool titles and inputs, diffs, locations, tool and terminal output, plans, approvals, notices and streamed text (a path split across chunks is held back until it is complete). The host folder of a local computer is shown only where the person looks at where that folder lives (the computer panel's notice and the erase confirmations). A local computer's interactive terminal is the person's own shell and is shown as it is.

A local computer has no PTY module either, so its terminal is the user's shell with piped stdio (no TTY); `TerminalSession.tty` tells the interface which kind it got.

## Agents

One ACP client implementation (`src/main/agents/`) talks to every agent. An agent process is started inside the bot's computer with `Computer.spawn()`, speaking ACP over stdio.

- A conversation maps to one ACP session. Sessions are created lazily, resumed with the agent's `session/load` when it supports it, and otherwise replayed as context from the stored transcript.
- The bot's `instructions`, its name and its role are given to the agent the way that agent supports best, as its manifest says: ACP `systemPrompt` (Claude Code, Codex), or a file Kozmo writes before each session where the agent reads it (in a container: `~/.config/opencode/AGENTS.md`, `~/.pi/agent/APPEND_SYSTEM.md`, `~/.gemini/GEMINI.md`; on a local computer `AGENTS.md` / `GEMINI.md` in the bot's folder, marked as Kozmo's on its first line; a file there that Kozmo did not write, as in a folder the person picked, is never replaced, and the brief then goes with the first message of each session). A bot's **memory** is a plain file in its home (`~/MEMORY.md`, created when missing) that its instructions tell it to read and keep up to date; the user can read and edit it.
- Streaming: ACP `session/update` notifications are normalised into Items and forwarded to the renderer in batches (at most one IPC message per animation frame per conversation). The transcript is persisted as it streams, so a crash loses at most the current batch.
- Permissions: `autonomy` decides the default: `ask` asks for edits and commands, `auto-edit` asks for commands only, `full` asks for nothing. In a container computer the default is `full` (the computer is the sandbox); in a local computer it is `ask`. Each manifest lists the levels its agent can honour and what each needs: an ACP session mode set on every new and loaded session (Claude Code `default`/`acceptEdits`/`bypassPermissions`, Gemini CLI `default`/`autoEdit`/`yolo`, Codex `agent-full-access`), environment (`IS_SANDBOX=1` for Claude Code as root, `GEMINI_CLI_TRUST_WORKSPACE`, OpenCode's `OPENCODE_PERMISSION`). Pi has no permission system and is always `full`; Codex's own sandbox cannot start in a container, so Codex bots there are `full` only. A level an agent refuses fails the turn with a plain error. ACP permission requests become Approvals, filtered by the same rules.
- The client side of ACP (file read/write and terminal requests from the agent) is served **inside the bot's computer** through the `Computer` interface. An agent can never read or write a host path through Kozmo.
- Sign-in over ACP: Kozmo reads `authMethods` from `initialize` every time (ids differ between agents and versions); with an API key it calls `authenticate` with the method whose `_meta` declares `api-key` when the manifest says the agent needs it (Codex). Kozmo declares URL-mode elicitation; a page an agent asks the person to open is shown in the transcript.
- Models: from the session's `configOptions` (category `model`), or the non-standard `models` field when that is all an agent offers (Gemini CLI, whose model is then chosen per process with `GEMINI_MODEL`); `providers.models` merges what agents reported with the manifest's list. Changing a bot's model, brief or autonomy restarts its agents.
- Cancel: `session/cancel`, then a bounded wait (5 s), then the process is killed. A turn always reaches a terminal state; nothing spins forever. Besides cancel, a running turn fails when the agent process exits (`AGENT_CRASHED`, with "ran out of memory" for exit 137), when the agent sends nothing for 15 minutes while no approval is pending (`AGENT_TIMEOUT`), when the prompt request fails (`AGENT_ERROR`, or `NOT_SIGNED_IN` with the provider's own hint for an authentication failure), and it is cancelled when the app quits. Turns left open by a crash of the app are closed with a notice at the next start.
- Supported providers: Claude Code, Codex, OpenCode, Pi, Gemini CLI, plus "Custom agent" (any command that speaks ACP). Each is a manifest; which ACP entry point or adapter package it uses is recorded there together with the version it was verified against. Details and evidence: `docs/providers.md`.

## Connections

A connection is how a provider's sign-in reaches its bots. There is one per provider, and one provider's credential is never given to another provider's agent.

- **API key**: pasted once, encrypted with the OS keychain (`safeStorage`; on Linux the `basic_text` fallback does not count as a keychain: a desktop without a keychain service gets a random key file, mode 0600, in the data folder, and `app.info` reports `secretStorage: 'file'`), injected as an environment variable of each agent process (never in the container's own environment, which `inspect` shows). For agents that take keys of several vendors (OpenCode, Pi) the variable follows the key's prefix.
- **Subscription**, three ways, as each provider allows:
  - **Token in the keychain** (`env`): Claude Code. `claude setup-token` prints a one-year token, which Kozmo reads from the sign-in terminal (or the person pastes with `connections.setSubscriptionToken`) and injects as `CLAUDE_CODE_OAUTH_TOKEN`. Nothing is written in any computer.
  - **Shared auth volume** (`shared-file`): Codex, OpenCode, Pi. One volume per provider and installation (`kozmo-auth-<installation>-<provider>`, so another Kozmo on the same engine never mounts it), mounted read-write at `/opt/kozmo-auth/<provider>` only in that provider's bots; the agent's credential file in the bot's home is a symlink to it, so refreshes are shared. Kozmo checks the link before each start.
  - **Copied file** (`copied-file`): Gemini CLI. Its credential file is kept in the keychain and copied (mode 0600) into each Gemini bot's home before its agent starts, with the setting that selects it.
- **Sign-in session**: the provider's own sign-in program runs in a short-lived, hardened container with a TTY; its output and the person's keystrokes flow through `connections.signIn.*` and `signIn.output`. Kozmo detects the sign-in link and one-time code (`SignInSession.link`, `userCode`), and completion per provider (a token printed, the program exiting with the credential file in place, or the file appearing). It can be cancelled at any time, times out after 20 minutes, and the container is always removed.
- **Local sign-in** (local computers only): Kozmo uses whatever the provider's program on this machine is already signed in to, checks that the program is installed (and says what to install when it is not), and never reads or copies credential files from the user's home.
- **Checking**: no agent can validate a credential without using it, so `connections.check` only says whether one is in place ("signed in, not yet verified"); `verified` becomes true after the first successful turn.
- **Changing a bot's provider** removes the old provider's sign-in from its computer (the copied credential, or the link to the shared one) and stops the computer, so its next start recreates it without the old provider's auth volume.
- **Disconnect** removes the credential everywhere: the keychain, the auth volume's files, and every copy in bots' homes (running or not), and stops that provider's agents.

## Storage

SQLite in the app data directory, write-ahead logging, migrations numbered and applied in a transaction at start. A failed or interrupted migration leaves the previous database intact and the app says what happened. Items are stored one row each with their `seq`; large tool output is truncated in the database beyond a fixed size and kept in full only in the bot's computer. A single message or thought beyond a million characters is cut, with a mark.

## The API between interface and core

`src/shared/api.ts` defines every call (`bots.list`, `bots.create`, `bots.reorder`, `conversations.send`, `computers.openTerminal`, `computers.setSharedFolderReadOnly`, `connections.setSubscriptionToken`, …) and every event (`item.upsert`, `turn.changed`, `computer.changed`, `computer.progress`, `engine.changed`, `connection.changed`, …) with schemas, and documents when each event fires and what ordering it guarantees. `src/shared/ipc.ts` derives both sides from it: the core must implement every call (a missing one is a compile error), and inputs are validated before any handler runs.

The preload script exposes that API as `window.kozmo` in its transport form, `invoke(name, input)` and `subscribe(listener)`; the renderer turns it into the typed `KozmoApi` with `createApiClient`. Errors travel inside a result envelope rather than as thrown IPC errors, because Electron reduces thrown errors to a string and their code would be lost. The renderer has no other way to reach the system.

Streaming transcripts arrive as `item.upsert` events carrying `upsert` changes (a whole item) and `append` changes (text added to a message the renderer already has), at most one event per animation frame per conversation, in `seq` order, saved to disk before they are sent. A turn's `turn.changed` always follows its pending item changes.

A second implementation of the same API, `src/renderer/dev/mockApi.ts`, runs entirely in the browser with scripted bots. The interface is built and tested against it, and it powers `npm run dev:ui` for design work without Electron.

## Interface

`src/renderer/`: React 19 with one Zustand store (`store/store.ts`) fed by the core's events, read through narrow selectors, and a small interface store (`store/ui.ts`) for panels, dialogs, drafts and toasts.

- Left rail: the team in the person's order (drag, or Alt+Shift+Arrow keys), each bot with its avatar and state: ready, working, waiting for you, preparing its computer, not connected (only when the bot truly cannot answer: not for free models or an agent signed in on this machine). Below: Connections and Settings.
- Centre: the selected bot's conversation and a composer that is always ready (messages typed while the bot works are queued). The composer says why it cannot send and what to do: provider not connected (with the ways to connect), container engine not running, agent not installed on this machine.
- Right panel, on demand: the bot's computer, with its state and controls (start, stop, reset, erase), live stats, preparation progress from `computer.progress` (the first container computer downloads about 1.5 GB of tools once, and says so), and Activity, Terminal, Files and Shared (folders of this machine, each switchable between read-only and read-write).
- Bot editor: profile, agent, model, and only the autonomy levels the chosen agent honours on that kind of computer, with the reason when some are not offered; for a local computer, whether the agent's program is installed and the command to install it.
- Connections: one card per provider listing its ways to connect from `connectionMethods`; the sign-in dialog follows the provider's `guide`: steps (open the page, then paste the code it gives, or type the code shown) for Claude Code, Codex and Gemini CLI, whose program runs in a wide hidden terminal so links and tokens are printed whole; the program's own terminal for OpenCode and Pi, which ask questions first. Links are opened and text is copied through the core (the interface holds no clipboard permission), and a code the provider refuses ends the sign-in with the provider's words.
- Settings and first run show the engine in detail (which one, rootless or not, its address), and when none is found, every place Kozmo looked and how to install one on this platform. While no engine is found the interface looks again every few seconds, and toasts say when an engine used by isolated computers stops or comes back.
- First run: check for a container engine, connect one subscription, create the first bot. Three steps, skippable.

Design rules: one typeface family shipped with the app, one accent colour, a dark and a light theme from the same tokens, 4 px spacing grid, motion only on `transform` and `opacity`, never longer than 200 ms, and none when the system asks for reduced motion. Every interactive element is reachable and operable from the keyboard and has an accessible name.

Performance budgets, measured by tests on the packaged app with a 2,000-item conversation:

| Interaction | Budget |
| --- | --- |
| Window to first interactive frame | 1,000 ms |
| Switching bot or conversation | 50 ms to the next frame |
| Streaming a reply | no frame over 32 ms, median at display rate |
| Typing in the composer | 16 ms per keystroke |
| Scrolling the transcript | no frame over 32 ms |

To stay inside them: the transcript is virtualised (`lib/virtual/chatVirtualizer.ts`: only rows near the viewport are mounted, measured heights are kept, the view follows the bottom while pinned and keeps the reading position otherwise); a streaming message re-renders only itself; Markdown is parsed incrementally and off the critical path; code highlighting runs in a worker; stores are subscribed with selectors; no layout is read during streaming; conversations likely to be opened next are loaded and laid out in idle time. A conversation opens with its most recent 200 items and loads earlier ones as the person scrolls up.

The harness is `tests/perf/` (`npm run test:perf`; `KOZMO_PERF_ENFORCE=1` makes a missed budget fail). Frame budgets are judged on the frames Kozmo produces: frame intervals come in whole display refreshes, so every interval over 32 ms is checked against a trace of the renderer and counts when its main thread worked more than 32 ms for it (busy time in the interval, or one task across it). A refresh missed while the renderer was idle, waiting on the compositor (which rasterises in software on machines without a GPU), is reported but does not fail; neither does a frame of 17 to 32 ms of work, which the budget allows. Compositor and raster cost is therefore not covered by this check. The container end-to-end suite also measures, from a container, the time from a key press in the terminal to its echo on screen and from an agent's chunk leaving the container to being on screen (`test-results/latency.json`).

## Tests and delivery

- Unit tests (Vitest) for every module in `src/main` and `src/shared`, and for interface logic.
- End-to-end tests (Playwright driving Electron) run the packaged app with a **fake agent** (`tests/fake-agent/`), an ACP program with scripted scenarios: streaming, thoughts, plans, tool calls, approvals, files, paths, errors, a crash, a hang. The default suite (`npm run test:e2e`) runs on Linux, Windows and macOS in CI using local computers, with the app pointed at an engine address where nothing answers, so it behaves the same with or without an engine on the machine. `npm run test:e2e:containers` (opt-in) drives the real app against Docker: preparation with progress, every scenario in an isolated computer, terminal, files, shared folders, lifecycle, each provider's sign-in up to the person's step, Podman going away and coming back, latency, and with `KOZMO_TEST_REAL_OPENCODE=1` a real conversation with OpenCode. Its engine objects are named `kozmo-test-e2e-…` and removed at the end. `KOZMO_SHOTS_DIR` makes either suite save screenshots of each flow.
- Container tests (`npm run test:containers`, engine chosen with `KOZMO_TEST_ENGINE=docker|podman`) run against real engines: lifecycle, hardening probes, `apt-get`, persistence, shared-folder ownership, terminal, files, recovery, every fake-agent scenario inside a container, agent death when the app is killed, each real agent signed out and its sign-in up to the person's step. `KOZMO_TEST_REAL_OPENCODE=1` adds a real conversation with OpenCode's free model. CI runs them on Ubuntu with Docker. Every engine object they create is named `kozmo-test-…` and removed.
- CI (GitHub Actions) on every push: lint, typecheck, unit tests, build, end-to-end tests on `ubuntu`, `windows`, `macos`, and in an Arch Linux container; unsigned installers for every platform are built on native runners, installed and launched (Linux packages in Debian, Ubuntu, Fedora and Arch containers), and uploaded as artifacts. Releases are drafted by `.github/workflows/release.yml`.

## Layout

```
src/shared/      model, schemas, API contract (no Node, no DOM)
src/main/        core: storage, computers, agents, providers, connections, IPC handlers
src/preload/     the bridge
src/renderer/    interface
computer/        the tools volume: bootstrap.sh, versions.json, one lockfile per agent
tests/           fake agent, unit, container, end-to-end and performance tests
docs/            this file and user-facing docs
build/           icons (from build/icon.svg), packaging scripts and metadata
packaging/       Arch PKGBUILD and the installers' smoke tests
```

## The team: messages between bots, routines, the chief

`src/main/team/`. Every bot's computer gets a `kozmo` command (`scripts/kozmo.mjs`, written into `~/.kozmo/bin` when the bot's agent is prepared; on the path in a container, through the agent's `PATH` on a local computer). It talks to a **bridge** (`scripts/bridge.mjs`), a process Kozmo runs in the computer with `Computer.spawn`: the command connects to the bridge's socket file (mode 0600) inside the computer, and the bridge exchanges JSON lines with the core over its own standard streams. No network port is opened and nothing outside the computer reaches the socket. The command sends its arguments; all logic is in `TeamService.command`, which knows the bot from the bridge the request came through.

- **Messages between bots**: `kozmo ask <bot> <message>` starts a turn in the one conversation the two bots share (`Conversation.origin = { kind: 'bot', botId }`, owned by the bot that is asked) and returns the reply; `kozmo tell` does not wait. Messages carry an `author`, shown in the transcript, and the agent is told who wrote. A bot cannot ask a bot that is waiting for it, and a request is passed along three bots at most.
- **Routines**: a prompt sent to a bot on a schedule (`RoutineSchedule`: a time of day on chosen week days, local time, or an interval of at least five minutes), each in its own conversation (`origin.kind === 'routine'`). A timer in the core looks for due routines every twenty seconds; a routine whose time passed while Kozmo was closed runs once at the next start. Routines only run while Kozmo is open. The person manages them in the bot's Routines tab (`routines.*`); a bot makes its own with `kozmo routine add`.
- **The chief**: `Settings.chiefBotId`, set with `bots.setChief`. The chief may also create bots (`kozmo bot create`, at most 24 in a team) and give routines to any bot.

## The screen of a computer

`src/main/computers/desktop.ts`. A container computer can have a graphical desktop (Xfce, with Chromium) on a TigerVNC server that listens only on a socket file inside the computer (`-rfbunixpath`, `-rfbport -1`). The packages are installed in the computer the first time (they are not in the tools volume) and again after a reset. The interface draws the screen with noVNC over a channel that goes through the API (`computers.desktop.connect`, `desktop.data`, `computers.desktop.send`): the core runs a relay process in the computer that copies bytes between its standard streams and the socket. The person watches by default and takes the pointer and keyboard on request. Agents in container computers get `DISPLAY=:1`, so the windows of programs a bot starts show there. A computer whose screen is on is not stopped for being idle.

## Usage

Each turn keeps the tokens its agent reported in the prompt result (`Usage`: input, output, cache reads and writes), with the provider and the model that answered. `usage.summary` sums them per day, bot and model and prices them from `src/main/usage.ts` (built-in public API prices, each with its source and date, and the person's own in `Settings.prices`). A model without a price is counted in tokens and left out of the cost; replies whose agent reported no tokens are counted apart.

## Not in the first version

Computers on a remote server over SSH, a phone companion and auto-update. The `Computer` and provider interfaces are shaped so that these can be added without rewriting what exists.

## Status of this build

Built and tested: storage and migrations, local computers, container computers on Docker and rootless Podman (engine discovery, the tools volume, hardening, lifecycle, recovery, terminal, files, stats, shared folders), the ACP client, the five real providers and the custom and fake agents, connections (API keys, subscription tokens, shared and copied credential files, sign-in sessions), event delivery, the Electron shell and its security policy, the API contract with its in-browser mock, and the interface described above, end to end on the real app (with the fake agent on local and container computers, and a real OpenCode conversation in a container).

Not verified: Windows named pipes and macOS engines are implemented from documentation but untested; subscription credentials of each provider are verified only up to the point where a real account is needed (see `docs/providers.md`); on Linux machines without a keyring, keys and tokens are protected by a key file rather than a keychain (by design), so the end-to-end tests stand in for the keychain.

## Toolchain notes

- SQLite is Node's built-in `node:sqlite`, available without a flag in the Node of the pinned Electron (Electron 45, Node 24).
- TypeScript is pinned to 6.0: typescript-eslint, which the lint rules need, supports TypeScript below 6.1.
- Electron no longer downloads its binary at install time; `npm install` runs `scripts/install-electron.mjs` so the tree is complete before tests and builds.
- The fake agent provider exists only in development builds, or in any build when `KOZMO_ENABLE_FAKE_AGENT=1` (end-to-end tests of packaged builds). In a container computer Kozmo copies it into the bot's home and runs it with the tools volume's Node.js.
- The ACP adapters moved: `@agentclientprotocol/claude-agent-acp` and `@agentclientprotocol/codex-acp` replace the deprecated `@zed-industries/*` packages, and `@earendil-works/pi-coding-agent` replaces `@mariozechner/pi-coding-agent`.
