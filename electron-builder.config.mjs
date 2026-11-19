// electron-builder configuration: installers for Linux, Windows and macOS.
//
// Signing is off until its secrets exist. Each platform signs when, and only when, its
// credentials are in the environment (see docs/releasing.md):
//   macOS    CSC_LINK + CSC_KEY_PASSWORD (Developer ID Application certificate), and for
//            notarisation APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER
//   Windows  AZURE_TENANT_ID + AZURE_CLIENT_ID + AZURE_CLIENT_SECRET, with the account's
//            endpoint, name and profile in KOZMO_AZURE_SIGNING_* (Azure Artifact Signing), or
//            CSC_LINK + CSC_KEY_PASSWORD for a certificate file
// Without them: Linux packages are unsigned (as distributions expect of third-party packages),
// Windows binaries are unsigned, and the macOS app is ad-hoc signed so it runs on Apple silicon.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = import.meta.dirname;
// Files electron-builder writes (desktop entry, AppArmor profile) must not be group-writable in
// the packages, whatever the umask of the shell that runs the build.
process.umask(0o022);
const env = process.env;
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

const hasMacCertificate = Boolean(env.CSC_LINK || env.CSC_NAME);
const azureSigning =
  env.AZURE_TENANT_ID && env.AZURE_CLIENT_ID && env.AZURE_CLIENT_SECRET
    ? {
        endpoint: required('KOZMO_AZURE_SIGNING_ENDPOINT'),
        codeSigningAccountName: required('KOZMO_AZURE_SIGNING_ACCOUNT'),
        certificateProfileName: required('KOZMO_AZURE_SIGNING_PROFILE'),
        publisherName: required('KOZMO_AZURE_SIGNING_PUBLISHER'),
      }
    : null;

function required(name) {
  const value = env[name];
  if (!value) throw new Error(`${name} must be set to sign with Azure Artifact Signing.`);
  return value;
}

/** The AppStream file with this version and the date of the commit being packaged. */
function writeMetainfo() {
  let date = new Date().toISOString().slice(0, 10);
  try {
    date = execFileSync('git', ['log', '-1', '--format=%cs'], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
  } catch {
    // Not a git checkout (a source tarball): use today.
  }
  const template = readFileSync(path.join(root, 'build/linux/metainfo.xml'), 'utf8');
  const file = path.join(root, 'out/package/ch.kozmo.desktop.metainfo.xml');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, template.replaceAll('@VERSION@', pkg.version).replaceAll('@DATE@', date));
  chmodSync(file, 0o644);
  return path.relative(root, file);
}

const metainfo = writeMetainfo();

// Linux packages copy file modes from disk; a checkout made with umask 002 leaves the icons
// group-writable. (The app itself is fixed in scripts/after-pack.mjs.)
for (const name of readdirSync(path.join(root, 'build/icons'))) {
  chmodSync(path.join(root, 'build/icons', name), 0o644);
}

/** Shared by the deb, rpm and pacman packages: AppStream metadata for software centres. */
const linuxPackageFiles = [`${metainfo}=/usr/share/metainfo/ch.kozmo.desktop.metainfo.xml`];

/**
 * Shared by the deb, rpm and pacman packages: set up Chromium's sandbox for this system (AppArmor
 * profile, user namespaces or the setuid helper), and clean up on removal but not on upgrade.
 */
const linuxScripts = {
  afterInstall: 'build/linux/after-install.tpl',
  afterRemove: 'build/linux/after-remove.tpl',
};

