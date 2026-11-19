import { useKozmo } from '../store/store';
import { NewBotDialog } from './NewBotDialog';

const activityLabel = { idle: 'Idle', working: 'Working', waiting: 'Waiting for you' } as const;

export function BotRail() {
  const botOrder = useKozmo((s) => s.botOrder);
  return (
    <nav aria-label="Bots" className="flex min-h-0 flex-col border-r border-line bg-surface">
      <div className="flex items-center justify-between px-3 py-3">
        <span className="font-semibold">Team</span>
        <NewBotDialog />
      </div>
      <ul className="flex-1 overflow-y-auto px-2" data-testid="bot-list">
        {botOrder.map((id) => (
          <BotRow key={id} botId={id} />
        ))}
      </ul>
    </nav>
  );
}

function BotRow({ botId }: { botId: string }) {
  const bot = useKozmo((s) => s.bots[botId]);
  const activity = useKozmo((s) => s.activity[botId]?.state ?? 'idle');
  const selected = useKozmo((s) => s.selectedBotId === botId);
  const selectBot = useKozmo((s) => s.selectBot);
  const run = useKozmo((s) => s.run);
  if (!bot) return null;
  return (
    <li>
      <button
        type="button"
        data-testid="bot-item"
        data-activity={activity}
        aria-current={selected ? 'true' : undefined}
        onClick={() => void run(() => selectBot(botId))}
        className={`mb-1 w-full rounded-kz px-2 py-2 text-left ${selected ? 'bg-surface-2' : ''}`}
      >
        <span className="block font-medium">{bot.name}</span>
        <span className="block text-xs text-muted">
          {bot.role ? `${bot.role} · ` : ''}
          {activityLabel[activity]}
        </span>
      </button>
    </li>
  );
}
