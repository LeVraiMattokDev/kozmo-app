// electron-builder afterPack hook. Linux packages copy file modes as they are on disk, and a
// checkout made with umask 002 leaves files group-writable; installed under /opt they must not
// be. Clears group and other write permission on everything in the unpacked app.
import { chmodSync, lstatSync, readdirSync } from 'node:fs';
import path from 'node:path';

function clearWriteBits(target) {
  const stat = lstatSync(target);
  if (stat.isSymbolicLink()) return;
  if (stat.mode & 0o022) chmodSync(target, stat.mode & 0o7755);
  if (stat.isDirectory()) {
    for (const name of readdirSync(target)) clearWriteBits(path.join(target, name));
  }
}

export default function afterPack(context) {
  if (context.electronPlatformName === 'linux') clearWriteBits(context.appOutDir);
}
