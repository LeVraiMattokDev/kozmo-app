import { useState, type SyntheticEvent, type KeyboardEvent } from 'react';
import { isTurnFinished } from '../../shared/model';
import { useApi, useKozmo } from '../store/store';

const stateLabel = {
  queued: 'Starting…',
  running: 'Working…',
  'waiting-approval': 'Waiting for you',
  completed: '',
  cancelled: 'Stopped',
  failed: 'Failed',
} as const;

/**
 * The message box. Its text lives in local state, so typing never touches the store.
 */
export function Composer({ conversationId }: { conversationId: string }) {
  const api = useApi();
  const run = useKozmo((s) => s.run);
  const turnState = useKozmo((s) => s.latestTurn[conversationId]?.state ?? null);
  const [text, setText] = useState('');
  const busy = turnState !== null && !isTurnFinished(turnState);

  const send = async (): Promise<void> => {
    const message = text.trim();
    if (!message || busy) return;
    const result = await run(() =>
      api.invoke('conversations.send', { conversationId, text: message }),
    );
    if (result) setText('');
  };
  const onSubmit = (event: SyntheticEvent): void => {
    event.preventDefault();
    void send();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <form onSubmit={onSubmit} className="flex items-end gap-2 border-t border-line px-4 py-3">
      <label htmlFor="composer" className="sr-only">
        Message
      </label>
      <textarea
        id="composer"
        data-testid="composer-input"
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Message"
        className="flex-1 resize-none rounded-kz border border-line bg-surface px-3 py-2"
      />
      <span
        className="w-28 text-sm text-muted"
        data-testid="turn-state"
        data-state={turnState ?? 'none'}
        aria-live="polite"
      >
        {turnState ? stateLabel[turnState] : ''}
      </span>
      {busy ? (
        <button
          type="button"
          data-testid="stop"
          onClick={() => void run(() => api.invoke('conversations.cancel', { conversationId }))}
          className="rounded-kz border border-line px-3 py-2"
        >
          Stop
        </button>
      ) : (
        <button
          type="submit"
          data-testid="send"
          disabled={!text.trim()}
          className="rounded-kz bg-accent px-3 py-2 text-accent-text disabled:opacity-50"
        >
          Send
        </button>
      )}
    </form>
  );
}
