# computer/

Everything that prepares a bot's computer. Findings and measurements behind these choices are in `docs/providers.md` ("The bot computer").

## Files

- `versions.json`: the one manifest. Base image (pinned by digest), Node.js, static tools (`tini`, `ripgrep`, `jq`, `fd`) with a SHA-256 per architecture, and the agents with the commands they expose.
- `agents/<id>/package.json` and `package-lock.json`: the exact npm tree of each agent and its ACP adapter. The lockfile's integrity hashes are what `npm ci` verifies.
- `bootstrap.sh`: installs all of the above into the shared tools volume.

Kozmo ships this folder with the app (electron-builder `extraResources`, read from `resources/computer` in a packaged build and from the repository in development). `src/main/computers/container/tools.ts` drives it.

## How Kozmo uses it

1. Pull `baseImage` (by digest) if missing.
2. Create the tools volume (one per engine) if missing. If its `/opt/kozmo/.kozmo-fingerprint` equals the hash of this folder, stop here (after pruning old versions with `--prune-only` when `.prune-pending` exists and no bot computer runs).
3. Start a short-lived installer container from the base image with the tools volume mounted read-write at `/opt/kozmo`, copy this directory into it with the archive API (for example to `/tmp/kozmo-computer`), and exec:

   ```
   /tmp/kozmo-computer/bootstrap.sh --dest /opt/kozmo
   ```

   Read stdout line by line; lines starting with `KOZMO ` carry JSON progress:

   ```
   KOZMO {"event":"step","id":"node","label":"Node.js 24.22.3","index":1,"total":11,"state":"begin"}
   KOZMO {"event":"step","id":"node","index":1,"total":11,"state":"done"}        (or "skipped")
   KOZMO {"event":"done","arch":"x64","versions":{"node":"v24.22.3","claude":"2.1.328 (Claude Code)",...},"log":"..."}
   KOZMO {"event":"error","step":"agent-codex","code":1,"log":"/opt/kozmo/logs/bootstrap-....log","tail":"..."}
   KOZMO {"event":"waiting","reason":"another bootstrap is running on this volume"}
   ```

   Then write the fingerprint and remove the installer container. While any bot computer runs, Kozmo adds `--no-prune`, so versions a running agent may still use are kept until a later `--prune-only`.
4. Bot computers mount the tools volume **read-only** at `/opt/kozmo`, use `/opt/kozmo/bin/tini -s --` as entrypoint and put `/opt/kozmo/bin` first on `PATH`. Nothing is installed per bot.

Options: `--src DIR` (where `versions.json` and `agents/` are; default: the script's directory), `--dest DIR` (default `/opt/kozmo`), `--only claude,codex` (install only these agents), `--keep-cache` (keep downloads after success), `--no-prune` (keep old versions and leave `.prune-pending`), `--prune-only` (only remove versions the manifest no longer names).

## Guarantees

- **Idempotent**: every component lives in a directory named after the hash of what defines it; if the directory exists, the component is done.
- **Resumable**: work happens in `.staging/` and is renamed into place, so an interrupted run leaves either nothing or a complete component; downloads stay in `.cache/` until the run succeeds.
- **Verified**: SHA-256 for every download, lockfile integrity for every npm package, install scripts disabled.
- **Concurrent-safe**: a lock file serialises runs on the same volume.
- **Safe for running bots**: `bin` is a symlink to a set of shims under `bins/`, switched with one rename; old versions are removed only when no bot runs.
- **Self-cleaning**: versions no longer in the manifest are removed after a successful run (or later, see `--no-prune`).

## Updating a version

1. Change the version in `agents/<id>/package.json` and run `npm install --package-lock-only --ignore-scripts` in that directory; or, for Node and static tools, change the URL and SHA-256 in `versions.json` (take checksums from the publisher: `SHASUMS256.txt` for Node, the release's `.sha256` assets or GitHub's asset digest for the others).
2. Re-verify the agent with `npm run test:containers` (and `KOZMO_TEST_REAL_OPENCODE=1` for OpenCode) and update `docs/providers.md` and the manifest's `verifiedVersion`.
3. The next bootstrap installs the new version next to the old one, switches `current` and removes the old one.

## Measured (Linux x86_64, fast network)

Cold bootstrap 38 s with the image present (image pull 15 to 34 s more); no-op re-run 10 to 20 s; a new bot computer runs its first command 3.6 s after creation. Tools volume 1.52 GB; empty home volume 0 MB.
