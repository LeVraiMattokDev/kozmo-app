// Writes out/package/THIRD-PARTY-NOTICES.txt: every npm package whose code or files (fonts) are
// bundled into the app, with its licence text. Run after `electron-vite build`, which records
// the bundled files in out/package/modules/*.json (see bundledModules in electron.vite.config.ts).
//
// The build fails when a package's licence is not on the allow-list below, or when its licence
// text cannot be found. A package that ships no licence file can be given its upstream text in
// build/licenses/overrides.json, keyed by name@version so an upgrade is checked again.
import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const modulesDir = path.join(root, 'out', 'package', 'modules');
const output = path.join(root, 'out', 'package', 'THIRD-PARTY-NOTICES.txt');
const overrides = JSON.parse(
  readFileSync(path.join(root, 'build', 'licenses', 'overrides.json'), 'utf8'),
);

/** Permissive licences whose only condition is to keep the notice (SPDX identifiers). */
const allowed = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'ISC',
  'MIT',
  'OFL-1.1',
  'Unlicense',
  'Zlib',
]);

/**
 * Licences that also ask for the source of the package's own files to stay available (they do
 * not extend to the rest of the app). Accepted for packages bundled unmodified: their notice
 * says so and gives where the source is.
 */
const allowedUnmodified = new Set(['MPL-2.0']);

/**
 * Code that the bundler writes into the output without it appearing as a module: Tailwind's
 * base styles and utilities, Vite's preload helper and Rolldown's runtime helpers.
 */
const emittedByTools = ['tailwindcss', 'vite', 'rolldown'];

/** Whether an SPDX expression is satisfied by allowed licences (OR: any side, AND: both). */
function isAllowed(expression) {
  const text = expression.trim().replace(/^\((.*)\)$/, '$1');
  if (/ OR /i.test(text)) return text.split(/ OR /i).some(isAllowed);
  if (/ AND /i.test(text)) return text.split(/ AND /i).every(isAllowed);
  return allowed.has(text);
}

function licenseOf(manifest) {
  if (typeof manifest.license === 'string') return manifest.license;
  if (manifest.license && typeof manifest.license.type === 'string') return manifest.license.type;
  if (Array.isArray(manifest.licenses)) {
    return manifest.licenses.map((entry) => entry.type ?? entry).join(' OR ');
  }
  return null;
}

/** The package directory that contains a file: the nearest folder with a named package.json. */
function packageDirOf(file) {
  let dir = path.dirname(path.resolve(root, file));
  while (dir.startsWith(root) && dir !== root) {
    const manifest = path.join(dir, 'package.json');
    if (existsSync(manifest)) {
      const parsed = JSON.parse(readFileSync(manifest, 'utf8'));
      // Some packages put a stub package.json in subfolders (for "type" or "sideEffects").
      if (typeof parsed.name === 'string' && typeof parsed.version === 'string') return dir;
    }
    dir = path.dirname(dir);
  }
  throw new Error(`No package.json above ${file}`);
}

const recorded = readdirSync(modulesDir).filter((name) => name.endsWith('.json'));
if (recorded.length === 0) {
  throw new Error('out/package/modules is empty: run `electron-vite build` first.');
}
const packageDirs = new Set();
for (const name of recorded) {
  for (const file of JSON.parse(readFileSync(path.join(modulesDir, name), 'utf8'))) {
    packageDirs.add(packageDirOf(file));
  }
}
for (const name of emittedByTools) packageDirs.add(path.join(root, 'node_modules', name));

const problems = [];
const entries = [];
for (const dir of packageDirs) {
  const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const id = `${manifest.name}@${manifest.version}`;
  const override = overrides[id];
  const license = override?.license ?? licenseOf(manifest);
  if (!license) {
    problems.push(`${id} declares no licence.`);
    continue;
  }
  let source = null;
  if (allowedUnmodified.has(license)) {
    const repository =
      typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
    source = (repository ?? manifest.homepage ?? '').replace(/^git\+/, '').replace(/\.git$/, '');
    if (!source) {
      problems.push(`${id} is licensed ${license} and names no place to get its source.`);
      continue;
    }
  } else if (!isAllowed(license)) {
    problems.push(`${id} is licensed ${license}, which is not on the allow-list.`);
    continue;
  }
  let texts;
  if (override) {
    texts = [readFileSync(path.join(root, 'build', 'licenses', override.file), 'utf8')];
  } else {
    const files = readdirSync(dir)
      .filter((name) => /^(licen[cs]e|copying|notice)([.-].*)?$/i.test(name))
      .sort();
    texts = files.map((name) => readFileSync(path.join(dir, name), 'utf8'));
  }
  if (texts.length === 0 || texts.every((text) => text.trim() === '')) {
    problems.push(
      `${id} ships no licence text; add it to build/licenses/overrides.json from upstream.`,
    );
    continue;
  }
  entries.push({ id, name: manifest.name, license, texts, source });
}

if (problems.length > 0) {
  console.error('Third-party notices failed:');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

entries.sort((a, b) => a.id.localeCompare(b.id));
const rule = '='.repeat(78);
const parts = [
  'Kozmo third-party notices',
  '',
  'Kozmo includes the open-source software listed below. Each entry gives the package, its',
  'version, its licence and the licence text as distributed by its authors.',
  '',
  'Electron, Chromium and Node.js, which run Kozmo, come with their own notices in the files',
  'LICENSE.electron.txt and LICENSES.chromium.html next to the Kozmo executable (in',
  'Contents/Resources inside the app bundle on macOS).',
  '',
  'Packages:',
  ...entries.map((entry) => `  ${entry.id} (${entry.license})`),
  '',
];
for (const entry of entries) {
  parts.push(rule, `${entry.id}`, `Licence: ${entry.license}`, rule, '');
  if (entry.source)
    parts.push(
      `Kozmo includes this package unmodified. Its source code is available at ${entry.source}`,
      `(version ${entry.id.slice(entry.id.lastIndexOf('@') + 1)}).`,
      '',
    );
  for (const text of entry.texts) parts.push(text.trim().replace(/\r\n/g, '\n'), '');
}
mkdirSync(path.dirname(output), { recursive: true });
writeFileSync(output, parts.join('\n'));
console.log(`Wrote ${path.relative(root, output)}: ${entries.length} packages.`);
