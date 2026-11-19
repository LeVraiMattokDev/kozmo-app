# computer/

Everything that prepares a bot's computer. Findings and measurements behind these choices are in `docs/providers.md` ("The bot computer").

## Files

- `versions.json`: the one manifest. Base image (pinned by digest), Node.js, static tools (`tini`, `ripgrep`, `jq`, `fd`) with a SHA-256 per architecture, and the agents with the commands they expose.
- `agents/<id>/package.json` and `package-lock.json`: the exact npm tree of each agent and its ACP adapter. The lockfile's integrity hashes are what `npm ci` verifies.
- `bootstrap.sh`: installs all of the above into the shared tools volume.

## How Kozmo uses it

1. Pull `baseImage` (by digest) if missing.
2. Create the tools volume (one per engine) if missing. If its `/opt/kozmo/versions.json` equals this manifest, stop here.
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

   Then remove the installer container.
4. Bot computers mount the tools volume **read-only** at `/opt/kozmo`, use `/opt/kozmo/bin/tini -s --` as entrypoint and put `/opt/kozmo/bin` first on `PATH`. Nothing is installed per bot.

Options: `--src DIR` (where `versions.json` and `agents/` are; default: the script's directory), `--dest DIR` (default `/opt/kozmo`), `--only claude,codex` (install only these agents), `--keep-cache` (keep downloads after success).

## Guarantees

- **Idempotent**: every component lives in a directory named after the hash of what defines it; if the directory exists, the component is done.
- **Resumable**: work happens in `.staging/` and is renamed into place, so an interrupted run leaves either nothing or a complete component; downloads stay in `.cache/` until the run succeeds.
- **Verified**: SHA-256 for every download, lockfile integrity for every npm package, install scripts disabled.
- **Concurrent-safe**: a lock file serialises runs on the same volume.
- **Self-cleaning**: versions no longer in the manifest are removed after a successful run.

## Updating a version

1. Change the version in `agents/<id>/package.json` and run `npm install --package-lock-only --ignore-scripts` in that directory; or, for Node and static tools, change the URL and SHA-256 in `versions.json` (take checksums from the publisher: `SHASUMS256.txt` for Node, the release's `.sha256` assets or GitHub's asset digest for the others).
2. Re-verify the agent with `research/acp-probe.mjs` and update `docs/providers.md`.
3. The next bootstrap installs the new version next to the old one, switches `current` and removes the old one.

## Measured (Linux x86_64, fast network)

Cold bootstrap 38 s with the image present (image pull 15 to 34 s more); no-op re-run 10 to 20 s; a new bot computer runs its first command 3.6 s after creation. Tools volume 1.52 GB; empty home volume 0 MB.
