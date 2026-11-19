# Kozmo

A desktop app for a small team of AI bots. Each bot has a face, a job, a model and its own computer. You talk to it, it works on its computer, and you watch, steer and approve.

Bots run on the AI subscriptions and accounts you already have: Claude Code, Codex, OpenCode, Pi, Gemini CLI, or any agent that speaks the Agent Client Protocol.

Kozmo is being rebuilt from the ground up. Nothing is published yet.

- [Architecture](docs/ARCHITECTURE.md)
- [Contributing](CONTRIBUTING.md)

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
npm run package
```

Builds unsigned installers for the current platform into `release/`: AppImage, deb and pacman on Linux, NSIS on Windows, dmg (x64 and arm64) on macOS.

[MIT](LICENSE)
