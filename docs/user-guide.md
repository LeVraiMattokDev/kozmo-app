# Kozmo user guide

Kozmo is a small team of AI bots on your desktop. Each bot has a face, a job, a model and its own computer. You talk to a bot, it works on its computer, and you watch, steer and approve. Bots think with the AI subscriptions or API keys you already have.

## Install a container engine (recommended)

A bot's own computer is an isolated container on your machine. Kozmo needs a container engine for that; it finds the usual ones by itself.

- **Linux**: Docker Engine (docs.docker.com/engine/install) or Podman (podman.io). For Podman, also run `systemctl --user enable --now podman.socket`. If Kozmo says Docker is there but you may not use it, add yourself to the `docker` group (`sudo usermod -aG docker $USER`, then sign out and in again), or use rootless Podman.
- **macOS**: Docker Desktop, OrbStack or Podman Desktop. Open it once.
- **Windows**: Docker Desktop or Podman Desktop. Start it.

Settings shows which engine Kozmo uses, whether it runs without administrator rights ("Rootless"), and, when none is found, every place Kozmo looked. Kozmo looks again every few seconds, so starting the engine is enough. If you set an engine address in Settings, Kozmo uses only that one.

Without an engine, bots can still work directly on this machine (see below).

## First run

Kozmo offers three steps, each of which you can skip: check for a container engine, connect one provider, and create your first bot.

The first bot with its own computer takes a few minutes the first time: Kozmo downloads the computer's base system and about 1.5 GB of tools (Node.js and every agent) once. The panel on the right shows each step. Later computers are ready in seconds.

## Bots

Create a bot with the **+** next to Team. Give it a name, a role and instructions (what it is for and how it should work), choose the agent it runs on (Claude Code, Codex, OpenCode, Pi, Gemini CLI, or a custom agent), a model, and its computer.

- Drag bots in the team, or use Alt+Shift+Up/Down, to put them in your order.
- Each bot keeps a memory file, `MEMORY.md`, on its computer. It reads and updates it; you can edit it in the bot's settings (Memory).
- Archive a bot to hide it and stop its computer; undo from the notice, or restore it from Settings. Deleting a bot deletes its conversations and its computer; tick "Also erase its files" to delete its home too.

## The team

- **Bots talk to each other.** Every bot has a `kozmo` command on its computer. `kozmo ask Linus "is the build green?"` asks another bot and brings its answer back. You do not type it yourself: ask a bot to check with a teammate and it does. Each pair of bots has one conversation, which you find under the bot that was asked, with every message signed.
- **Chief of the team.** In a bot's menu, **Make chief of the team** puts a crown next to its name. The chief can add bots to the team and hand work and routines to any bot; ask it for something and it decides who does what.
- **Routines.** In a bot's menu, **Routines** lists the work it does by itself: a prompt, and when it runs (a time of day on the days you choose, or every so many minutes or hours). Run one now, pause it or delete it there. You can also just ask the bot ("every weekday at nine, check the alerts and tell me what matters") and it sets the routine up. Routines run while Kozmo is open; one whose time passed while it was closed runs when you open it again.

## Usage

**Usage**, at the bottom of the team, shows the tokens your bots spent per day, per bot and per model, and what they would have cost through each provider's API. With a subscription you are not billed that amount: it is an estimate of the same work at API prices. Prices come with the app for the models whose price could be checked; correct or add one under **API prices**. Not every agent reports its tokens: replies without a count are listed apart.

## Computers

Open a bot's computer with the screen icon at the top right (Ctrl+J, Cmd+J on macOS).

- **Activity**: every command it ran and every file it changed.
- **Terminal**: a terminal on its computer. On its own computer it is a full terminal; on this machine it runs one line at a time.
- **Files**: browse, preview, upload from this machine, download, create folders, rename and delete.
- **Shared**: folders of this machine the bot may reach (own computer only).

Controls: **Stop** and **Start**; **Reset** rebuilds the computer and keeps its home (files, memory and settings stay; programs installed elsewhere go); **Erase** deletes everything on it and starts again empty. A computer stops by itself after the idle time set in Settings.

