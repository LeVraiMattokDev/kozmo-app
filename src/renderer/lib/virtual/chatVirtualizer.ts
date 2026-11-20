/**
 * A virtual list made for conversations.
 *
 * - Only rows near the viewport are rendered; spacers stand in for the rest.
 * - Heights are measured with one ResizeObserver (its entries carry the size, so nothing reads
 *   layout) and kept per conversation, so returning to a conversation never jumps.
 * - It follows the bottom while pinned (new rows and streaming text stay in view) and stops as
 *   soon as the person scrolls up. Rows that change height above the viewport are compensated in
 *   the same frame, so what the person reads never moves.
 * - The browser's own scroll anchoring is turned off on the scroller; this does it instead.
 */
import { useCallback, useLayoutEffect, useReducer, useRef, useState } from 'react';

export interface VirtualRow {
  key: string;
}

export interface VirtualOptions<R extends VirtualRow> {
  rows: readonly R[];
  estimate: (row: R) => number;
  /** Heights are remembered under this key (the conversation id). */
  cacheKey: string;
  /** Pixels rendered beyond each edge of the viewport. */
  overscan?: number;
  /** Called when the person nears the top of what is loaded. */
  onNearTop?: () => void;
  /** Called when following the bottom starts or stops. */
  onPinnedChange?: (pinned: boolean) => void;
}

const heightCaches = new Map<string, Map<string, number>>();
const MAX_CACHES = 24;

function heightsFor(key: string): Map<string, number> {
  let map = heightCaches.get(key);
  if (!map) {
    map = new Map();
    heightCaches.set(key, map);
    if (heightCaches.size > MAX_CACHES) {
      const oldest = heightCaches.keys().next().value;
      if (oldest !== undefined && oldest !== key) heightCaches.delete(oldest);
    }
  }
  return map;
}

