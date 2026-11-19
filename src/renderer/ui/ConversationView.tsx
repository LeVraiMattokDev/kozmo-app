import { useApi, useKozmo } from '../store/store';
import { Composer } from './Composer';
import { TranscriptView } from './Transcript';

const EMPTY: string[] = [];

export function ConversationView() {
  const api = useApi();
  const botId = useKozmo((s) => s.selectedBotId);
  const bot = useKozmo((s) => (botId ? s.bots[botId] : undefined));
  const conversationIds = useKozmo((s) => (botId ? (s.conversationsByBot[botId] ?? EMPTY) : EMPTY));
  const conversationId = useKozmo((s) => s.selectedConversationId);
  const selectConversation = useKozmo((s) => s.selectConversation);
  const run = useKozmo((s) => s.run);

  if (!botId || !bot) {
    return (
      <div className="flex flex-1 items-center justify-center text-muted">
        Pick a bot, or create one.
      </div>
    );
  }

  const newConversation = (): void => {
    void run(async () => {
      const conversation = await api.invoke('conversations.create', { botId, title: null });
      await selectConversation(conversation.id);
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b border-line px-4 py-2">
        <h1 className="font-semibold" data-testid="bot-title">
          {bot.name}
        </h1>
        <label className="sr-only" htmlFor="conversation-select">
          Conversation
        </label>
        <select
          id="conversation-select"
          data-testid="conversation-select"
          value={conversationId ?? ''}
          onChange={(e) => void run(() => selectConversation(e.target.value || null))}
          className="max-w-xs rounded-kz border border-line bg-bg px-2 py-1"
        >
          {conversationId === null ? <option value="">No conversation</option> : null}
          {conversationIds.map((id) => (
            <ConversationOption key={id} conversationId={id} />
          ))}
        </select>
        <button
          type="button"
          data-testid="new-conversation"
          onClick={newConversation}
          className="rounded-kz border border-line px-2 py-1 text-sm"
        >
          New conversation
        </button>
      </header>
      {conversationId ? (
        <>
          <TranscriptView conversationId={conversationId} />
          <Composer conversationId={conversationId} />
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center text-muted">
          Start a conversation with {bot.name}.
        </div>
      )}
    </div>
  );
}

function ConversationOption({ conversationId }: { conversationId: string }) {
  const title = useKozmo((s) => s.conversations[conversationId]?.title ?? '');
  return <option value={conversationId}>{title}</option>;
}