Paths are always shown as the bot sees them: `/root/…` in its own computer, `/…` for a bot on this machine (its folder is `/`).

### The screen

A bot with its own computer has a **Screen** tab: a desktop with a browser inside the computer. Turn it on (the first time installs it in the computer: a few minutes, about 700 MB), then watch what the bot does there. **Take control** gives you the pointer and the keyboard, for example to sign in to a site for the bot; click it again to give them back. **Full window** shows the screen large. The screen is not reachable from outside the computer.

## Connecting providers

Open **Connections**. Each provider lists the ways it can connect, what each one unlocks and where it works.

| Provider | Subscription | API key |
| --- | --- | --- |
| Claude Code | Claude Pro, Max, Team, Enterprise: Sign in shows a link; sign in, paste the code into the terminal, and Kozmo keeps the token it prints. You can also paste a token from `claude setup-token`. | Anthropic |
| Codex | ChatGPT plan: Sign in shows a link and a one-time code to enter there. Device sign-in must be allowed in ChatGPT's security settings. | OpenAI |
| OpenCode | ChatGPT, GitHub Copilot or OpenCode Zen (not a Claude subscription): choose in the terminal, then follow the link. Works without any sign-in with its free models. | Anthropic, OpenAI, OpenRouter or Gemini |
| Pi | Claude subscription, ChatGPT plan or GitHub Copilot: choose in the terminal, then follow the link. | Anthropic, OpenAI, OpenRouter or Gemini |
| Gemini CLI | Google account: choose "Sign in with Google", follow the link and paste the code. | Gemini |

- Signing in with a subscription runs the provider's own sign-in program in a short-lived container, so it needs the container engine. Cancelling leaves nothing behind.
- Keys and sign-ins are kept encrypted on your machine and only given to that provider's agent: in your system keychain, or, on a Linux desktop without one, with a key file only your account can read.
- Signing in with a subscription shows steps instead of a terminal for Claude Code, Codex and Gemini CLI: open the page, then paste the code it gives you (or type the code Kozmo shows). OpenCode and Pi first ask which account to use, so their terminal is shown; paste into it with Ctrl+V or a right click.
- A connection reads "Signed in, not verified yet" until a bot has answered with it: no provider can check a sign-in without using it.
- A bot on this machine can also use the agent's own sign-in there ("Already signed in on this machine").
- Disconnect removes the credential everywhere, including every bot's computer.

When a bot cannot answer because its provider is not connected, the message box says so and offers to connect; your message is kept.

## Shared folders

In a bot's computer, open **Shared**, choose a name and a folder of this machine. It appears inside the computer as `/shared/<name>`. Choose read-only (the bot can read but not change it) or let the bot change files; you can switch either way later. Changes apply the next time the computer starts (**Restart** does it now). Files the bot creates in a shared folder belong to you.

## How much a bot may do alone

- **Asks first**: asks before it changes files and before it runs commands.
- **Edits on its own**: changes files freely, asks before commands.
- **Works on its own**: never asks.

When the bot asks, answer in the conversation (Allow once, Always allow, Deny or Reject; or the keys Y, A, N). Some agents cannot ask in some places: Pi always works on its own, and Codex in its own computer always works on its own. The editor only offers what the agent supports and says why.

A bot with its own computer works on its own by default (the computer is the boundary); a bot on this machine asks first by default.

## What "isolated" protects against, and what it does not

A bot with its own computer runs in a hardened container: it only reaches its own disk, the folders you share with it and the internet. It cannot see your other files, other bots' computers or the container engine, and it cannot gain privileges on your machine.

It does not protect:

- **Shared folders**: a bot can change or delete what you let it change.
- **Your accounts**: the bot uses your subscription or key, and anything it can do with them (and their costs) is yours. A provider's credential is reachable by that provider's agent inside the bot's computer.
- **The internet**: a bot can download, upload and call services like any program.
- **Bugs in the container engine or the kernel**: isolation is as strong as they are.

A bot **on this machine** has no isolation at all: it runs as you and can reach anything your account can. Prefer "Asks first" for it.
