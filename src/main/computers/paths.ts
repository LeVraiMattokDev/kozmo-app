import { promises as fs } from 'node:fs';
import path from 'node:path';
import { KozmoError } from '../../shared/errors';
import { ComputerPathSchema, type ComputerPath } from '../../shared/model';

const isWindows = process.platform === 'win32';

function outside(detail: string): KozmoError {
  return new KozmoError('PATH_OUTSIDE_COMPUTER', undefined, { detail });
}

/**
 * Splits a computer path into segments after checking it. Rejects anything that is not a clean
 * absolute POSIX path, and on Windows anything the file system would reinterpret (drive letters,
 * alternate data streams, trailing dots and spaces).
 */
export function computerPathSegments(p: string): string[] {
  if (!ComputerPathSchema.safeParse(p).success) throw outside(`Invalid computer path: ${p}`);
  const segments = p.split('/').filter((s) => s !== '' && s !== '.');
  for (const segment of segments) {
    if (segment === '..') throw outside(`Parent segment in ${p}`);
    if (isWindows && (/[:*?"<>|]/.test(segment) || /[. ]$/.test(segment))) {
      throw outside(`Segment not allowed on Windows: ${segment}`);
    }
  }
  return segments;
}

/** Joins segments back into a normalised computer path. */
export function joinComputerPath(...segments: string[]): ComputerPath {
  return `/${segments.filter((s) => s !== '').join('/')}`;
}

export function computerPathParent(p: ComputerPath): ComputerPath {
  const segments = computerPathSegments(p);
  return joinComputerPath(...segments.slice(0, -1));
}

export function computerPathBase(p: ComputerPath): string {
  const segments = computerPathSegments(p);
  return segments[segments.length - 1] ?? '';
}

/** True when `candidate` is `root` or inside it. Both must be absolute host paths. */
export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  if (rel === '') return true;
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

async function realpathOrNull(p: string): Promise<string | null> {
  try {
    return await fs.realpath(p);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

export function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}

export interface ConfinedPath {
  /** The host path to operate on (not resolved through symlinks). */
  hostPath: string;
  /** Whether something exists at `hostPath` (a dangling symlink counts as existing). */
  exists: boolean;
  /** True when `hostPath` itself is a symlink. */
  isSymlink: boolean;
}

/**
 * Maps a computer path to a host path under `rootReal` (the real path of the computer's root)
 * and proves it stays inside, through symlinks:
 * - the deepest existing ancestor must resolve inside the root;
 * - when the path itself exists and `follow` is true, its real target must be inside too;
 *   a dangling symlink is rejected because its target cannot be checked.
 * With `follow` false (used to delete or rename a link itself), only the parent is checked.
 */
export async function confine(
  rootReal: string,
  computerPath: string,
  options: { follow: boolean },
): Promise<ConfinedPath> {
  const segments = computerPathSegments(computerPath);
  const hostPath = path.join(rootReal, ...segments);
  if (!isInside(rootReal, hostPath)) throw outside(`Escapes root: ${computerPath}`);

  // Walk up to the deepest ancestor that exists and check where it really is.
  let ancestor = segments.length > 0 ? path.dirname(hostPath) : hostPath;
  for (;;) {
    const real = await realpathOrNull(ancestor);
    if (real !== null) {
      if (!isInside(rootReal, real)) throw outside(`Ancestor resolves outside: ${computerPath}`);
      break;
    }
    if (ancestor === rootReal || !isInside(rootReal, ancestor)) {
      throw new KozmoError('COMPUTER_UNAVAILABLE', undefined, { detail: 'Root folder missing' });
    }
    ancestor = path.dirname(ancestor);
  }

  let stat: import('node:fs').Stats | null = null;
  try {
    stat = await fs.lstat(hostPath);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  if (stat === null) return { hostPath, exists: false, isSymlink: false };

  if (options.follow) {
    const real = await realpathOrNull(hostPath);
    if (real === null) throw outside(`Dangling symlink: ${computerPath}`);
    if (!isInside(rootReal, real)) throw outside(`Resolves outside: ${computerPath}`);
  }
  return { hostPath, exists: true, isSymlink: stat.isSymbolicLink() };
}

/** Converts a host path inside `roots` to a computer path, or rejects. */
export function hostToComputerPath(roots: readonly string[], hostPath: string): ComputerPath {
  if (!path.isAbsolute(hostPath)) throw outside(`Relative agent path: ${hostPath}`);
  const resolved = path.resolve(hostPath);
  for (const root of roots) {
    if (isInside(root, resolved)) {
      const rel = path.relative(root, resolved);
      return joinComputerPath(...rel.split(path.sep));
    }
  }
  throw outside(`Agent path outside the computer: ${hostPath}`);
}
