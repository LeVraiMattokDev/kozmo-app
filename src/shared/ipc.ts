/**
 * Typed plumbing for both sides of the API, derived from `api.ts`.
 *
 * Wire format: the renderer sends `(name, input)` on `ipcChannels.call` and receives an
 * `Envelope`. Errors travel inside the envelope rather than as thrown IPC errors, because
 * Electron reduces thrown errors to a message string and the code would be lost. Events travel
 * as `(name, payload)` on `ipcChannels.event`.
 */
import { z } from 'zod';
import {
  apiCalls,
  apiEvents,
  isCallName,
  isEventName,
  type CallInput,
  type CallName,
  type CallOutput,
  type CallParsedInput,
  type EventName,
  type EventPayload,
  type KozmoApi,
  type Unsubscribe,
} from './api';
import { KozmoError, UserErrorSchema, toUserError, type UserError } from './errors';

export const ipcChannels = {
  call: 'kozmo:call',
  event: 'kozmo:event',
} as const;

export type Envelope<T = unknown> = { ok: true; value: T } | { ok: false; error: UserError };

export const EnvelopeSchema = z.union([
  z.object({ ok: z.literal(true), value: z.unknown() }),
  z.object({ ok: z.literal(false), error: UserErrorSchema }),
]);

/**
 * What the preload script exposes as `window.kozmo`: the raw transport. The renderer turns it
 * into a typed `KozmoApi` with `createApiClient`.
 */
export interface KozmoBridge {
  invoke(name: string, input: unknown): Promise<unknown>;
  /** Registers the single event listener. Returns a function that removes it. */
  subscribe(listener: (name: string, payload: unknown) => void): () => void;
}

// ---------------------------------------------------------------------------------------------
// Main side
// ---------------------------------------------------------------------------------------------

/** The full set of handlers. A missing call is a compile error. */
export type CallHandlers<Ctx> = {
  [C in CallName]: (
    input: CallParsedInput<C>,
    ctx: Ctx,
  ) => Promise<CallOutput<C>> | CallOutput<C>;
};

export interface DispatchOptions {
  /** Also validate outputs against the schema (development and tests). */
  validateOutput: boolean;
  /** Receives unexpected errors for logging. */
  onUnexpectedError: (name: string, error: unknown) => void;
}

/**
 * Validates and runs one call. Never throws: everything ends up in the envelope. Inputs that do
 * not match the schema are rejected with `VALIDATION` before any handler runs.
 */
export async function dispatchCall<Ctx>(
  handlers: CallHandlers<Ctx>,
  name: unknown,
  rawInput: unknown,
  ctx: Ctx,
  options: DispatchOptions,
): Promise<Envelope> {
  if (!isCallName(name)) {
    return { ok: false, error: new KozmoError('VALIDATION').toUserError() };
  }
  const definition = apiCalls[name];
  const parsed = definition.input.safeParse(rawInput);
  if (!parsed.success) {
    return { ok: false, error: new KozmoError('VALIDATION').toUserError() };
  }
  try {
    const handler = handlers[name] as (input: unknown, ctx: Ctx) => unknown;
    const value: unknown = await handler(parsed.data, ctx);
    if (options.validateOutput) {
      const checked = definition.output.safeParse(value);
      if (!checked.success) {
        options.onUnexpectedError(
          name,
          new Error(`Output of ${name} does not match its schema: ${checked.error.message}`),
        );
        return { ok: false, error: new KozmoError('INTERNAL').toUserError() };
      }
    }
    return { ok: true, value: value ?? null };
  } catch (error) {
    if (!(error instanceof KozmoError) || error.code === 'INTERNAL') {
      options.onUnexpectedError(name, error);
    }
    return { ok: false, error: toUserError(error) };
  }
}

/** Sends typed events. Implemented by the main process window manager and by test sinks. */
export interface EventSink {
  emit<E extends EventName>(name: E, payload: EventPayload<E>): void;
}

/** Validates an event payload; used in development and tests to catch contract drift. */
export function checkEventPayload(name: EventName, payload: unknown): string | null {
  const result = apiEvents[name].safeParse(payload);
  return result.success ? null : result.error.message;
}

// ---------------------------------------------------------------------------------------------
// Renderer side
// ---------------------------------------------------------------------------------------------

type AnyListener = (payload: unknown) => void;

/**
 * Builds the typed API from the bridge. Unwraps envelopes, rethrows errors as `KozmoError`, and
 * fans events out to listeners by name. Events with unknown names are ignored.
 */
export function createApiClient(
  bridge: KozmoBridge,
  onListenerError: (eventName: EventName, error: unknown) => void,
): KozmoApi {
  const listeners = new Map<EventName, Set<AnyListener>>();
  bridge.subscribe((name, payload) => {
    if (!isEventName(name)) return;
    const set = listeners.get(name);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(payload);
      } catch (error) {
        // A failing listener must not stop the others.
        onListenerError(name, error);
      }
    }
  });

  return {
    async invoke<C extends CallName>(name: C, input: CallInput<C>): Promise<CallOutput<C>> {
      const raw = await bridge.invoke(name, input);
      const envelope = EnvelopeSchema.safeParse(raw);
      if (!envelope.success) throw new KozmoError('INTERNAL');
      if (!envelope.data.ok) throw KozmoError.fromUserError(envelope.data.error);
      return envelope.data.value as CallOutput<C>;
    },
    on<E extends EventName>(name: E, listener: (payload: EventPayload<E>) => void): Unsubscribe {
      let set = listeners.get(name);
      if (!set) {
        set = new Set();
        listeners.set(name, set);
      }
      const wrapped = listener as AnyListener;
      set.add(wrapped);
      return () => {
        set.delete(wrapped);
      };
    },
  };
}
