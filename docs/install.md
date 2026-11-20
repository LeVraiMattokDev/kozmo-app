# Installing Kozmo

Kozmo runs on Linux, Windows and macOS, on x86-64 (Intel and AMD) and arm64 (Apple silicon, Snapdragon and other ARM machines). Download the file for your system from the release page, check it against `SHA256SUMS.txt` in the same release if you like (`sha256sum -c SHA256SUMS.txt --ignore-missing` on Linux, `shasum -a 256 <file>` on macOS, `Get-FileHash <file>` on Windows), then follow the section for your system.

Kozmo's bots each get their own computer. By default that computer is a container, so you also want a **container engine**; see [the last section](#container-engines). Without one, a bot can still work in a folder on this machine, with no isolation.

## Linux

| Your system | File | Install with |
| --- | --- | --- |
| Debian 12 and later, Ubuntu 22.04 and later, Linux Mint, Pop!\_OS | `kozmo_<version>_amd64.deb` (or `_arm64.deb`) | `sudo apt install ./kozmo_<version>_amd64.deb` |
| Fedora, RHEL-compatible systems, openSUSE | `kozmo-<version>.x86_64.rpm` (or `.aarch64.rpm`) | `sudo dnf install ./kozmo-<version>.x86_64.rpm` (openSUSE: `sudo zypper install ./kozmo-…rpm`) |
| Arch Linux, Manjaro, EndeavourOS | `kozmo-<version>-1-x64.pkg.tar.zst` (or `-aarch64`) | `sudo pacman -U kozmo-<version>-1-x64.pkg.tar.zst` |
| Anything else | `Kozmo-<version>-x86_64.AppImage` (or `-arm64`) | `chmod +x Kozmo-*.AppImage` and run it |

The package manager installs the few system libraries Kozmo needs. Kozmo then appears in your applications menu, and `kozmo` starts it from a terminal. The packages install to `/opt/Kozmo`.

**Arch, AUR style.** If you prefer to build packages yourself, `packaging/arch/PKGBUILD` in the source repository repackages the release's `.deb`: copy it to an empty folder, set `pkgver` to the release, run `updpkgsums`, then `makepkg -si`.

**AppImage.** An AppImage needs FUSE to mount itself (`fuse3` or `fuse2` on most distributions). If it does not start, run it with `--appimage-extract-and-run`. Tools such as Gear Lever or AppImageLauncher add it to your applications menu.

**Chromium's sandbox.** Kozmo's interface runs in Chromium's sandbox, which needs either user namespaces or a setuid helper. The deb, rpm and pacman packages set this up when they install:

- On Ubuntu 23.10 and later, where AppArmor only lets approved programs create user namespaces, the deb installs a small AppArmor profile (`/etc/apparmor.d/kozmo`) that allows exactly that for Kozmo and confines nothing else.
- Where an ordinary user can create user namespaces (Debian, Fedora, Arch and most others), nothing else is needed.
- Where they cannot (for example a kernel with them turned off), the package makes Chromium's `chrome-sandbox` helper setuid root, which is Chromium's standard fallback.

An AppImage cannot install anything. On Ubuntu 23.10 and later it therefore starts **without** Chromium's sandbox (its launcher adds `--no-sandbox` when user namespaces are refused), which weakens the isolation of what bots display. On Ubuntu, prefer the deb.

**Wayland and X11.** Kozmo uses Wayland natively in a Wayland session and X11 otherwise; nothing to configure. If its window does not appear in a Wayland session, start it with `kozmo --ozone-platform=x11` to use XWayland instead, and tell us.

**Saved keys.** Kozmo keeps API keys and sign-ins in your desktop's keychain when it has one: GNOME Keyring (`gnome-keyring`) or KWallet. On a desktop without a keychain service (a minimal window manager), it encrypts them with a key file only your account can read (`secrets.key` in Kozmo's data folder), and Connections says so. Installing a keychain later does not move what is already stored; disconnect and connect again to move it.