/** @type {import('electron-builder').Configuration} */
export default {
  appId: 'ch.kozmo.desktop',
  productName: 'Kozmo',
  copyright: 'Copyright © 2026 Kozmo contributors',
  directories: { output: 'release', buildResources: 'build' },

  // The app is three bundles; the core's dependencies are bundled into out/main, so no
  // node_modules folder ships. out/package holds packaging inputs, not app code.
  files: ['out/**', '!out/package/**', '!**/*.map', 'package.json', '!node_modules/**'],
  extraResources: [
    // The bootstrap and pinned versions of the bots' tools volume, read from resources/computer.
    { from: 'computer', to: 'computer' },
    { from: 'out/package/THIRD-PARTY-NOTICES.txt', to: 'THIRD-PARTY-NOTICES.txt' },
    { from: 'LICENSE', to: 'LICENSE.txt' },
    // The window icon for the core to give BrowserWindow on Linux and Windows.
    { from: 'build/icons/256x256.png', to: 'icon.png' },
  ],
  asar: true,
  // The interface is English only; Chromium's other locale files are 7 MB of unused strings.
  electronLanguages: ['en-US'],
  // No native modules: nothing to rebuild.
  npmRebuild: false,
  afterPack: 'scripts/after-pack.mjs',
  artifactName: '${productName}-${version}-${os}-${arch}.${ext}',
  publish: null,

  linux: {
    target: [
      { target: 'AppImage', arch: ['x64', 'arm64'] },
      { target: 'deb', arch: ['x64', 'arm64'] },
      { target: 'rpm', arch: ['x64', 'arm64'] },
      { target: 'pacman', arch: ['x64', 'arm64'] },
    ],
    executableName: 'kozmo',
    icon: 'build/icons',
    category: 'Development;Utility',
    synopsis: 'A small team of AI bots, each with its own computer',
    maintainer: 'Kozmo contributors',
    vendor: 'Kozmo contributors',
    // Electron uses package.json's desktopName (kozmo.desktop) as the Wayland app_id and X11
    // WM_CLASS, so StartupWMClass is "kozmo" and windows group under this entry.
    syncDesktopName: true,
    desktop: {
      entry: {
        Name: 'Kozmo',
        GenericName: 'AI Bot Team',
        Categories: 'Development;Utility;',
        Keywords: 'AI;agent;bot;assistant;',
      },
    },
  },
  appImage: {
    artifactName: '${productName}-${version}-${arch}.${ext}',
    // No --no-sandbox in the embedded desktop entry: the AppImage's launcher adds it only where
    // this system gives an ordinary user no user namespaces (docs/install.md).
    executableArgs: [],
  },
  deb: {
    ...linuxScripts,
    artifactName: '${name}_${version}_${arch}.${ext}',
    packageCategory: 'utils',
    // Verified against the package databases of Debian 13 and Ubuntu 24.04 and 26.04 (the
    // t64 names) with the older names as alternatives for Debian 12 and Ubuntu 22.04. Each is
    // a library the Electron binary links to, plus libsecret (the keychain for saved keys) and
    // xdg-utils (opening links).
    depends: [
      'libasound2t64 | libasound2',
      'libatk-bridge2.0-0t64 | libatk-bridge2.0-0',
      'libatk1.0-0t64 | libatk1.0-0',
      'libatspi2.0-0t64 | libatspi2.0-0',
      'libc6',
      'libcairo2',
      'libcups2t64 | libcups2',
      'libdbus-1-3',
      'libexpat1',
      'libgbm1',
      'libgcc-s1',
      'libglib2.0-0t64 | libglib2.0-0',
      'libgtk-3-0t64 | libgtk-3-0',
      'libnspr4',
      'libnss3',
      'libpango-1.0-0',
      'libsecret-1-0',
      'libudev1',
      'libx11-6',
      'libxcb1',
      'libxcomposite1',
      'libxdamage1',
      'libxext6',
      'libxfixes3',
      'libxkbcommon0',
      'libxrandr2',
      'xdg-utils',
    ],
    // No tray icon, so no appindicator library.
    recommends: [],
    fpm: linuxPackageFiles,
  },
  rpm: {
    ...linuxScripts,
    artifactName: '${name}-${version}.${arch}.${ext}',
    // Library capabilities rather than package names, so the same package resolves on Fedora,
    // RHEL-compatible systems and openSUSE. Verified with `dnf repoquery --whatprovides` on
    // Fedora 45. "(64bit)" is the marker of every 64-bit architecture, aarch64 included.
    depends: [
      'libasound.so.2()(64bit)',
      'libatk-1.0.so.0()(64bit)',
      'libatk-bridge-2.0.so.0()(64bit)',
      'libatspi.so.0()(64bit)',
      'libcairo.so.2()(64bit)',
      'libcups.so.2()(64bit)',
      'libdbus-1.so.3()(64bit)',
      'libexpat.so.1()(64bit)',
      'libgbm.so.1()(64bit)',
      'libgcc_s.so.1()(64bit)',
      'libgio-2.0.so.0()(64bit)',
      'libglib-2.0.so.0()(64bit)',
      'libgobject-2.0.so.0()(64bit)',
      'libgtk-3.so.0()(64bit)',
      'libnspr4.so()(64bit)',
      'libnss3.so()(64bit)',
      'libnssutil3.so()(64bit)',
      'libpango-1.0.so.0()(64bit)',
      'libsecret-1.so.0()(64bit)',
      'libsmime3.so()(64bit)',
      'libudev.so.1()(64bit)',
      'libX11.so.6()(64bit)',
      'libxcb.so.1()(64bit)',
      'libXcomposite.so.1()(64bit)',
      'libXdamage.so.1()(64bit)',
      'libXext.so.6()(64bit)',
      'libXfixes.so.3()(64bit)',
      'libxkbcommon.so.0()(64bit)',
      'libXrandr.so.2()(64bit)',
      'xdg-utils',
    ],
    // fpm turns off rpm's automatic requires and provides, so the app's private libraries
    // (libffmpeg.so and others) are neither required from nor offered to other packages. rpm only
    // removes the folders a package owns: own the app's, or uninstalling leaves them behind.
    fpm: ['--directories', '/opt/Kozmo', ...linuxPackageFiles],
  },
  pacman: {
    ...linuxScripts,
    artifactName: '${name}-${version}-1-${arch}.pkg.tar.zst',
    compression: 'zstd',
    // Verified with `pacman -F` on Arch Linux. at-spi2-core provides atk and at-spi2-atk; mesa
    // provides libgbm (mesa-amber provides mesa).
    depends: [
      'alsa-lib',
      'at-spi2-core',
      'cairo',
      'dbus',
      'expat',
      'glib2',
      'glibc',
      'gtk3',
      'libcups',
      'libgcc',
      'libsecret',
      'libx11',
      'libxcb',
      'libxcomposite',
      'libxdamage',
      'libxext',
      'libxfixes',
      'libxkbcommon',
      'libxrandr',
      'mesa',
      'nspr',
      'nss',
      'pango',
      'systemd-libs',
      'xdg-utils',
    ],
    // fpm wants its flags before the file mappings.
    fpm: [
      '--pacman-optional-depends',
      'gnome-keyring: keeps saved API keys and tokens (or KWallet on KDE)',
      '--pacman-optional-depends',
      "docker: a container engine for the bots' computers (or podman)",
      ...linuxPackageFiles,
    ],
  },

  win: {
    // One architecture per run (`--x64`, `--arm64`; the host's by default): given both, NSIS
    // would merge them into one installer of twice the size.
    target: ['nsis', 'zip'],
    icon: 'build/icon.ico',
    legalTrademarks: 'Kozmo',
    ...(azureSigning ? { azureSignOptions: azureSigning } : {}),
  },
  nsis: {
    artifactName: '${productName}-Setup-${version}-${arch}.${ext}',
    // An assisted installer that installs for the current user by default (no administrator
    // rights); installing for all users is an explicit choice that asks for elevation.
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    shortcutName: 'Kozmo',
    uninstallDisplayName: 'Kozmo',
    installerIcon: 'build/icon.ico',
    uninstallerIcon: 'build/icon.ico',
    // The uninstaller asks before deleting the person's data (build/win/installer.nsh).
    deleteAppDataOnUninstall: false,
    include: 'build/win/installer.nsh',
  },

  mac: {
    target: [
      { target: 'dmg', arch: ['x64', 'arm64'] },
      { target: 'zip', arch: ['x64', 'arm64'] },
    ],
    icon: 'build/icon.icns',
    category: 'public.app-category.developer-tools',
    // Electron 45 supports macOS 12 and later.
    minimumSystemVersion: '12.0',
    // With a Developer ID certificate: the hardened runtime and entitlements notarisation
    // requires. Without one: ad-hoc signed, which Apple silicon needs to run the app at all.
    identity: hasMacCertificate ? undefined : '-',
    hardenedRuntime: hasMacCertificate,
    entitlements: 'build/mac/entitlements.plist',
    entitlementsInherit: 'build/mac/entitlements.plist',
    extendInfo: {
      NSDocumentsFolderUsageDescription:
        'Kozmo opens this folder only when you share it with a bot or pick it as a bot’s computer.',
      NSDesktopFolderUsageDescription:
        'Kozmo opens this folder only when you share it with a bot or pick it as a bot’s computer.',
      NSDownloadsFolderUsageDescription:
        'Kozmo opens this folder only when you share it with a bot, pick it as a bot’s computer, or save a file there.',
    },
  },
  dmg: {
    artifactName: '${productName}-${version}-mac-${arch}.${ext}',
  },
};
