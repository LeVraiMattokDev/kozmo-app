import {
  KozmoError,
  defaultErrorMessages,
  errorCodes,
  type ErrorCode,
  type UserError,
} from '../../shared/errors';

/**
 * What the interface offers next to an error. The interface resolves each kind to a concrete
 * action in context (for example "Open connections" or "Start the computer").
 */
export type ErrorActionKind =
  | 'open-connections'
  | 'start-computer'
  | 'open-settings'
  | 'retry'
  | 'restore-conversation'
  | 'install-newer'
  | 'none';

interface ErrorCopy {
  /** Short heading, sentence case, no full stop. */
  title: string;
  action: ErrorActionKind;
}

/**
 * Plain headings for every error code. The core's message (already user-safe) is shown under
 * the heading; it often carries detail the heading cannot, such as which file was too large.
 */
const copy: Readonly<Record<ErrorCode, ErrorCopy>> = {
  VALIDATION: { title: 'That did not work', action: 'none' },
  NOT_FOUND: { title: 'This no longer exists', action: 'none' },
  NOT_AVAILABLE_YET: { title: 'Not available yet', action: 'none' },
  INTERNAL: { title: 'Something went wrong', action: 'retry' },
  STORAGE: { title: 'Kozmo could not save', action: 'retry' },
  MIGRATION_FAILED: { title: 'Kozmo could not update your data', action: 'none' },
  DATABASE_TOO_NEW: { title: 'Your data is from a newer Kozmo', action: 'install-newer' },
  PATH_OUTSIDE_COMPUTER: { title: 'Outside this computer', action: 'none' },
  FILE_NOT_FOUND: { title: 'File not found', action: 'retry' },
  FILE_TOO_LARGE: { title: 'File too large', action: 'none' },
  FILE_EXISTS: { title: 'Name already used', action: 'none' },
  COMPUTER_UNAVAILABLE: { title: 'The computer is not running', action: 'start-computer' },
  ENGINE_MISSING: { title: 'No container engine', action: 'open-settings' },
  PROVIDER_UNAVAILABLE: { title: 'Agent not available', action: 'open-connections' },
  NOT_SIGNED_IN: { title: 'Not connected', action: 'open-connections' },
  SECURE_STORAGE_UNAVAILABLE: { title: 'Secrets cannot be stored', action: 'none' },
  AGENT_START_FAILED: { title: 'The agent could not start', action: 'retry' },
  AGENT_CRASHED: { title: 'The agent stopped', action: 'retry' },
  AGENT_TIMEOUT: { title: 'The agent stopped responding', action: 'retry' },
  AGENT_PROTOCOL: { title: 'The agent sent something unexpected', action: 'retry' },
  AGENT_ERROR: { title: 'The agent reported an error', action: 'retry' },
  TURN_IN_PROGRESS: { title: 'Still working', action: 'none' },
  NO_TURN_IN_PROGRESS: { title: 'Nothing to stop', action: 'none' },
  CONVERSATION_ARCHIVED: { title: 'Conversation archived', action: 'restore-conversation' },
  BOT_ARCHIVED: { title: 'Bot archived', action: 'none' },
  APPROVAL_CLOSED: { title: 'Already answered', action: 'none' },
  UNSAFE_URL: { title: 'Link not opened', action: 'none' },
  CANCELLED: { title: 'Stopped', action: 'none' },
  APP_CLOSING: { title: 'Kozmo is closing', action: 'none' },
};

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (errorCodes as readonly string[]).includes(value);
}

export function errorTitle(code: string | null | undefined): string {
  return isErrorCode(code) ? copy[code].title : 'Something went wrong';
}

export function errorAction(code: string | null | undefined): ErrorActionKind {
  return isErrorCode(code) ? copy[code].action : 'none';
}

/** The message to show for an error: the core's own, or the default for its code. */
export function errorMessage(error: UserError | null | undefined): string {
  if (!error) return defaultErrorMessages.INTERNAL;
  return error.message.trim() || defaultErrorMessages[error.code];
}

/** Converts anything caught in the interface into a user-safe error. */
export function asUserError(error: unknown): UserError {
  if (error instanceof KozmoError) return error.toUserError();
  return { code: 'INTERNAL', message: defaultErrorMessages.INTERNAL };
}