**Uninstall.** `sudo apt purge kozmo`, `sudo dnf remove kozmo` or `sudo pacman -R kozmo`; for an AppImage, delete the file. This removes the app, not your data (see [where your data lives](#where-your-data-lives)).

## Windows

Windows 10 or 11, x64 or arm64.

1. Download `Kozmo-Setup-<version>-x64.exe` (or `-arm64.exe` for an ARM device).
2. Run it. It installs for you only, in `%LOCALAPPDATA%\Programs\Kozmo`, and needs no administrator rights. You can choose to install for all users instead; that asks for administrator rights.

Until releases are code-signed, Windows SmartScreen warns about an unrecognised app: choose **More info**, then **Run anyway**.

**Portable.** `Kozmo-<version>-win-x64.zip` (or `-arm64.zip`) needs no installation: extract it anywhere and run `Kozmo.exe`. Your data is still kept in `%APPDATA%\Kozmo`.

**Uninstall.** Settings → Apps → Installed apps → Kozmo → Uninstall. The uninstaller asks whether to delete your Kozmo data as well; the default keeps it.

## macOS

macOS 12 Monterey or later.

1. Download `Kozmo-<version>-mac-arm64.dmg` for a Mac with Apple silicon (M1 and later), or `-mac-x64.dmg` for an Intel Mac. (Apple menu → About This Mac shows which you have.)
2. Open it and drag **Kozmo** to **Applications**.

Until releases are signed and notarised by Apple, macOS refuses to open the app the first time ("Apple could not verify…"). Open System Settings → Privacy & Security, and choose **Open Anyway** next to the message about Kozmo; or run `xattr -dr com.apple.quarantine /Applications/Kozmo.app` once in Terminal.

The first time a bot uses a folder in Documents, Desktop or Downloads, macOS asks whether Kozmo may access it.

**Uninstall.** Quit Kozmo and move it from Applications to the Bin.

## Where your data lives

Your bots, conversations, settings and logs are kept in one folder, which uninstalling leaves in place:

| System | Folder |
| --- | --- |
| Linux | `~/.config/Kozmo` |
| Windows | `%APPDATA%\Kozmo` |
| macOS | `~/Library/Application Support/Kozmo` |

Delete that folder to remove them. Saved API keys and sign-ins are stored there encrypted, with your system keychain or with the key file next to them.

Each bot's computer lives in your container engine, not in that folder: a container named `kozmo-…` and volumes for its home folder and tools. To remove them all, quit Kozmo and run (with `podman` in place of `docker` if you use Podman):

```sh
docker rm -f $(docker ps -aq --filter label=app.kozmo.managed)
docker volume rm $(docker volume ls -q --filter label=app.kozmo.managed)
```

Kozmo also offers **Erase computer** for each bot, which does the same for that bot only.

## Container engines

A container engine runs small, isolated Linux systems ("containers") on your machine. Kozmo gives each bot one as its computer: the bot can install software and change files there, and it cannot reach the rest of your machine except the folders you share with it. Kozmo works with any engine that offers Docker's API, and finds it by itself; it only needs to be installed and running. Kozmo downloads about 1.5 GB of tools into the engine the first time.

### Linux

Use **Podman** (rootless, no administrator rights at run time) or **Docker Engine**.

| System | Podman | Docker Engine |
| --- | --- | --- |
| Debian, Ubuntu | `sudo apt install podman` | `sudo apt install docker.io`, or Docker's own packages from docs.docker.com/engine/install |
| Fedora | installed on Fedora Workstation; otherwise `sudo dnf install podman` | `sudo dnf install moby-engine`, or Docker's own packages |
| Arch | `sudo pacman -S podman` | `sudo pacman -S docker` |

Then start it:

- Podman: `systemctl --user enable --now podman.socket` (as yourself, no `sudo`).
- Docker: `sudo systemctl enable --now docker.socket`, and allow yourself to use it with `sudo usermod -aG docker $USER` (log out and back in). Being in the `docker` group is equivalent to having administrator rights; rootless Docker (docs.docker.com/engine/security/rootless) avoids that.

Rootless Podman or rootless Docker is the safer choice: with a rootful engine, files a bot creates in a shared folder belong to root until Kozmo hands them back after each turn.

### macOS

Install one of **Docker Desktop** (docker.com), **OrbStack** (orbstack.dev), **Podman Desktop** (podman-desktop.io, then create and start a Podman machine), or **Colima** (`brew install colima docker`, then `colima start`). Start it before Kozmo, or press **Check again** in Kozmo once it runs.

### Windows

Containers on Windows run inside WSL 2, Windows' built-in Linux environment. Install it first: open PowerShell as administrator, run `wsl --install`, and restart. Then install **Docker Desktop** (docker.com; keep "Use WSL 2" selected) or **Podman Desktop** (podman-desktop.io; create and start a Podman machine). Start it before Kozmo, or press **Check again** in Kozmo.
