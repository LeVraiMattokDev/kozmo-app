import { z } from 'zod';

/**
 * Stable error codes. The interface switches on these, so a code is never renamed or reused;
 * add new ones at the end of the list.
 */
export const errorCodes = [
  'VALIDATION',
  'NOT_FOUND',
  'NOT_AVAILABLE_YET',
  'INTERNAL',
  'STORAGE',
  'MIGRATION_FAILED',
  'DATABASE_TOO_NEW',
  'PATH_OUTSIDE_COMPUTER',
  'FILE_NOT_FOUND',
  'FILE_TOO_LARGE',
  'FILE_EXISTS',
  'COMPUTER_UNAVAILABLE',
  'ENGINE_MISSING',
  'PROVIDER_UNAVAILABLE',
  'NOT_SIGNED_IN',
  'SECURE_STORAGE_UNAVAILABLE',
  'AGENT_START_FAILED',
  'AGENT_CRASHED',
  'AGENT_TIMEOUT',
  'AGENT_PROTOCOL',
  'AGENT_ERROR',
  'TURN_IN_PROGRESS',
  'NO_TURN_IN_PROGRESS',
  'CONVERSATION_ARCHIVED',
  'BOT_ARCHIVED',
  'APPROVAL_CLOSED',
  'UNSAFE_URL',
  'CANCELLED',
  'APP_CLOSING',
] as const;

export const ErrorCodeSchema = z.enum(errorCodes);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

/**
 * Default message for each code. Every message is safe to show as is: plain words, no raw
 * system text, and it says what the person can do when there is something to do.
 */
export const defaultErrorMessages: Readonly<Record<ErrorCode, string>> = {
  VALIDATION: 'Kozmo received a request it could not understand.',
  NOT_FOUND: 'This item no longer exists.',
  NOT_AVAILABLE_YET: 'This is not available in this version of Kozmo yet.',
  INTERNAL: 'Something went wrong inside Kozmo.',
  STORAGE: 'Kozmo could not read or save its data.',
  MIGRATION_FAILED:
    'Kozmo could not update its data to this version. Your previous data is untouched.',
  DATABASE_TOO_NEW:
    'Your data was saved by a newer version of Kozmo. Install the newer version to open it.',
  PATH_OUTSIDE_COMPUTER: 'That location is outside this bot’s computer.',
  FILE_NOT_FOUND: 'That file or folder does not exist.',
  FILE_TOO_LARGE: 'That file is too large to open here.',
  FILE_EXISTS: 'Something with that name already exists.',
  COMPUTER_UNAVAILABLE: 'This bot’s computer is not running.',
  ENGINE_MISSING: 'No container engine was found on this machine.',
  PROVIDER_UNAVAILABLE: 'This agent is not available on this machine.',
  NOT_SIGNED_IN: 'This bot’s provider is not connected yet.',
  SECURE_STORAGE_UNAVAILABLE:
    'Kozmo cannot store or read secrets: the system keychain is not available.',
  AGENT_START_FAILED: 'The bot’s agent program could not start.',
  AGENT_CRASHED: 'The bot’s agent program stopped unexpectedly.',
  AGENT_TIMEOUT: 'The bot’s agent program stopped responding.',
  AGENT_PROTOCOL: 'The bot’s agent program sent something Kozmo could not understand.',
  AGENT_ERROR: 'The bot’s agent program reported an error.',
  TURN_IN_PROGRESS: 'The bot is still working on the previous message.',
  NO_TURN_IN_PROGRESS: 'The bot is not working on anything right now.',
  CONVERSATION_ARCHIVED: 'This conversation is archived.',
  BOT_ARCHIVED: 'This bot is archived.',
  APPROVAL_CLOSED: 'This question has already been answered or withdrawn.',
  UNSAFE_URL: 'Kozmo only opens web and email links.',
  CANCELLED: 'Stopped.',
  APP_CLOSING: 'Kozmo is closing.',
};

/** The error shape that crosses the IPC boundary and is stored in the database. */
export const UserErrorSchema = z.object({
  code: ErrorCodeSchema,
  /** User-safe message. */
  message: z.string().max(2000),
});
export type UserError = z.infer<typeof UserErrorSchema>;

/**
 * The one error class used across Kozmo. `message` is always user-safe; `detail` holds
 * diagnostic text for logs and is never sent to the renderer.
 */
export class KozmoError extends Error {
  readonly code: ErrorCode;
  readonly detail: string | undefined;

  constructor(code: ErrorCode, message?: string, options?: { detail?: string; cause?: unknown }) {
    super(message ?? defaultErrorMessages[code], { cause: options?.cause });
    this.name = 'KozmoError';
    this.code = code;
    this.detail = options?.detail;
  }

  toUserError(): UserError {
    return { code: this.code, message: this.message };
  }

  static fromUserError(error: UserError): KozmoError {
    return new KozmoError(error.code, error.message);
  }
}

export function isKozmoError(value: unknown): value is KozmoError {
  return value instanceof KozmoError;
}

/** Converts anything thrown into a user-safe error, keeping the code when there is one. */
export function toUserError(error: unknown, fallback: ErrorCode = 'INTERNAL'): UserError {
  if (error instanceof KozmoError) return error.toUserError();
  return { code: fallback, message: defaultErrorMessages[fallback] };
}

/** Diagnostic text for logs. Never shown in the interface. */
export function describeError(error: unknown): string {
  if (error instanceof KozmoError) {
    return `${error.code}: ${error.message}${error.detail ? ` (${error.detail})` : ''}`;
  }
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}
