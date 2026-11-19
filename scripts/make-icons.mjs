// Generates every app icon from the single source, build/icon.svg:
//
//   build/icons/<N>x<N>.png   Linux (hicolor sizes, installed as /usr/share/icons/hicolor/<N>x<N>/apps/kozmo.png)
//   build/icon.png            1024 px, the generic fallback electron-builder may use
//   build/icon.ico            Windows: 16 to 256 px (BMP entries below 256 px, PNG at 256 px)
//   build/icon.icns           macOS: 16 to 1024 px, the art inset on Apple's 824 px icon grid
//
// Usage: `npm run icons` to write them, `npm run icons -- --check` to fail when they are stale.
// The outputs are committed so packaging needs no renderer; CI runs the check.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { initWasm, Resvg } from '@resvg/resvg-wasm';

const root = path.resolve(import.meta.dirname, '..');
const buildDir = path.join(root, 'build');
const source = readFileSync(path.join(buildDir, 'icon.svg'), 'utf8');
const check = process.argv.includes('--check');

const require = createRequire(import.meta.url);
await initWasm(readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm')));

/** The source's drawing without its outer <svg> element. */
function innerSvg(svg) {
  const open = svg.indexOf('>', svg.indexOf('<svg'));
  const close = svg.lastIndexOf('</svg>');
  if (open < 0 || close < 0) throw new Error('build/icon.svg is not an SVG document.');
  return svg.slice(open + 1, close);
}

/**
 * macOS draws no mask of its own: an icon is a 1024 px canvas with the rounded square at 824 px,
 * centred, and a soft shadow below it (Apple's Big Sur icon grid).
 */
function macSvg(svg) {
  const scale = 824 / 256;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs><filter id="shadow" x="-10%" y="-10%" width="120%" height="125%">
    <feDropShadow dx="0" dy="10" stdDeviation="12" flood-color="#000000" flood-opacity="0.3"/>
  </filter></defs>
  <g filter="url(#shadow)" transform="translate(100 100) scale(${scale})">${innerSvg(svg)}</g>
</svg>`;
}

function render(svg, size) {
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: size } });
  const image = resvg.render();
  const result = { png: Buffer.from(image.asPng()), pixels: Buffer.from(image.pixels) };
  image.free();
  resvg.free();
  return result;
}

/** A 32-bit BMP icon entry (bottom-up BGRA plus an all-zero AND mask), from premultiplied RGBA. */
function bmpEntry(pixels, size) {
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8); // colour rows plus mask rows
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  const xor = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4;
      const to = ((size - 1 - y) * size + x) * 4;
      const alpha = pixels[from + 3];
      const demultiply = (value) =>
        alpha === 0 ? 0 : Math.min(255, Math.round((value * 255) / alpha));
      xor[to] = demultiply(pixels[from + 2]);
      xor[to + 1] = demultiply(pixels[from + 1]);
      xor[to + 2] = demultiply(pixels[from]);
      xor[to + 3] = alpha;
    }
  }
  const maskRow = Math.ceil(size / 32) * 4;
  return Buffer.concat([header, xor, Buffer.alloc(maskRow * size)]);
}

function ico(svg) {
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
  const images = sizes.map((size) => {
    const { png, pixels } = render(svg, size);
    return { size, data: size >= 256 ? png : bmpEntry(pixels, size) };
  });
  const directory = Buffer.alloc(6 + 16 * images.length);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  images.forEach(({ size, data }, index) => {
    const entry = 6 + 16 * index;
    directory.writeUInt8(size >= 256 ? 0 : size, entry);
    directory.writeUInt8(size >= 256 ? 0 : size, entry + 1);
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(data.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += data.length;
  });
  return Buffer.concat([directory, ...images.map((image) => image.data)]);
}

function icns(svg) {
  // PNG-encoded element types, from 16 px to 1024 px (512 px @2x).
  const types = [
    ['icp4', 16],
    ['icp5', 32],
    ['icp6', 64],
    ['ic07', 128],
    ['ic08', 256],
    ['ic09', 512],
    ['ic10', 1024],
    ['ic11', 32],
    ['ic12', 64],
    ['ic13', 256],
    ['ic14', 512],
  ];
  const cache = new Map();
  const chunks = types.map(([type, size]) => {
    if (!cache.has(size)) cache.set(size, render(svg, size).png);
    const data = cache.get(size);
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  });
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'ascii');
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

const outputs = new Map();
for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
  outputs.set(path.join('icons', `${size}x${size}.png`), render(source, size).png);
}
outputs.set('icon.png', render(source, 1024).png);
outputs.set('icon.ico', ico(source));
outputs.set('icon.icns', icns(macSvg(source)));

let stale = 0;
for (const [name, data] of outputs) {
  const file = path.join(buildDir, name);
  if (check) {
    let current = null;
    try {
      current = readFileSync(file);
    } catch {
      // Missing counts as stale.
    }
    if (!current || !current.equals(data)) {
      console.error(`build/${name} is out of date with build/icon.svg`);
      stale++;
    }
    continue;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
  console.log(`build/${name} (${data.length} bytes)`);
}
if (stale > 0) {
  console.error('Run `npm run icons` and commit the result.');
  process.exit(1);
}
