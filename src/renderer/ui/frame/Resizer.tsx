import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { cx } from '../../lib/format';

/**
 * A drag handle between two columns. While dragging it only sets the width of its own column
 * (no React render, and no style change that other elements inherit); the final width is stored
 * when the drag ends.
 * Arrow keys resize too, so it works from the keyboard.
 */
export function Resizer({
  label,
  side,
  value,
  min,
  max,
  onCommit,
  onToggle,
  className,
}: {
  label: string;
  /** Which edge of the column the handle sits on. */
  side: 'left' | 'right';
  value: number;
  min: number;
  max: number;
  onCommit: (value: number) => void;
  onToggle?: () => void;
  className?: string;
}) {
  const drag = useRef<{
    startX: number;
    start: number;
    current: number;
    column: HTMLElement | null;
    original: string;
  } | null>(null);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const column = event.currentTarget.parentElement;
    drag.current = {
      startX: event.clientX,
      start: value,
      current: value,
      column,
      original: column?.style.width ?? '',
    };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const state = drag.current;
    if (!state) return;
    const delta = (event.clientX - state.startX) * (side === 'right' ? 1 : -1);
    state.current = Math.round(Math.min(max, Math.max(min, state.start + delta)));
    if (state.column) state.column.style.width = `${state.current}px`;
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    // Hand the width back to React, which sets the stored value.
    if (state.column) state.column.style.width = state.original;
    onCommit(state.current);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step = event.shiftKey ? 48 : 16;
    const grow = side === 'right' ? 'ArrowRight' : 'ArrowLeft';
    const shrink = side === 'right' ? 'ArrowLeft' : 'ArrowRight';
    if (event.key === grow) onCommit(Math.min(max, value + step));
    else if (event.key === shrink) onCommit(Math.max(min, value - step));
    else if (event.key === 'Home') onCommit(min);
    else if (event.key === 'End') onCommit(max);
    else if (event.key === 'Enter' && onToggle) onToggle();
    else return;
    event.preventDefault();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onToggle}
      onKeyDown={onKeyDown}
      className={cx(
        'no-drag group/resizer absolute top-0 bottom-0 z-20 w-2 cursor-col-resize touch-none focus-visible:outline-none',
        side === 'right' ? '-right-1' : '-left-1',
        className,
      )}
    >
      <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-accent opacity-0 transition-opacity duration-(--dur-fast) group-hover/resizer:opacity-60 group-focus-visible/resizer:opacity-100 group-active/resizer:opacity-100" />
    </div>
  );
}
