import * as Dialog from '@radix-ui/react-dialog';
import { useId, useState, type SyntheticEvent } from 'react';
import type { Autonomy } from '../../shared/model';
import { useApi, useKozmo } from '../store/store';

/** Splits a command line on spaces, keeping quoted parts together. */
export function splitCommandLine(line: string): string[] {
  const parts: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of line.matchAll(pattern)) parts.push(match[1] ?? match[2] ?? match[3] ?? '');
  return parts;
}

export function NewBotDialog() {
  const api = useApi();
  const providers = useKozmo((s) => s.providers);
  const run = useKozmo((s) => s.run);
  const selectBot = useKozmo((s) => s.selectBot);
  const selectConversation = useKozmo((s) => s.selectConversation);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [instructions, setInstructions] = useState('');
  const [providerId, setProviderId] = useState<string>('');
  const [command, setCommand] = useState('');
  const [autonomy, setAutonomy] = useState<Autonomy>('ask');
  const ids = {
    name: useId(),
    role: useId(),
    instructions: useId(),
    provider: useId(),
    command: useId(),
    autonomy: useId(),
  };

  const provider = providers.find((p) => p.id === (providerId || providers[0]?.id));

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    if (!provider) return;
    const [commandName, ...args] = splitCommandLine(command);
    const bot = await run(() =>
      api.invoke('bots.create', {
        name,
        avatar: { body: 'round', face: 'smile', palette: 'ocean', accessory: 'none' },
        role,
        instructions,
        providerId: provider.id,
        model: null,
        autonomy,
        computer: { kind: 'local', folderToken: null },
        agentCommand:
          provider.needsAgentCommand && commandName
            ? { command: commandName, args, env: {} }
            : null,
      }),
    );
    if (!bot) return;
    setOpen(false);
    setName('');
    setRole('');
    setInstructions('');
    setCommand('');
    await run(async () => {
      await selectBot(bot.id);
      const conversation = await api.invoke('conversations.create', { botId: bot.id, title: null });
      await selectConversation(conversation.id);
    });
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button
          type="button"
          data-testid="new-bot"
          className="rounded-kz bg-accent px-2 py-1 text-sm text-accent-text"
        >
          New bot
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 left-1/2 w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-kz border border-line bg-surface p-5">
          <Dialog.Title className="text-lg font-semibold">New bot</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted">
            This bot gets a folder on this machine as its computer. It works as you, with no
            isolation, so it asks before changing files or running commands.
          </Dialog.Description>
          <form className="mt-4 flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
            <label htmlFor={ids.name} className="text-sm">
              Name
            </label>
            <input
              id={ids.name}
              data-testid="bot-name-input"
              required
              maxLength={40}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-kz border border-line bg-bg px-2 py-1"
            />
            <label htmlFor={ids.role} className="text-sm">
              Role
            </label>
            <input
              id={ids.role}
              maxLength={60}
              value={role}
              onChange={(e) => setRole(e.target.value)}
              className="rounded-kz border border-line bg-bg px-2 py-1"
            />
            <label htmlFor={ids.instructions} className="text-sm">
              Instructions
            </label>
            <textarea
              id={ids.instructions}
              rows={3}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              className="rounded-kz border border-line bg-bg px-2 py-1"
            />
            <label htmlFor={ids.provider} className="text-sm">
              Agent
            </label>
            <select
              id={ids.provider}
              data-testid="provider-select"
              value={provider?.id ?? ''}
              onChange={(e) => setProviderId(e.target.value)}
              className="rounded-kz border border-line bg-bg px-2 py-1"
            >
              {providers.map((p) => (
                <option
                  key={p.id}
                  value={p.id}
                  disabled={!p.available || !p.computerKinds.includes('local')}
                >
                  {p.name}
                </option>
              ))}
            </select>
            {provider?.needsAgentCommand ? (
              <>
                <label htmlFor={ids.command} className="text-sm">
                  Command that starts the agent
                </label>
                <input
                  id={ids.command}
                  required
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="my-agent --acp"
                  className="rounded-kz border border-line bg-bg px-2 py-1 font-mono"
                />
              </>
            ) : null}
            <label htmlFor={ids.autonomy} className="text-sm">
              Asks before
            </label>
            <select
              id={ids.autonomy}
              data-testid="autonomy-select"
              value={autonomy}
              onChange={(e) => setAutonomy(e.target.value as Autonomy)}
              className="rounded-kz border border-line bg-bg px-2 py-1"
            >
              <option value="ask">Changing files and running commands</option>
              <option value="auto-edit">Running commands</option>
              <option value="full">Nothing</option>
            </select>
            <div className="mt-2 flex justify-end gap-2">
              <Dialog.Close asChild>
                <button type="button" className="rounded-kz px-3 py-1">
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="submit"
                data-testid="create-bot"
                className="rounded-kz bg-accent px-3 py-1 text-accent-text"
              >
                Create
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