/** Index of the row containing `y` (binary search over row tops). */
function indexAt(offsets: Float64Array, count: number, y: number): number {
  let lo = 0;
  let hi = count - 1;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((offsets[mid] ?? 0) <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const BOTTOM_SLACK = 32;

/** A ResizeObserver, or `null` where there is none (tests without layout). */
function observe(callback: ResizeObserverCallback): ResizeObserver | null {
  return typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(callback);
}
const FAR = 1e9;

class Controller<R extends VirtualRow> {
  rows: readonly R[] = [];
  estimate: (row: R) => number = () => 80;
  heights: Map<string, number>;
  offsets = new Float64Array(1);
  index = new Map<string, number>();
  start = 0;
  end = -1;
  viewport = typeof window === 'undefined' ? 800 : window.innerHeight;
  contentHeight = 0;
  scrollTop = 0;
  pinned = true;
  /** Small at first, so a conversation shows within a frame; widened once it is on screen. */
  overscan = 240;
  fullOverscan = 900;
  warming = true;
  scroller: HTMLDivElement | null = null;
  content: HTMLDivElement | null = null;
  /** A scrollTop to apply after the next commit (keeps the reading position on prepend). */
  pendingScrollTop: number | null = null;
  onRender: () => void = () => undefined;
  onNearTop: (() => void) | undefined;
  onPinnedChange: ((pinned: boolean) => void) | undefined;
  rowObserver: ResizeObserver | null = null;
  frameObserver: ResizeObserver | null = null;
  elements = new Map<string, HTMLElement>();
  nearTopRequested = false;

  constructor(cacheKey: string) {
    this.heights = heightsFor(cacheKey);
  }

  configure(options: VirtualOptions<R>, render: () => void): void {
    this.estimate = options.estimate;
    this.onNearTop = options.onNearTop;
    this.onPinnedChange = (pinned) => {
      options.onPinnedChange?.(pinned);
      render();
    };
    if (options.overscan !== undefined) this.fullOverscan = options.overscan;
    this.onRender = render;
    this.setRows(options.rows);
  }

  /** The rendered window, for React. */
  snapshot(): { visible: readonly R[]; before: number; after: number; pinned: boolean } {
    const { start, end, offsets, rows } = this;
    return {
      visible: end >= start ? rows.slice(start, end + 1) : [],
      before: offsets[start] ?? 0,
      after: Math.max(0, this.total - (offsets[end + 1] ?? this.total)),
      pinned: this.pinned,
    };
  }

  heightOf(row: R): number {
    return this.heights.get(row.key) ?? this.estimate(row);
  }

  rebuild(): void {
    const n = this.rows.length;
    const offsets = new Float64Array(n + 1);
    const index = new Map<string, number>();
    let y = 0;
    for (let i = 0; i < n; i++) {
      const row = this.rows[i] as R;
      offsets[i] = y;
      index.set(row.key, i);
      y += this.heightOf(row);
    }
    offsets[n] = y;
    this.offsets = offsets;
    this.index = index;
  }

  get total(): number {
    return this.offsets[this.rows.length] ?? 0;
  }

  /** Accepts a new list of rows, keeping the first visible row where it is on screen. */
  setRows(rows: readonly R[]): void {
    if (rows === this.rows) return;
    let anchorKey: string | null = null;
    let anchorDelta = 0;
    if (!this.pinned && this.rows.length > 0) {
      const i = indexAt(this.offsets, this.rows.length, this.scrollTop);
      const row = this.rows[i];
      if (row) {
        anchorKey = row.key;
        anchorDelta = this.scrollTop - (this.offsets[i] ?? 0);
      }
    }
    this.rows = rows;
    this.rebuild();
    if (anchorKey !== null) {
      const i = this.index.get(anchorKey);
      if (i !== undefined) {
        const next = (this.offsets[i] ?? 0) + anchorDelta;
        if (Math.abs(next - this.scrollTop) > 0.5) {
          this.scrollTop = next;
          this.pendingScrollTop = next;
        }
      }
    }
    this.computeRange(true);
  }

  /** Updates the rendered window. Returns true when it changed. */
  computeRange(force = false): boolean {
    const n = this.rows.length;
    if (n === 0) {
      const changed = this.start !== 0 || this.end !== -1;
      this.start = 0;
      this.end = -1;
      return changed;
    }
    const top = this.pinned ? Math.max(0, this.total - this.viewport) : this.scrollTop;
    const bottom = top + this.viewport;
    const half = this.overscan / 2;
    const needStart = indexAt(this.offsets, n, Math.max(0, top - half));
    const needEnd = indexAt(this.offsets, n, bottom + half);
    const covered = this.start <= needStart && this.end >= needEnd && this.end < n;
    if (!force && covered) return false;
    const start = indexAt(this.offsets, n, Math.max(0, top - this.overscan));
    const end = Math.min(n - 1, indexAt(this.offsets, n, bottom + this.overscan));
    const changed = start !== this.start || end !== this.end;
    this.start = start;
    this.end = end;
    if (start <= 2 && !this.nearTopRequested && this.onNearTop && !this.pinned) {
      this.nearTopRequested = true;
      queueMicrotask(() => {
        this.nearTopRequested = false;
        this.onNearTop?.();
      });
    }
    return changed;
  }

  setPinned(pinned: boolean): void {
    if (this.pinned === pinned) return;
    this.pinned = pinned;
    this.onPinnedChange?.(pinned);
  }

  /** Applies scroll changes decided during render, once the DOM matches. */
  afterCommit(): void {
    if (this.warming) {
      this.warming = false;
      setTimeout(() => {
        this.overscan = this.fullOverscan;
        if (this.computeRange(true)) this.onRender();
      }, 80);
    }
    if (this.pendingScrollTop !== null && this.scroller) {
      this.scroller.scrollTop = this.pendingScrollTop;
      this.pendingScrollTop = null;
    }
    if (this.pinned) this.stickToBottom();
  }

  /** Brings a row near the top of the view. Returns false when that means the bottom. */
  scrollToKey(key: string): boolean {
    const i = this.index.get(key);
    if (i === undefined || !this.scroller) return true;
    const target = Math.max(0, (this.offsets[i] ?? 0) - 96);
    const max = Math.max(0, this.total - this.viewport);
    if (target >= max - BOTTOM_SLACK) return false;
    this.setPinned(false);
    this.scrollTop = target;
    this.computeRange(true);
    this.pendingScrollTop = target;
    return true;
  }

  stickToBottom(): void {
    if (!this.scroller) return;
    this.scroller.scrollTop = FAR;
    // Recorded now: the scroll event comes later, and must not read as the person scrolling down.
    this.scrollTop = this.scroller.scrollTop;
  }

  onScroll = (): void => {
    const scroller = this.scroller;
    if (!scroller) return;
    const previous = this.scrollTop;
    this.scrollTop = scroller.scrollTop;
    const max = Math.max(0, this.contentHeight - this.viewport);
    if (!this.pinned) {
      // Following starts again only when the person comes back down to the end: a small
      // scroll up near the bottom must not snap back on the next streamed word.
      if (
        this.scrollTop >= max - 1 ||
        (this.scrollTop > previous && this.scrollTop >= max - BOTTOM_SLACK)
      )
        this.setPinned(true);
    } else if (this.pinned && this.scrollTop < max - BOTTOM_SLACK * 3) {
      // Content that just got shorter (an answered approval folding up) clamps scrollTop before
      // its new height is measured. Only a person scrolling away unpins, so check the live
      // height in this rare case before deciding.
      const liveMax = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (this.scrollTop < liveMax - BOTTOM_SLACK * 3) this.setPinned(false);
      else this.stickToBottom();
    }
    if (this.computeRange()) this.onRender();
  };

  /** Scrolling up by wheel, touch or keys stops following the bottom at once. */
  onWheel = (event: WheelEvent): void => {
    if (event.deltaY < 0 && this.canScrollUp()) this.setPinned(false);
  };

  onKeyDown = (event: KeyboardEvent): void => {
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) && this.canScrollUp())
      this.setPinned(false);
  };

  /** A conversation that fits on screen, or one already at its top, cannot be scrolled away from. */
  canScrollUp(): boolean {
    return (this.scroller?.scrollTop ?? 0) > 0;
  }

  onRowsResized = (entries: ResizeObserverEntry[]): void => {
    let changed = false;
    let compensate = 0;
    for (const entry of entries) {
      const element = entry.target as HTMLElement;
      const key = element.dataset['vkey'];
      if (key === undefined || !element.isConnected) continue;
      const box = entry.borderBoxSize[0];
      const height = box ? box.blockSize : entry.contentRect.height;
      if (height <= 0) continue; // Hidden: keep the last known height.
      const i = this.index.get(key);
      const row = i === undefined ? undefined : this.rows[i];
      if (i === undefined || !row) continue;
      const previous = this.heightOf(row);
      if (Math.abs(previous - height) < 0.5) continue;
      this.heights.set(key, height);
      changed = true;
      // A row entirely above the reading position: keep what is on screen still.
      if (!this.pinned && (this.offsets[i] ?? 0) + previous <= this.scrollTop + 1)
        compensate += height - previous;
    }
    if (!changed) return;
    this.rebuild();
    const scroller = this.scroller;
    if (scroller && compensate !== 0) {
      this.scrollTop = scroller.scrollTop + compensate;
      scroller.scrollTop = this.scrollTop;
    }
    if (this.pinned) this.stickToBottom();
    this.computeRange(true);
    this.onRender();
  };

  onFrameResized = (entries: ResizeObserverEntry[]): void => {
    for (const entry of entries) {
      const box = entry.borderBoxSize[0];
      const height = box ? box.blockSize : entry.contentRect.height;
      if (height <= 0) continue;
      if (entry.target === this.scroller) this.viewport = height;
      else if (entry.target === this.content) this.contentHeight = height;
    }
    if (this.pinned) this.stickToBottom();
    if (this.computeRange()) this.onRender();
  };

  attachScroller(element: HTMLDivElement | null): void {
    if (this.scroller === element) return;
    if (this.scroller) {
      this.scroller.removeEventListener('scroll', this.onScroll);
      this.scroller.removeEventListener('wheel', this.onWheel);
      this.scroller.removeEventListener('keydown', this.onKeyDown);
      this.frameObserver?.unobserve(this.scroller);
    }
    this.scroller = element;
    if (!element) return;
    element.style.overflowAnchor = 'none';
    element.addEventListener('scroll', this.onScroll, { passive: true });
    element.addEventListener('wheel', this.onWheel, { passive: true });
    element.addEventListener('keydown', this.onKeyDown);
    this.frameObserver ??= observe(this.onFrameResized);
    this.frameObserver?.observe(element);
    this.viewport = element.clientHeight || this.viewport;
  }

  attachContent(element: HTMLDivElement | null): void {
    if (this.content === element) return;
    if (this.content) this.frameObserver?.unobserve(this.content);
    this.content = element;
    if (!element) return;
    this.frameObserver ??= observe(this.onFrameResized);
    this.frameObserver?.observe(element);
  }

  measure(element: HTMLElement | null, key: string): void {
    const previous = this.elements.get(key);
    if (previous === element) return;
    this.rowObserver ??= observe(this.onRowsResized);
    if (previous) this.rowObserver?.unobserve(previous);
    if (element) {
      this.elements.set(key, element);
      this.rowObserver?.observe(element);
    } else {
      this.elements.delete(key);
    }
  }

  dispose(): void {
    this.attachScroller(null);
    this.attachContent(null);
    this.rowObserver?.disconnect();
    this.frameObserver?.disconnect();
    this.elements.clear();
  }
}

