import { KozmoError } from '../../../shared/errors';

/**
 * Why a request to the container engine failed. Every failure of the engine client is an
 * `EngineError` with one of these kinds, so callers can tell "the engine is gone" from "this
 * object does not exist" without parsing messages.
 */
export type EngineErrorKind =
  /** Nothing answers at the endpoint (socket missing, connection refused or reset). */
  | 'unreachable'
  /** The endpoint exists but this user may not use it (EACCES on the socket). */
  | 'permission-denied'
  /** HTTP 404: no such container, image, volume or exec. */
  | 'not-found'
  /** HTTP 409: a name is taken, or the object is in the wrong state. */
  | 'conflict'
  /** HTTP 400 and other 4xx answers. */
  | 'bad-request'
  /** HTTP 5xx answers. */
  | 'server'
  /** The engine did not answer in time. */
  | 'timeout'
  /** The engine answered something Kozmo could not parse. */
  | 'protocol'
  /** The caller gave up (abort signal). */
  | 'cancelled';

export class EngineError extends Error {
  readonly kind: EngineErrorKind;
  /** HTTP status, when the engine answered. */
  readonly status: number | null;

  constructor(
    kind: EngineErrorKind,
    message: string,
    options?: { status?: number; cause?: unknown },
  ) {
    super(message, { cause: options?.cause });
    this.name = 'EngineError';
    this.kind = kind;
    this.status = options?.status ?? null;
  }
}

export function isEngineError(value: unknown, kind?: EngineErrorKind): value is EngineError {
  return value instanceof EngineError && (kind === undefined || value.kind === kind);
}

/** True when the error means the engine itself is gone, not just one request. */
export function isEngineGone(error: unknown): boolean {
  return (
    isEngineError(error) && (error.kind === 'unreachable' || error.kind === 'permission-denied')
  );
}

/** Turns an engine failure into a user-safe error; anything else passes through. */
export function toKozmoError(
  error: unknown,
  fallback = 'COMPUTER_UNAVAILABLE' as const,
): KozmoError {
  if (error instanceof KozmoError) return error;
  if (error instanceof EngineError) {
    const detail = `${error.kind}${error.status !== null ? ` ${error.status}` : ''}: ${error.message}`;
    switch (error.kind) {
      case 'unreachable':
        return new KozmoError(
          'ENGINE_MISSING',
          'The container engine stopped answering. Start Docker or Podman again, then retry.',
          { detail, cause: error },
        );
      case 'permission-denied':
        return new KozmoError(
          'ENGINE_MISSING',
          'Kozmo is not allowed to use the container engine. Check that your user may use Docker or Podman.',
          { detail, cause: error },
        );
      case 'timeout':
        return new KozmoError(
          'COMPUTER_UNAVAILABLE',
          'The container engine took too long to answer. Try again in a moment.',
          { detail, cause: error },
        );
      default:
        return new KozmoError(fallback, undefined, { detail, cause: error });
    }
  }
  return new KozmoError(fallback, undefined, {
    detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    cause: error,
  });
}
