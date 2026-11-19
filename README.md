# Kozmo

A desktop app for a small team of AI bots. Each bot has a face, a job, a model and its own computer. You talk to it, it works on its computer, and you watch, steer and approve.

Bots run on the AI subscriptions and accounts you already have: Claude Code, Codex, OpenCode, Pi, Gemini CLI, or any agent that speaks the Agent Client Protocol.

Kozmo is being rebuilt from the ground up. Nothing is published yet.

- [Install](docs/install.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Contributing](CONTRIBUTING.md)
- [Releasing](docs/releasing.md)

## Install

Kozmo runs on Linux (deb, rpm, pacman and AppImage), Windows 10 and 11 (installer or portable zip) and macOS 12 and later (dmg), on x86-64 and arm64. Each bot's computer is a container, so you also want a container engine: Docker or Podman on Linux, Docker Desktop, OrbStack or Podman Desktop on macOS and Windows. [docs/install.md](docs/install.md) has the steps for each system, how to uninstall, and where your data lives.

## Develop

You need Node.js 22.13 or newer (CI uses 24) and npm. `npm install` also downloads Electron.

```sh
npm install
npm run dev        # the app, with reload
npm run dev:ui     # only the interface, in a browser, on the in-browser mock of the API
```

In development builds the **Fake agent** provider is available: a scripted agent for trying the app without any account. Start a message with `stream`, `think`, `plan`, `tools`, `permission`, `files`, `error`, `crash`, `hang` or `slow` to pick a scenario (see `tests/fake-agent/agent.mjs`).

## Test

```sh
npm run lint
npm run typecheck
npm run format:check
npm test                       # unit tests (Vitest)
npm run build
npm run test:e2e               # end-to-end tests against the built app (Playwright)
npm run test:perf              # performance harness (reports; set KOZMO_PERF_ENFORCE=1 to fail on a budget)
```

On Linux without a display, run the Playwright suites under `xvfb-run -a`. To run the end-to-end tests against a packaged build, set `KOZMO_E2E_EXECUTABLE` to its executable (for example `release/linux-unpacked/kozmo`).

## Package

```sh
npm run package                      # this platform and its default architectures
npm run package -- --linux --arm64   # extra arguments go to electron-builder
```

Builds unsigned installers into `release/`: AppImage, deb, rpm and pacman for x64 and arm64 on Linux (the rpm needs `rpmbuild`), NSIS installer and portable zip on Windows (one architecture per run), dmg and zip for x64 and arm64 on macOS. `packaging/smoke/run-in-containers.sh` installs and launches the Linux packages in fresh distribution containers. Signing, the release workflow and what each platform needs: [docs/releasing.md](docs/releasing.md).

[MIT](LICENSE)