export interface VirtualResult<R extends VirtualRow> {
  scrollerRef: (element: HTMLDivElement | null) => void;
  contentRef: (element: HTMLDivElement | null) => void;
  /** Ref for each rendered row; the row element must carry `data-vkey={row.key}`. */
  measure: (key: string) => (element: HTMLElement | null) => void;
  visible: readonly R[];
  before: number;
  after: number;
  pinned: boolean;
  scrollToBottom: () => void;
  scrollToKey: (key: string) => void;
}

export function useChatVirtualizer<R extends VirtualRow>(
  options: VirtualOptions<R>,
): VirtualResult<R> {
  const [, render] = useReducer((n: number) => n + 1, 0);
  // The controller is a small external system (DOM observers and scroll state); React only
  // reads the window it computes.
  const [controller] = useState(() => new Controller<R>(options.cacheKey));
  controller.configure(options, render);

  useLayoutEffect(() => controller.afterCommit());

  useLayoutEffect(() => () => controller.dispose(), [controller]);

  const measureRefs = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const measure = useCallback(
    (key: string) => {
      let fn = measureRefs.current.get(key);
      if (!fn) {
        fn = (element: HTMLElement | null) => {
          controller.measure(element, key);
          if (!element) measureRefs.current.delete(key);
        };
        measureRefs.current.set(key, fn);
      }
      return fn;
    },
    [controller],
  );

  const scrollerRef = useCallback(
    (element: HTMLDivElement | null) => controller.attachScroller(element),
    [controller],
  );
  const contentRef = useCallback(
    (element: HTMLDivElement | null) => controller.attachContent(element),
    [controller],
  );
  const scrollToBottom = useCallback(() => {
    controller.setPinned(true);
    controller.computeRange(true);
    controller.stickToBottom();
    render();
  }, [controller]);
  const scrollToKey = useCallback(
    (key: string) => {
      if (controller.scrollToKey(key)) render();
      else scrollToBottom();
    },
    [controller, scrollToBottom],
  );

  const { visible, before, after, pinned } = controller.snapshot();
  return {
    scrollerRef,
    contentRef,
    measure,
    visible,
    before,
    after,
    pinned,
    scrollToBottom,
    scrollToKey,
  };
}
