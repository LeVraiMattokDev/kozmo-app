# Releasing Kozmo

How installers are built, what each platform needs before releases can be signed, and what is left before the first public release. For users' install instructions, see [install.md](install.md).

## What gets built

`npm run package` builds the app, writes `THIRD-PARTY-NOTICES.txt` (failing on a bundled package whose licence is missing or not permissive), and runs electron-builder with `electron-builder.config.mjs`. Artifacts land in `release/`.

| Platform | Architectures | Formats | Built on |
| --- | --- | --- | --- |
| Linux | x64, arm64 | AppImage, deb, rpm, pacman (`.pkg.tar.zst`) | Linux (the rpm needs `rpmbuild`, the pacman package `bsdtar` and `zstd`) |
| Windows | x64, arm64 (one per run: `--x64`, `--arm64`) | NSIS installer, portable zip | Windows; or Linux in the `electronuserland/builder:wine` container (NSIS needs Wine to produce its uninstaller) |
| macOS | x64, arm64 | dmg, zip | macOS only |

Every package carries, next to the app: `resources/computer/` (the bots' tools bootstrap, read from `process.resourcesPath`), `resources/THIRD-PARTY-NOTICES.txt`, `resources/LICENSE.txt` and `resources/icon.png`; electron-builder adds Electron's `LICENSE.electron.txt` and `LICENSES.chromium.html`.

Icons are generated from `build/icon.svg` by `npm run icons` and committed; CI fails if they are stale.

## Making a release

1. Set the version in `package.json` (`npm version <x.y.z> --no-git-tag-version`), commit.
2. Push a tag `v<x.y.z>`, or run the **Release** workflow by hand on the commit (it then uses `v` plus the version in `package.json`).
3. The workflow builds every platform on its native runner, installs and launches the packages it can, signs what has credentials, and creates a **draft** GitHub release with every artifact and `SHA256SUMS.txt`.
4. Review the draft (download a few artifacts, try them) and publish it by hand. For Arch users, update `pkgver` and the checksums in `packaging/arch/PKGBUILD` (or publish it to the AUR).

Nothing is ever published automatically.

## Signing

Signing is wired and off: each platform signs when, and only when, its secrets are present in the workflow. Adding them to the repository is the only step. Without them, Windows binaries are unsigned (SmartScreen warns), and the macOS app is ad-hoc signed, which lets it run on Apple silicon but makes Gatekeeper refuse it until the person allows it.

### macOS: sign and notarise

What the owner obtains:

1. A membership of the **Apple Developer Program** (developer.apple.com/programs; yearly fee) as an individual or organisation.
2. A **Developer ID Application** certificate: in Xcode (Settings → Accounts → Manage Certificates → + → Developer ID Application) or on developer.apple.com → Certificates. Export it with its private key from Keychain Access as a `.p12` file with a password.
3. An **App Store Connect API key** for notarisation: App Store Connect → Users and Access → Integrations → App Store Connect API → Team Keys → + (access: Developer). Download the `.p8` file (only offered once) and note its **Key ID** and the **Issuer ID** shown above the list.

Repository secrets (Settings → Secrets and variables → Actions → Secrets):

| Secret | Value |
| --- | --- |
| `MAC_CERTIFICATE_P12_BASE64` | `base64 -i DeveloperID.p12` (one line) |
| `MAC_CERTIFICATE_PASSWORD` | the `.p12` password |
| `APPLE_API_KEY_P8_BASE64` | `base64 -i AuthKey_XXXXXXXXXX.p8` |
| `APPLE_API_KEY_ID` | the Key ID |
| `APPLE_API_ISSUER` | the Issuer ID |

With the certificate, the build signs with the hardened runtime and `build/mac/entitlements.plist` (JIT for V8 only; no library-validation or debugger exceptions, since Kozmo has no native modules). With the API key it also notarises the app with Apple, so Gatekeeper opens it without a warning. Check a signed build with `codesign -dv --verbose=4 Kozmo.app`, `spctl -a -vv Kozmo.app` and `xcrun stapler validate Kozmo.app`.

### Windows: sign

Certificates for code signing must now keep their private key in a hardware module, so a plain `.pfx` file is rarely an option. The configuration supports two routes:

**Azure Artifact Signing (formerly Trusted Signing), recommended.** Microsoft's signing service, billed monthly. Check its eligibility rules first (it has required a verifiable organisation, or an individual in specific countries).

1. In the Azure portal, create an **Artifact Signing account** and complete **identity validation** (public trust).
2. Create a **certificate profile** of type *Public Trust*.
3. Create an app registration (Microsoft Entra ID → App registrations), add a client secret, and give it the role **Artifact Signing Certificate Profile Signer** on the signing account.

Repository secrets: `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` (the app registration). Repository variables (Settings → Secrets and variables → Actions → Variables):

| Variable | Value |
| --- | --- |
| `KOZMO_AZURE_SIGNING_ENDPOINT` | the account's region endpoint, such as `https://weu.codesigning.azure.net` |
| `KOZMO_AZURE_SIGNING_ACCOUNT` | the signing account's name |
| `KOZMO_AZURE_SIGNING_PROFILE` | the certificate profile's name |
| `KOZMO_AZURE_SIGNING_PUBLISHER` | the certificate's subject common name (shown on the profile), exactly |

**A certificate file.** If the owner has an exportable code-signing certificate, set the secrets `WIN_CSC_LINK` (base64 of the `.pfx`) and `WIN_CSC_KEY_PASSWORD`. Certificates held in a cloud HSM (DigiCert KeyLocker, SSL.com eSigner, Azure Key Vault) need electron-builder's custom `win.signtoolOptions.sign` hook, which is not wired.

Signed builds sign `Kozmo.exe`, the installer and the uninstaller. Check with `Get-AuthenticodeSignature Kozmo.exe`. SmartScreen builds reputation per certificate, so the first signed releases may still warn for a while.

### Linux

Nothing to obtain: distributions do not expect third-party packages to be signed, and `SHA256SUMS.txt` lets people check their download. Signed apt or dnf repositories, or a GPG or minisign signature of `SHA256SUMS.txt`, can come later; each needs a key the owner keeps.

## Auto-update (not built)

Kozmo does not update itself, and the packages add no network access at run time. Adding updates would need:

- `electron-updater` as a dependency and a small update module in the core, with an interface that asks before downloading and restarting;
- a `publish` provider (GitHub releases) in `electron-builder.config.mjs`, so the build writes `latest.yml`, `latest-mac.yml` and `latest-linux.yml` next to the artifacts (the NSIS and AppImage targets already produce the block maps for differential downloads);
- signed builds: macOS refuses to apply an unsigned update, and Windows ones should be signed too;
- on Linux, only the AppImage can update itself; deb, rpm and pacman users update through their package manager, which would need an apt, dnf or pacman repository.

## Before the first public release

Found while packaging; both are in `src/main`:

- **Window icon.** The window sets no icon of its own (`BrowserWindow` has no `icon`), so on Linux the taskbar relies on the desktop entry (which works once installed, through `StartupWMClass=kozmo` and the app id `kozmo`), and an AppImage that is not integrated shows a generic icon. The packages ship `resources/icon.png` (256 px) for this: pass `icon: path.join(process.resourcesPath, 'icon.png')` on Linux when packaged.
- **Window not shown on Wayland.** Under a Wayland compositor the page loads but `ready-to-show` often never fires, so the window created with `show: false` stays hidden (reproduced with sway in most runs; plain Electron with the same window options always shows). Showing the window after a short timeout when `ready-to-show` has not come, or on `did-finish-load`, would fix it. The Linux smoke test checks Wayland when `KOZMO_SMOKE_WAYLAND=1`; turn it on in CI once fixed.

## Testing packages

- `packaging/smoke/run-in-containers.sh` installs each Linux package in fresh Debian, Ubuntu 24.04, Ubuntu 26.04, Fedora and Arch containers, launches it as an ordinary user under `xvfb-run`, checks its window, database, sandbox and files, and uninstalls it (Docker or `KOZMO_SMOKE_ENGINE=podman`).
- `packaging/smoke/linux.sh` does the same on the machine it runs on (CI runs it on Ubuntu 24.04, where AppArmor restricts user namespaces).
- `packaging/smoke/windows.ps1` and `packaging/smoke/macos.sh` install or open, launch and remove the Windows and macOS builds on CI runners.
- To run the end-to-end tests against a packaged build, set `KOZMO_E2E_EXECUTABLE` (for example `release/linux-unpacked/kozmo`).
