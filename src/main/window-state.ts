import { readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';

const WindowBoundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().min(400).max(20_000),
  height: z.number().int().min(300).max(20_000),
  maximized: z.boolean(),
});
export type WindowBounds = z.infer<typeof WindowBoundsSchema>;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Window position and size, kept in a small file next to the database so that the window can
 * open where it was even when storage cannot be opened.
 */
export function loadWindowBounds(file: string): WindowBounds | null {
  try {
    const parsed = WindowBoundsSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : null;
  } catch {
    return null; // No file yet, or unreadable: open with the default size.
  }
}

export function saveWindowBounds(
  file: string,
  bounds: WindowBounds,
  log: (m: string) => void,
): void {
  try {
    writeFileSync(file, JSON.stringify(bounds));
  } catch (error) {
    log(`Could not save the window position: ${String(error)}`);
  }
}

/** True when at least a 100×100 corner of the window is on one of the displays. */
export function isVisibleOnSomeDisplay(bounds: Rect, displays: readonly Rect[]): boolean {
  return displays.some((d) => {
    const overlapX = Math.min(bounds.x + bounds.width, d.x + d.width) - Math.max(bounds.x, d.x);
    const overlapY = Math.min(bounds.y + bounds.height, d.y + d.height) - Math.max(bounds.y, d.y);
    return overlapX >= 100 && overlapY >= 100;
  });
}
