/**
 * The interface side of the highlighting worker. The worker is created on first use, so start-up
 * never pays for it. Results are cached; until a result arrives, callers show plain text with
 * the same metrics, so nothing moves when colours appear.
 */
import { useEffect, useState } from 'react';
import type { DiffResult, Line, WorkerRequest, WorkerResponse } from './protocol';

type Pending = { resolve: (value: WorkerResponse) => void };

let worker: Worker | null = null;
let failed = false;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker | null {
  if (worker || failed) return worker;
  try {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const entry = pending.get(event.data.id);
      if (!entry) return;
      pending.delete(event.data.id);
      entry.resolve(event.data);
    };
    worker.onerror = () => {
      failed = true;
      worker?.terminate();
      worker = null;
      for (const [id, entry] of pending) entry.resolve({ id, kind: 'error' });
      pending.clear();
    };
  } catch {
    failed = true;
  }
  return worker;
}

type RequestBody = WorkerRequest extends infer R
  ? R extends { id: number }
    ? Omit<R, 'id'>
    : never
  : never;

function request(body: RequestBody): Promise<WorkerResponse> {
  const target = getWorker();
  const id = nextId++;
  if (!target) return Promise.resolve({ id, kind: 'error' });
  return new Promise((resolve) => {
    pending.set(id, { resolve });
    const message: WorkerRequest = { ...body, id };
    target.postMessage(message);
  });
}

const MAX_CACHE = 300;
const highlightCache = new Map<string, Line[]>();
const diffCache = new Map<string, DiffResult>();

function remember<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.set(key, value);
  if (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

export async function highlightCode(code: string, language: string | null): Promise<Line[] | null> {
  const key = `${language ?? ''}\u0000${code}`;
  const cached = highlightCache.get(key);
  if (cached) return cached;
  const response = await request({ kind: 'highlight', code, language });
  if (response.kind !== 'highlight') return null;
  remember(highlightCache, key, response.lines);
  return response.lines;
}

export async function computeDiff(
  oldText: string,
  newText: string,
  language: string | null,
  context = 3,
): Promise<DiffResult | null> {
  const key = `${language ?? ''}\u0000${context}\u0000${oldText}\u0000${newText}`;
  const cached = diffCache.get(key);
  if (cached) return cached;
  const response = await request({ kind: 'diff', oldText, newText, language, context });
  if (response.kind !== 'diff') return null;
  remember(diffCache, key, response.result);
  return response.result;
}

/** Highlighted lines of `code`, or `null` until they are ready. */
export function useHighlight(code: string, language: string | null, enabled = true): Line[] | null {
  const key = `${language ?? ''}\u0000${code}`;
  const [state, setState] = useState<{ key: string; lines: Line[] | null }>(() => ({
    key,
    lines: highlightCache.get(key) ?? null,
  }));
  useEffect(() => {
    if (!enabled || highlightCache.has(key)) return;
    let live = true;
    // Debounce while text streams in, so a growing block is highlighted once it settles.
    const timer = setTimeout(() => {
      void highlightCode(code, language).then((lines) => {
        if (live) setState({ key, lines });
      });
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, code, language, enabled]);
  return state.key === key ? state.lines : (highlightCache.get(key) ?? null);
}

export function useDiff(
  oldText: string,
  newText: string,
  language: string | null,
): DiffResult | null {
  const [result, setResult] = useState<DiffResult | null>(null);
  useEffect(() => {
    let live = true;
    void computeDiff(oldText, newText, language).then((value) => {
      if (live) setResult(value);
    });
    return () => {
      live = false;
    };
  }, [oldText, newText, language]);
  return result;
}
