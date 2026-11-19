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
| Build | electron-vite, electron-builder | AppImage, deb, pacman, NSIS and dmg from one configuration. |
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

- The renderer is untrusted. `contextIsolation` on, `sandbox` on, `nodeIntegration` off, a strict Content-Security-Policy, no remote content. It can only call the API in `src/shared/api.ts` through the preload bridge.
- The main process validates every IPC payload against the schema in `src/shared` before acting. It never trusts ids, paths or sizes from the renderer. Host paths never come from the renderer at all: folders are picked with a system dialog shown by the core, which hands the renderer an opaque folder token; uploads, downloads and shared folders open their dialogs in the core too.
- Agent output is untrusted. Text, file names, tool titles, links and terminal bytes from a bot are rendered as data. Links open in the system browser after a scheme check (`https`, `http`, `mailto` only).
- Secrets (tokens, API keys) are encrypted with Electron `safeStorage` and never sent to the renderer. The renderer only learns "connected" or "not connected".
- Nothing leaves the machine except what the agent programs and the container engine do themselves. No telemetry.

## Domain model

All types live in `src/shared/model.ts`, with a schema for each.

- **Bot**: `id`, `name`, `avatar` (body, face, palette, accessory), `role` (short label), `instructions` (the bot's standing brief), `providerId`, `model`, `autonomy` (`ask` | `auto-edit` | `full`), `computerId`, `agentCommand` (only for the custom agent: the command that starts it), `createdAt`, `updatedAt`, `archivedAt`.
- **Computer**: `id`, `kind` (`container` | `local`), `state` (`missing` | `creating` | `stopped` | `starting` | `running` | `error`), `image`, `sharedFolders` (host path, name, read-only flag), `error`. One computer belongs to exactly one bot.
- **Connection**: `providerId`, `state` (`connected` | `disconnected` | `checking` | `error`), `method` (`subscription` | `api-key` | `local-login`), `detail` (account label when the provider reports one). Never the secret.
- **Provider**: static manifest: `id`, `name`, how to install its agent in a computer, how to start it in ACP mode, how to sign in, how to check sign-in, which credentials it needs and how they reach the agent (environment variables or files in an auth volume). Providers are data in `src/main/providers/`, so adding one does not touch the rest of the code.
- **Conversation**: `id`, `botId`, `title`, `titleIsCustom` (set once the person or the agent named it, so Kozmo stops naming it from the first message), `agentSessionId`, `createdAt`, `updatedAt`, `archivedAt`.
- **Item**: one entry of a transcript, append-only with in-place updates while streaming: `user-message`, `bot-message` (Markdown text), `thought`, `tool-call` (kind, title, status, input summary, output, diff, terminal output), `plan`, `approval-request`, `notice` (errors and system notes). Every item has a stable `id`, a `seq` number per conversation and a `turnId`.
- **Turn**: `id`, `conversationId`, `state` (`queued` while the agent starts | `running` | `waiting-approval` | `completed` | `cancelled` | `failed`), stop reason, usage when the agent reports it, the user-safe error of a failed turn, start and end times.
- **Approval**: a pending question from the agent (`allow once`, `always allow`, `deny`), tied to a tool call.

## Computers

Each bot has its own computer. That is the product's central promise, so the default must be real isolation.

**Container computer (default).** One long-lived container per bot and one named volume for its home directory. The home volume is the bot's disk: its files, tools it installed, its memory and its agent's own state survive restarts and app updates. The container is created from a public base image and prepared by a bootstrap script shipped with the app (`computer/`), which installs the agent programs into a shared, read-only tools volume so that the second bot starts in seconds. No local image build on first run.

- Engine discovery: find a Docker-compatible API in this order: the user's explicit setting, `DOCKER_HOST`, the default Docker socket or named pipe, the Podman socket (rootless then system), OrbStack and Colima sockets. Report clearly when none is found and how to install one on this platform.
- Hardening: no `--privileged`, no engine socket inside, default capabilities reduced to what package installation needs, `no-new-privileges` where the engine supports it, a memory and process limit, no host network, no host paths except shared folders. The bot is root inside its own computer so it can install software.
- Shared folders: the user can share a host folder with a bot (read-only or read-write). It appears under `/shared/<name>`. This is the only way a bot reaches the user's files.
- Lifecycle: created on first use, started when a conversation needs it, stopped after an idle period or when the app quits (configurable: keep running). "Reset computer" deletes the container and recreates it, keeping the home volume; "Erase computer" also deletes the home volume, after a confirmation that names what is lost.
- Terminal and files: a terminal is an exec with a TTY through the engine API (no local PTY module). The file browser lists, reads, uploads and downloads through the engine's archive API or an exec, never through a host path.

**Local computer.** For users without a container engine, or who want a bot to work directly on this machine: a folder (by default one per bot under the app data directory, or one the user picks). The agent runs as the user with no isolation. The interface says so in plain words wherever the choice is made, and the default autonomy for a local computer is `ask`.

Both kinds implement one interface, `Computer` in `src/main/computers/`: `ensure()`, `start()`, `stop()`, `exec()`, `spawn()` (a long-lived process with piped stdio, used for agents), `openTerminal()`, `files.*`, `stats()`, `destroy()`. Everything above it is unaware of the kind.

Paths: the API and `Computer.files` use **computer paths**, absolute POSIX paths inside the computer (`/root/notes.md` in a container; in a local computer `/` is the bot's folder). A program running in the computer sees **agent paths**; `Computer.toAgentPath()` and `fromAgentPath()` convert at the boundary with agents, and every file operation proves, through symlinks, that it stays inside the computer.

A local computer has no PTY module either, so its terminal is the user's shell with piped stdio (no TTY); `TerminalSession.tty` tells the interface which kind it got.

## Agents

One ACP client implementation (`src/main/agents/`) talks to every agent. An agent process is started inside the bot's computer with `Computer.spawn()`, speaking ACP over stdio.

- A conversation maps to one ACP session. Sessions are created lazily, resumed with the agent's `session/load` when it supports it, and otherwise replayed as context from the stored transcript.
- The bot's `instructions`, its name and its role are given to the agent the way that agent supports best (system prompt parameter, or an `AGENTS.md` / `CLAUDE.md` file in the bot's home written by Kozmo). A bot's **memory** is a plain file in its home (`~/MEMORY.md`) that its instructions tell it to read and keep up to date; the user can read and edit it.
- Streaming: ACP `session/update` notifications are normalised into Items and forwarded to the renderer in batches (at most one IPC message per animation frame per conversation). The transcript is persisted as it streams, so a crash loses at most the current batch.
- Permissions: ACP permission requests become Approvals. `autonomy` decides the default: `ask` asks for edits and commands, `auto-edit` asks for commands only, `full` asks for nothing. In a container computer the default is `full` (the computer is the sandbox); in a local computer it is `ask`.
- The client side of ACP (file read/write and terminal requests from the agent) is served **inside the bot's computer** through the `Computer` interface. An agent can never read or write a host path through Kozmo.
- Cancel: `session/cancel`, then a bounded wait (5 s), then the process is killed. A turn always reaches a terminal state; nothing spins forever. Besides cancel, a running turn fails when the agent process exits (`AGENT_CRASHED`), when the agent sends nothing for 15 minutes while no approval is pending (`AGENT_TIMEOUT`), when the prompt request fails (`AGENT_ERROR`, or `NOT_SIGNED_IN` for ACP's auth error), and it is cancelled when the app quits. Turns left open by a crash of the app are closed with a notice at the next start.
- Supported providers at launch: Claude Code, Codex, OpenCode, Pi, Gemini CLI, plus "Custom agent" (any command that speaks ACP). Each is a manifest; which ACP entry point or adapter package it uses is recorded there together with the version it was verified against.

## Connections

A connection is how a provider's sign-in reaches a bot's computer.

- **Subscription sign-in** runs the provider's own sign-in command in a short-lived container with a terminal shown in the app. The resulting credential (a long-lived token where the provider offers one, otherwise its auth files in a dedicated auth volume) is stored by Kozmo and attached to every computer whose bot uses that provider.
- **API key**: pasted once, encrypted with the OS keychain (`safeStorage`; on Linux the `basic_text` fallback does not count as a keychain), injected as an environment variable.
- **Local sign-in** (local computers only): Kozmo uses whatever the provider's program on this machine is already signed in to, and only checks that it is.
- Kozmo never copies credential files out of the user's own home directory, and never shares one provider's credential with another provider's agent.

## Storage

SQLite in the app data directory, write-ahead logging, migrations numbered and applied in a transaction at start. A failed or interrupted migration leaves the previous database intact and the app says what happened. Items are stored one row each with their `seq`; large tool output is truncated in the database beyond a fixed size and kept in full only in the bot's computer.

## The API between interface and core

`src/shared/api.ts` defines every call (`bots.list`, `bots.create`, `conversations.send`, `computers.openTerminal`, …) and every event (`item.upsert`, `turn.changed`, `computer.changed`, `connection.changed`, …) with schemas, and documents when each event fires and what ordering it guarantees. `src/shared/ipc.ts` derives both sides from it: the core must implement every call (a missing one is a compile error), and inputs are validated before any handler runs.

The preload script exposes that API as `window.kozmo` in its transport form, `invoke(name, input)` and `subscribe(listener)`; the renderer turns it into the typed `KozmoApi` with `createApiClient`. Errors travel inside a result envelope rather than as thrown IPC errors, because Electron reduces thrown errors to a string and their code would be lost. The renderer has no other way to reach the system.

Streaming transcripts arrive as `item.upsert` events carrying `upsert` changes (a whole item) and `append` changes (text added to a message the renderer already has), at most one event per animation frame per conversation, in `seq` order, saved to disk before they are sent. A turn's `turn.changed` always follows its pending item changes.

A second implementation of the same API, `src/renderer/dev/mockApi.ts`, runs entirely in the browser with scripted bots. The interface is built and tested against it, and it powers `npm run dev:ui` for design work without Electron.

## Interface

- Left rail: the team. Each bot shows its avatar and a state: idle, working, or waiting for you. Below: Connections and Settings.
- Centre: the selected bot's conversation, with a composer that is always ready.
- Right panel, on demand: the bot's computer with Activity, Terminal and Files.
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

To stay inside them: the transcript is virtualised; a streaming message re-renders only itself; Markdown is parsed incrementally and off the critical path; code highlighting runs in a worker; stores are subscribed with selectors; no layout is read during streaming.

The harness is `tests/perf/`. It reports for now (`KOZMO_PERF_ENFORCE=1` makes it fail). Until the transcript is virtualised, a conversation opens with its most recent 200 items and loads earlier ones on request, and off-screen items use `content-visibility: auto`.

## Tests and delivery

- Unit tests (Vitest) for every module in `src/main` and `src/shared`, and for interface logic.
- End-to-end tests (Playwright driving Electron) run the packaged app with a **fake agent** (`tests/fake-agent/`), an ACP program with scripted scenarios: streaming, tool calls, approvals, errors, a crash, a hang. They run on Linux, Windows and macOS in CI using local computers, so they need no container engine.
- Container tests run on Linux against Docker and against Podman.
- CI (GitHub Actions) on every push: lint, typecheck, unit tests, build, end-to-end tests on `ubuntu`, `windows`, `macos`, and in an Arch Linux container; unsigned installers are uploaded as artifacts.

## Layout

```
src/shared/      model, schemas, API contract (no Node, no DOM)
src/main/        core: storage, computers, agents, providers, connections, IPC handlers
src/preload/     the bridge
src/renderer/    interface
computer/        bootstrap scripts that prepare a bot's computer
tests/           fake agent, end-to-end tests, performance tests
docs/            this file and user-facing docs
```

## Not in the first version

Scheduled tasks, bot-to-bot delegation, a live browser view, computers on a remote server over SSH, a phone companion and auto-update. The `Computer` and provider interfaces are shaped so that these can be added without rewriting what exists.

## Status of this build

Built and tested: storage and migrations, local computers, the ACP client, the custom agent and the fake agent, event delivery, the Electron shell and its security policy, the API contract with its in-browser mock, and a plain interface that proves the slice end to end.

Not built yet, and rejecting with `NOT_AVAILABLE_YET` where reachable: container computers and engine discovery (`ContainerComputer`, `detectEngine`), subscription sign-in sessions, the real providers (Claude Code, Codex, OpenCode, Pi, Gemini CLI), the `computer/` bootstrap scripts, and the real interface design. Bots with a container computer cannot be created until container computers exist.

## Toolchain notes

- SQLite is Node's built-in `node:sqlite`, available without a flag in the Node of the pinned Electron (Electron 45, Node 24).
- TypeScript is pinned to 6.0: typescript-eslint, which the lint rules need, supports TypeScript below 6.1.
- Electron no longer downloads its binary at install time; `npm install` runs `scripts/install-electron.mjs` so the tree is complete before tests and builds.
- The fake agent provider exists only in development builds, or in any build when `KOZMO_ENABLE_FAKE_AGENT=1` (end-to-end tests of packaged builds).
