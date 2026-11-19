# Contributing to Kozmo

`docs/ARCHITECTURE.md` is the contract. When the code and the document disagree, fix one of them in the same change.

## Rules

- **English everywhere**: code, comments, interface text, documentation and commit messages.
- **No AI attribution.** No `Co-Authored-By` trailers, no "Generated with" lines, and no mention of an AI assistant as an author in commits, comments or documentation. Naming an agent program that Kozmo supports (for example Claude Code) is fine.
- **Clean room.** Do not copy code from earlier Kozmo or MonoCode sources.
- **Strict types.** TypeScript strict with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`. No `any`, no non-null assertions, no swallowed errors.
- **No holes presented as done.** Something not built yet rejects with a typed `NOT_AVAILABLE_YET` error and is listed as such, never a silent stub or a `TODO` that pretends to work.
- **User-safe errors.** Every error that reaches the interface is a `KozmoError` with a stable code from `src/shared/errors.ts` and a message a person can read. Raw system text goes to the log only.
- **Boundaries.** `src/shared` imports nothing from `src/main`, `src/renderer` or `src/preload`, and nothing from Node, Electron or the DOM. The renderer reaches the core only through the API in `src/shared/api.ts`. ESLint enforces this.
- **The API is the contract between the core and the interface.** A new call or event goes into `src/shared/api.ts` with its schema and a comment that says what it does and when it fires; the core must implement it (the compiler checks), and so must `src/renderer/dev/mockApi.ts`.
- **No native Node modules** unless there is truly no pure alternative, and then only with proof in CI that it builds on all platforms.
- **Cross-platform.** Use `path` APIs, never hard-coded separators; no shell-specific syntax in npm scripts; tests must pass on Linux, Windows and macOS.
- **Small focused commits** with plain descriptive messages.

## Before you push

```sh
npm run lint && npm run typecheck && npm run format:check && npm test && npm run build
xvfb-run -a npm run test:e2e   # or just `npm run test:e2e` with a display
```

CI runs the same on Ubuntu, Windows, macOS and Arch Linux, and builds unsigned installers.
