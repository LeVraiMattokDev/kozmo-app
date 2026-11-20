import * as Tabs from '@radix-ui/react-tabs';
import { Archive, Box, CheckCircle2, FolderOpen, Laptop, Save, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  defaultAutonomyFor,
  type Autonomy,
  type Avatar as AvatarLook,
  type Bot,
  type ComputerKind,
  type ProviderInfo,
} from '../../../shared/model';
import type { UserError } from '../../../shared/errors';
import { asUserError } from '../../lib/errors';
import { cx, possessive } from '../../lib/format';
import { useApi, useKozmo, useKozmoStore } from '../../store/store';
import { useUi, type EditorTab } from '../../store/ui';
import { useActions } from '../actions';
import { Button } from '../primitives/Button';
import { CopyButton } from '../primitives/CopyButton';
import { ChoiceList, Field, Input, Select, Textarea, type SelectOption } from '../primitives/Form';
import { Confirm, Modal } from '../primitives/Overlay';
import { Callout, ErrorState, Pill, Skeleton } from '../primitives/States';
import { AvatarBuilder, randomAvatar } from './AvatarBuilder';
import { RoutinesTab } from './RoutinesTab';

/** Splits a command line on spaces, keeping quoted parts together. */
export function splitCommandLine(line: string): string[] {
  const parts: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of line.matchAll(pattern)) parts.push(match[1] ?? match[2] ?? match[3] ?? '');
  return parts;
}

function joinCommandLine(command: { command: string; args: string[] } | null): string {
  if (!command) return '';
  return [command.command, ...command.args].map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(' ');
}

/** Starting points for a bot's job: a role and the brief that goes with it. */
export const roleTemplates: readonly { role: string; instructions: string }[] = [
  {
    role: 'Researcher',
    instructions:
      'Find reliable sources, compare them, and report what matters in plain words. Give the links you used and say what you could not verify.',
  },
  {
    role: 'Developer',
    instructions:
      'Make small, careful changes. Read the code around what you touch, run the tests before you call something done, and explain what you changed and why.',
  },
  {
    role: 'Writer',
    instructions:
      'Write in a clear, warm voice. Keep sentences short, prefer examples to adjectives, and ask who the reader is when that is not clear.',
  },
  {
    role: 'Analyst',
    instructions:
      'Work from the data. Show the numbers behind every claim, state your assumptions, and point out anything that looks wrong.',
  },
  {
    role: 'Designer',
    instructions:
      'Turn rough ideas into clean, usable layouts. Explain the choices you make and offer one alternative.',
  },
  {
    role: 'Operator',
    instructions:
      'Keep things running. Look before you change anything, prefer steps that can be undone, and report exactly what you did.',
  },
];

export const autonomyChoices = [
  {
    value: 'ask' as const,
    title: 'Asks first',
    description: 'Asks before it changes files and before it runs commands.',
  },
  {
    value: 'auto-edit' as const,
    title: 'Edits on its own',
    description: 'Changes files freely and asks before it runs commands.',
  },
  {
    value: 'full' as const,
    title: 'Works on its own',
    description: 'Never asks. Best when it has its own isolated computer.',
  },
];

const allLevels: readonly Autonomy[] = ['ask', 'auto-edit', 'full'];

/** The autonomy levels a provider's agent can honour on a kind of computer. */
export function autonomyLevelsFor(
  provider: ProviderInfo | undefined,
  kind: ComputerKind,
): readonly Autonomy[] {
  const levels = provider?.autonomyLevels[kind];
  return levels && levels.length > 0 ? levels : allLevels;
}

/** The level a new bot gets: the kind's usual default when the agent supports it (as the core). */
export function defaultAutonomyOf(
  provider: ProviderInfo | undefined,
  kind: ComputerKind,
): Autonomy {
  const levels = autonomyLevelsFor(provider, kind);
  const preferred = defaultAutonomyFor(kind);
  return levels.includes(preferred) ? preferred : (levels[0] ?? preferred);
}

/** Why some levels are not offered, in plain words; `null` when every level is. */
export function autonomyLimit(
  provider: ProviderInfo | undefined,
  kind: ComputerKind,
): string | null {
  if (!provider) return null;
  const levels = autonomyLevelsFor(provider, kind);
  if (levels.length === allLevels.length) return null;
  const elsewhere = provider.autonomyLevels[kind === 'container' ? 'local' : 'container'];
  if (levels.length === 1 && levels[0] === 'full') {
    if (kind === 'container' && elsewhere.length > 1)
      return `${provider.name} cannot ask before it acts inside an isolated computer, so there it always works on its own. That is what the isolated computer is for: it only reaches its own disk and the folders you share.`;
    return `${provider.name} has no way to ask before it acts, so it always works on its own.${kind === 'local' ? ' On this machine that means it can change anything your account can.' : ''}`;
  }
  return `${provider.name} cannot use the other levels ${kind === 'container' ? 'in an isolated computer' : 'on this machine'}.`;
}

function providerOptions(
  providers: readonly ProviderInfo[],
  kind: ComputerKind | null,
): SelectOption[] {
  return providers.map((p) => {
    const unsupported = kind !== null && !p.computerKinds.includes(kind);
    return {
      value: p.id,
      label: p.name,
      description: p.description,
      disabled: !p.available || unsupported,
      disabledReason: !p.available
        ? (p.unavailableReason ?? 'Not available yet.')
        : unsupported
          ? kind === 'container'
            ? 'Only works on this machine.'
            : 'Needs its own computer.'
          : null,
    };
  });
}

/** Select items cannot use an empty value; this stands for "the provider's default". */
const DEFAULT_MODEL = 'default-model';

function modelOptions(provider: ProviderInfo | undefined): SelectOption[] {
  if (!provider || provider.models.length === 0) return [];
  const fallback = provider.models.find((m) => m.id === provider.defaultModel);
  return [
    {
      value: DEFAULT_MODEL,
      label: fallback ? `Default (${fallback.label})` : 'Default',
      description: 'Whatever the agent uses by default.',
    },
    ...provider.models.map((m) => ({ value: m.id, label: m.label, description: m.description })),
  ];
}

/** Create a bot, or edit one: profile, agent, memory and the danger zone. */
export default function BotEditor() {
  const editor = useUi((s) => s.editor);
  const setEditor = useUi((s) => s.setEditor);
  const close = (): void => setEditor({ mode: 'closed' });
  if (editor.mode === 'create') return <CreateBot onClose={close} />;
  if (editor.mode === 'edit')
    return <EditBot botId={editor.botId} tab={editor.tab} onClose={close} />;
  return null;
}

// --- Create ------------------------------------------------------------------------------------

function CreateBot({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const store = useKozmoStore();
  const providers = useKozmo((s) => s.providers);
  const engine = useKozmo((s) => s.engine);
  const engineFound = engine?.state === 'found';
  const [avatar, setAvatar] = useState<AvatarLook>(() => randomAvatar());
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [instructions, setInstructions] = useState('');
  // Choices the person has not made follow sensible defaults, which can change while the dialog
  // is open (the engine check may finish after it opened).
  const [chosenKind, setChosenKind] = useState<ComputerKind | null>(null);
  const kind: ComputerKind = chosenKind ?? (engineFound ? 'container' : 'local');
  const [folder, setFolder] = useState<{ folderToken: string; path: string } | null>(null);
  const [chosenAutonomy, setChosenAutonomy] = useState<Autonomy | null>(null);
  const usable = (id: string | null): boolean => {
    const p = providers.find((x) => x.id === id);
    return p !== undefined && p.available && p.computerKinds.includes(kind);
  };
  const [chosenProvider, setChosenProvider] = useState<string | null>(null);
  const providerId = usable(chosenProvider)
    ? (chosenProvider ?? '')
    : (providers.find((p) => p.available && p.computerKinds.includes(kind))?.id ?? '');
  const [chosenModel, setModel] = useState('');
  const model = providerId === chosenProvider ? chosenModel : '';
  const [command, setCommand] = useState('');
  const [errors, setErrors] = useState<{ name?: string; provider?: string; command?: string }>({});
  const [failure, setFailure] = useState<UserError | null>(null);
  const [pending, setPending] = useState(false);

  const provider = providers.find((p) => p.id === providerId);
  // A choice the agent cannot honour here falls back to its default.
  const autonomy =
    chosenAutonomy !== null && autonomyLevelsFor(provider, kind).includes(chosenAutonomy)
      ? chosenAutonomy
      : defaultAutonomyOf(provider, kind);

  const submit = async (): Promise<void> => {
    const nextErrors: typeof errors = {};
    if (!name.trim()) nextErrors.name = 'Give your bot a name.';
    if (!provider) nextErrors.provider = 'Choose the agent this bot runs on.';
    const [commandName, ...args] = splitCommandLine(command);
    if (provider?.needsAgentCommand && !commandName)
      nextErrors.command = 'Give the command that starts the agent.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || !provider) return;
    setPending(true);
    setFailure(null);
    try {
      const bot = await api.invoke('bots.create', {
        name: name.trim(),
        avatar,
        role: role.trim(),
        instructions,
        providerId: provider.id,
        model: model || null,
        autonomy,
        computer:
          kind === 'container'
            ? { kind: 'container', image: null }
            : { kind: 'local', folderToken: folder?.folderToken ?? null },
        agentCommand:
          provider.needsAgentCommand && commandName
            ? { command: commandName, args, env: {} }
            : null,
      });
      if (store.getState().firstRun?.steps.bot === 'pending')
        void api.invoke('firstRun.setStep', { step: 'bot', state: 'done' }).catch(() => undefined);
      onClose();
      useUi.getState().setView('chat');
      await store.getState().selectBot(bot.id);
      useUi.getState().focusComposer();
    } catch (error) {
      setFailure(asUserError(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="New bot"
      description="A bot has a face, a job, an agent to think with and a computer to work on."
      size="2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            pending={pending}
            onClick={() => void submit()}
            data-testid="create-bot"
          >
            Create bot
          </Button>
        </>
      }
    >
      <form
        className="grid gap-x-8 gap-y-6 md:grid-cols-[minmax(0,420px)_minmax(0,1fr)]"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="md:sticky md:top-0 md:self-start">
          <AvatarBuilder value={avatar} onChange={setAvatar} name={name} role={role} />
        </div>
        <div className="flex min-w-0 flex-col gap-5">
          {failure ? (
            <Callout tone="danger" title="The bot was not created">
              {failure.message}
            </Callout>
          ) : null}
          <ProfileFields
            name={name}
            role={role}
            instructions={instructions}
            nameError={errors.name}
            onName={setName}
            onRole={setRole}
            onInstructions={setInstructions}
            autoFocus
          />
          <Section title="Computer">
            <ChoiceList<ComputerKind>
              label="Computer"
              value={kind}
              onChange={setChosenKind}
              options={[
                {
                  value: 'container',
                  title: 'Its own computer',
                  icon: <Box size={16} aria-hidden />,
                  description: engineFound
                    ? 'Isolated: it only reaches its own disk and the folders you share with it.'
                    : engine?.state === 'checking' || engine === null
                      ? 'Looking for a container engine on this machine…'
                      : (engine.error?.message ??
                        'Needs a container engine such as Docker or Podman. See Settings.'),
                  disabled: !engineFound,
                  badge: engineFound ? <Pill tone="success">Recommended</Pill> : null,
                },
                {
                  value: 'local',
                  title: 'This machine',
                  icon: <Laptop size={16} aria-hidden />,
                  description: 'Works in a folder here, as you, with no isolation.',
                },
              ]}
            />
            {kind === 'local' ? (
              <FolderChoice folder={folder} onChange={setFolder} name={name} />
            ) : null}
          </Section>
          <AgentFields
            providers={providers}
            kind={kind}
            providerId={providerId}
            model={model}
            command={command}
            autonomy={autonomy}
            errors={errors}
            onProvider={(id) => {
              setChosenProvider(id);
              setModel('');
            }}
            onModel={setModel}
            onCommand={setCommand}
            onAutonomy={setChosenAutonomy}
          />
        </div>
      </form>
    </Modal>
  );
}

function FolderChoice({
  folder,
  onChange,
  name,
}: {
  folder: { folderToken: string; path: string } | null;
  onChange: (folder: { folderToken: string; path: string } | null) => void;
  name: string;
}) {
  const api = useApi();
  const [pending, setPending] = useState(false);
  const toastError = useUi((s) => s.toastError);
  return (
    <div className="mt-2 flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2 text-sm">
      <FolderOpen size={15} className="shrink-0 text-fg-3" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-fg-2">
        {folder ? (
          <span className="font-mono text-xs text-fg">{folder.path}</span>
        ) : (
          `Kozmo makes a new folder for ${name.trim() || 'this bot'}`
        )}
      </span>
      {folder ? (
        <Button size="xs" variant="ghost" onClick={() => onChange(null)}>
          Use a new folder
        </Button>
      ) : null}
      <Button
        size="xs"
        pending={pending}
        onClick={() => {
          setPending(true);
          api
            .invoke('system.pickFolder', { title: 'Choose the bot’s folder' })
            .then((picked) => {
              if (picked) onChange(picked);
            })
            .catch((e: unknown) => toastError(asUserError(e)))
            .finally(() => setPending(false));
        }}
      >
        Choose…
      </Button>
    </div>
  );
}

function Section({
  title,
  children,
  aside,
}: {
  title: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <fieldset className="flex flex-col gap-2.5">
      <legend className="mb-2.5 flex w-full items-center justify-between text-xs font-semibold tracking-[0.04em] text-fg-3 uppercase">
        {title}
        {aside}
      </legend>
      {children}
    </fieldset>
  );
}

function ProfileFields({
  name,
  role,
  instructions,
  nameError,
  onName,
  onRole,
  onInstructions,
  autoFocus = false,
}: {
  name: string;
  role: string;
  instructions: string;
  nameError?: string | undefined;
  onName: (value: string) => void;
  onRole: (value: string) => void;
  onInstructions: (value: string) => void;
  autoFocus?: boolean;
}) {
  // A template fills the brief only while the person has not written one of their own.
  const untouched =
    instructions.trim() === '' || roleTemplates.some((t) => t.instructions === instructions);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-fg-2">Start from a job</span>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Start from a job">
          {roleTemplates.map((template) => {
            const active = role === template.role;
            return (
              <button
                key={template.role}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  onRole(template.role);
                  if (untouched) onInstructions(template.instructions);
                }}
                className={cx(
                  'h-ctl-sm rounded-full border px-3 text-sm transition-colors duration-(--dur-fast)',
                  active
                    ? 'border-accent bg-accent-soft font-medium text-fg'
                    : 'border-line bg-surface text-fg-2 hover:border-line-strong hover:text-fg',
                )}
              >
                {template.role}
              </button>
            );
          })}
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" error={nameError}>
          {(props) => (
            <Input
              {...props}
              data-testid="bot-name-input"
              value={name}
              maxLength={40}
              autoFocus={autoFocus}
              placeholder="Ada"
              onChange={(e) => onName(e.target.value)}
            />
          )}
        </Field>
        <Field label="Role" optional>
          {(props) => (
            <Input
              {...props}
              value={role}
              maxLength={60}
              placeholder="Researcher"
              onChange={(e) => onRole(e.target.value)}
            />
          )}
        </Field>
      </div>
      <Field
        label="Instructions"
        optional
        hint="What this bot is for and how it should work. Given to it at the start of every conversation."
      >
        {(props) => (
          <Textarea
            {...props}
            rows={4}
            value={instructions}
            maxLength={20_000}
            placeholder="You keep our website up to date. Check links weekly and keep pages fast."
            onChange={(e) => onInstructions(e.target.value)}
          />
        )}
      </Field>
    </div>
  );
}

function AgentFields({
  providers,
  kind,
  providerId,
  model,
  command,
  autonomy,
  errors,
  onProvider,
  onModel,
  onCommand,
  onAutonomy,
  providerNote,
}: {
  providers: readonly ProviderInfo[];
  kind: ComputerKind;
  providerId: string;
  model: string;
  command: string;
  autonomy: Autonomy;
  errors: { provider?: string; command?: string };
  onProvider: (id: string) => void;
  onModel: (id: string) => void;
  onCommand: (value: string) => void;
  onAutonomy: (value: Autonomy) => void;
  providerNote?: ReactNode;
}) {
  const provider = providers.find((p) => p.id === providerId);
  const models = modelOptions(provider);
  const levels = autonomyLevelsFor(provider, kind);
  const limit = autonomyLimit(provider, kind);
  const fallback = defaultAutonomyOf(provider, kind);
  return (
    <>
      <Section title="Agent">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Runs on" error={errors.provider}>
            {(props) => (
              <Select
                {...props}
                aria-label="Agent"
                value={providerId}
                onValueChange={onProvider}
                options={providerOptions(providers, kind)}
                placeholder="Choose an agent"
              />
            )}
          </Field>
          {models.length > 0 ? (
            <Field label="Model">
              {(props) => (
                <Select
                  {...props}
                  aria-label="Model"
                  value={model || DEFAULT_MODEL}
                  onValueChange={(value) => onModel(value === DEFAULT_MODEL ? '' : value)}
                  options={models}
                />
              )}
            </Field>
          ) : null}
        </div>
        {providerNote}
        {provider && kind === 'local' && provider.local ? (
          <LocalInstall provider={provider} />
        ) : null}
        {provider ? <ConnectionNote provider={provider} kind={kind} /> : null}
        {provider?.needsAgentCommand ? (
          <Field
            label="Command that starts the agent"
            error={errors.command}
            hint="It must speak the Agent Client Protocol on its standard input and output."
          >
            {(props) => (
              <Input
                {...props}
                className="font-mono"
                value={command}
                spellCheck={false}
                placeholder="my-agent --acp"
                onChange={(e) => onCommand(e.target.value)}
              />
            )}
          </Field>
        ) : null}
      </Section>
      <Section title="How much it may do alone">
        <ChoiceList<Autonomy>
          label="How much it may do alone"
          value={levels.includes(autonomy) ? autonomy : fallback}
          onChange={onAutonomy}
          options={autonomyChoices.map((choice) => {
            const offered = levels.includes(choice.value);
            return {
              ...choice,
              description: offered
                ? choice.description
                : `Not available for ${provider?.name ?? 'this agent'} here.`,
              disabled: !offered,
              badge:
                offered && choice.value === fallback && levels.length > 1 ? (
                  <Pill>Default</Pill>
                ) : null,
            };
          })}
        />
        {limit ? (
          <p className="text-xs text-fg-2" data-testid="autonomy-limit">
            {limit}
          </p>
        ) : null}
      </Section>
    </>
  );
}

/** On a local computer: whether the agent's program is on this machine, and how to get it. */
function LocalInstall({ provider }: { provider: ProviderInfo }) {
  const local = provider.local;
  if (!local) return null;
  const programs = local.programs.join(' and ');
  if (local.found)
    return (
      <p className="flex items-center gap-1.5 text-xs text-fg-2" data-testid="local-install">
        <CheckCircle2 size={13} className="shrink-0 text-success" aria-hidden />
        <span>
          <span className="font-mono text-fg">{programs}</span> is installed on this machine.
        </span>
      </p>
    );
  return (
    <Callout tone="warning" title={`${provider.name} is not installed on this machine`}>
      <span data-testid="local-install">
        A bot on this machine runs your own copy of {provider.name}. Kozmo looked for{' '}
        <span className="font-mono text-xs text-fg">{programs}</span>.
      </span>
      {local.installHint ? (
        <span className="mt-1.5 flex items-center gap-1.5">
          <span className="min-w-0 flex-1 rounded-md bg-code px-2 py-1 font-mono text-xs break-words text-fg">
            {installCommand(local.installHint)}
          </span>
          <CopyButton text={installCommand(local.installHint)} label="Copy the command" />
        </span>
      ) : null}
    </Callout>
  );
}

/** The command in an install hint such as "Install Codex: npm install -g …". */
function installCommand(hint: string): string {
  const colon = hint.indexOf(': ');
  return colon === -1 ? hint : hint.slice(colon + 2);
}

/** Whether the bot will be able to answer with the provider's current connection, and why. */
function ConnectionNote({ provider, kind }: { provider: ProviderInfo; kind: ComputerKind }) {
  const connection = useKozmo((s) => s.connections[provider.id]);
  const actions = useActions();
  if (!connection) return null;
  if (connection.state === 'connected') return null;
  if (provider.worksWithoutSignIn)
    return (
      <p className="text-xs text-fg-2">
        {provider.name} answers with its free models without signing in. Connect it to use your own
        subscription or key.
      </p>
    );
  if (kind === 'local' && provider.connectionMethods.some((m) => m.method === 'local-login'))
    return (
      <p className="text-xs text-fg-2">
        On this machine, {provider.name} uses its own sign-in. Sign in with it once if you have not
        already, or connect a key in Connections.
      </p>
    );
  return (
    <Callout
      tone="warning"
      title={`${provider.name} is not connected yet`}
      action={
        <Button size="sm" onClick={actions.openConnections}>
          Connect
        </Button>
      }
    >
      You can create the bot now and connect before you talk to it.
    </Callout>
  );
}

// --- Edit --------------------------------------------------------------------------------------

function EditBot({ botId, tab, onClose }: { botId: string; tab: EditorTab; onClose: () => void }) {
  const bot = useKozmo((s) => s.bots[botId]);
  const setEditor = useUi((s) => s.setEditor);
  useEffect(() => {
    if (!bot) onClose();
  }, [bot, onClose]);
  if (!bot) return null;
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Edit ${bot.name}`}
      size="2xl"
      className="h-[min(720px,calc(100vh-48px))]"
    >
      <Tabs.Root
        value={tab}
        onValueChange={(value) => setEditor({ mode: 'edit', botId, tab: value as EditorTab })}
        className="flex h-full min-h-0 flex-col"
      >
        <Tabs.List
          aria-label="Bot settings"
          className="sticky top-0 z-10 -mx-6 mb-5 flex gap-1 border-b border-line bg-raised px-5"
        >
          {(
            [
              ['profile', 'Profile'],
              ['agent', 'Agent'],
              ['routines', 'Routines'],
              ['memory', 'Memory'],
              ['danger', 'Archive or delete'],
            ] as const
          ).map(([value, label]) => (
            <Tabs.Trigger
              key={value}
              value={value}
              className="relative h-10 px-2.5 text-sm text-fg-2 hover:text-fg data-[state=active]:text-fg data-[state=active]:after:absolute data-[state=active]:after:inset-x-1.5 data-[state=active]:after:-bottom-px data-[state=active]:after:h-0.5 data-[state=active]:after:rounded-full data-[state=active]:after:bg-accent"
            >
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="profile">
          <ProfileTab bot={bot} />
        </Tabs.Content>
        <Tabs.Content value="agent">
          <AgentTab bot={bot} />
        </Tabs.Content>
        <Tabs.Content value="routines">
          <RoutinesTab bot={bot} onOpenConversation={onClose} />
        </Tabs.Content>
        <Tabs.Content value="memory" className="flex min-h-0 flex-1 flex-col">
          <MemoryTab bot={bot} />
        </Tabs.Content>
        <Tabs.Content value="danger">
          <DangerTab bot={bot} onDone={onClose} />
        </Tabs.Content>
      </Tabs.Root>
    </Modal>
  );
}

function useSave(botId: string) {
  const api = useApi();
  const toast = useUi((s) => s.toast);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<UserError | null>(null);
  const save = async (
    patch: Parameters<typeof api.invoke<'bots.update'>>[1]['patch'],
  ): Promise<boolean> => {
    setPending(true);
    setError(null);
    try {
      await api.invoke('bots.update', { botId, patch });
      toast({ tone: 'success', title: 'Saved' });
      return true;
    } catch (e) {
      setError(asUserError(e));
      return false;
    } finally {
      setPending(false);
    }
  };
  return { save, pending, error };
}

function ProfileTab({ bot }: { bot: Bot }) {
  const [avatar, setAvatar] = useState(bot.avatar);
  const [name, setName] = useState(bot.name);
  const [role, setRole] = useState(bot.role);
  const [instructions, setInstructions] = useState(bot.instructions);
  const [nameError, setNameError] = useState<string | undefined>();
  const { save, pending, error } = useSave(bot.id);
  const dirty =
    JSON.stringify(avatar) !== JSON.stringify(bot.avatar) ||
    name !== bot.name ||
    role !== bot.role ||
    instructions !== bot.instructions;
  const submit = (): void => {
    if (!name.trim()) {
      setNameError('Give your bot a name.');
      return;
    }
    setNameError(undefined);
    void save({ avatar, name: name.trim(), role: role.trim(), instructions });
  };
  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="grid gap-x-8 gap-y-6 md:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        <AvatarBuilder value={avatar} onChange={setAvatar} name={name} role={role} />
        <ProfileFields
          name={name}
          role={role}
          instructions={instructions}
          nameError={nameError}
          onName={setName}
          onRole={setRole}
          onInstructions={setInstructions}
        />
      </div>
      <SaveBar dirty={dirty} pending={pending} error={error} />
    </form>
  );
}

function SaveBar({
  dirty,
  pending,
  error,
}: {
  dirty: boolean;
  pending: boolean;
  error: UserError | null;
}) {
  return (
    <div className="sticky bottom-0 -mx-6 -mb-5 flex items-center gap-3 border-t border-line bg-raised px-6 py-3">
      <span className="min-w-0 flex-1 text-sm">
        {error ? (
          <span className="text-danger">{error.message}</span>
        ) : dirty ? (
          <span className="text-fg-2">Unsaved changes</span>
        ) : (
          <span className="text-fg-3">Everything is saved</span>
        )}
      </span>
      <Button
        type="submit"
        variant="primary"
        disabled={!dirty}
        pending={pending}
        icon={<Save size={14} aria-hidden />}
      >
        Save changes
      </Button>
    </div>
  );
}

function AgentTab({ bot }: { bot: Bot }) {
  const providers = useKozmo((s) => s.providers);
  const kind = useKozmo((s) => s.computers[bot.computerId]?.kind ?? 'local');
  const [providerId, setProviderId] = useState(bot.providerId);
  const [model, setModel] = useState(bot.model ?? '');
  const [command, setCommand] = useState(joinCommandLine(bot.agentCommand));
  const [chosenAutonomy, setAutonomy] = useState<Autonomy>(bot.autonomy);
  const [errors, setErrors] = useState<{ command?: string }>({});
  const { save, pending, error } = useSave(bot.id);
  const provider = providers.find((p) => p.id === providerId);
  // Another agent may not honour the level chosen for this one: its default is used then.
  const autonomy = autonomyLevelsFor(provider, kind).includes(chosenAutonomy)
    ? chosenAutonomy
    : defaultAutonomyOf(provider, kind);
  const dirty =
    providerId !== bot.providerId ||
    model !== (bot.model ?? '') ||
    autonomy !== bot.autonomy ||
    command !== joinCommandLine(bot.agentCommand);
  const submit = (): void => {
    const [commandName, ...args] = splitCommandLine(command);
    if (provider?.needsAgentCommand && !commandName) {
      setErrors({ command: 'Give the command that starts the agent.' });
      return;
    }
    setErrors({});
    void save({
      providerId,
      model: model || null,
      autonomy,
      agentCommand:
        provider?.needsAgentCommand && commandName ? { command: commandName, args, env: {} } : null,
    });
  };
  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2.5 text-sm">
        {kind === 'container' ? (
          <Box size={16} className="text-fg-2" aria-hidden />
        ) : (
          <Laptop size={16} className="text-fg-2" aria-hidden />
        )}
        <span className="flex-1 text-fg-2">
          {kind === 'container'
            ? `${bot.name} has its own isolated computer.`
            : `${bot.name} works directly on this machine, with no isolation.`}
        </span>
      </div>
      <AgentFields
        providers={providers}
        kind={kind}
        providerId={providerId}
        model={model}
        command={command}
        autonomy={autonomy}
        errors={errors}
        onProvider={(id) => {
          setProviderId(id);
          setModel('');
        }}
        onModel={setModel}
        onCommand={setCommand}
        onAutonomy={setAutonomy}
        providerNote={
          providerId !== bot.providerId ? (
            <p className="text-xs text-warning">
              Changing the agent ends {possessive(bot.name)} current sessions. Conversations stay.
            </p>
          ) : null
        }
      />
      <SaveBar dirty={dirty} pending={pending} error={error} />
    </form>
  );
}

function MemoryTab({ bot }: { bot: Bot }) {
  const api = useApi();
  const toast = useUi((s) => s.toast);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [loadError, setLoadError] = useState<UserError | null>(null);
  const [saveError, setSaveError] = useState<UserError | null>(null);
  const [pending, setPending] = useState(false);
  const load = useMemo(
    () => async () => {
      try {
        const memory = await api.invoke('bots.memory.read', { botId: bot.id });
        setLoadError(null);
        setLoaded(memory.text);
        setText(memory.text);
      } catch (e) {
        setLoadError(asUserError(e));
      }
    },
    [api, bot.id],
  );
  useEffect(() => {
    // Loads once; state is only set after the response arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);
  const save = async (): Promise<void> => {
    setPending(true);
    setSaveError(null);
    try {
      await api.invoke('bots.memory.write', { botId: bot.id, text });
      setLoaded(text);
      toast({ tone: 'success', title: 'Memory saved' });
    } catch (e) {
      setSaveError(asUserError(e));
    } finally {
      setPending(false);
    }
  };
  if (loadError)
    return <ErrorState error={loadError} title="The memory did not load" onRetry={load} />;
  if (loaded === null) {
    return (
      <div className="flex flex-col gap-2" role="status" aria-label="Loading the memory">
        <Skeleton className="h-3 w-1/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  return (
    <form
      className="flex min-h-0 flex-1 flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className="text-sm text-fg-2">
        What {bot.name} remembers between conversations, kept in{' '}
        <span className="font-mono text-xs text-fg">MEMORY.md</span> on its computer. {bot.name}{' '}
        reads and updates it; you can too.
      </p>
      <Textarea
        aria-label={`${possessive(bot.name)} memory`}
        className="min-h-[280px] flex-1 font-mono text-xs leading-5"
        value={text}
        spellCheck={false}
        placeholder={`${bot.name} has not written anything down yet.`}
        onChange={(e) => setText(e.target.value)}
      />
      <SaveBar dirty={text !== loaded} pending={pending} error={saveError} />
    </form>
  );
}

function DangerTab({ bot, onDone }: { bot: Bot; onDone: () => void }) {
  const api = useApi();
  const toast = useUi((s) => s.toast);
  const toastError = useUi((s) => s.toastError);
  const computer = useKozmo((s) => s.computers[bot.computerId]);
  const [archiving, setArchiving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [erase, setErase] = useState(false);
  const isLocal = computer?.kind === 'local';
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-4 rounded-lg border border-line p-4">
        <Archive size={18} className="mt-0.5 shrink-0 text-fg-2" aria-hidden />
        <div className="flex-1">
          <div className="text-sm font-medium text-fg">Archive {bot.name}</div>
          <p className="mt-0.5 text-sm text-fg-2">
            Hides {bot.name} from the team and stops its computer. Everything is kept; restore it
            from Settings whenever you like.
          </p>
        </div>
        <Button
          pending={archiving}
          onClick={() => {
            setArchiving(true);
            api
              .invoke('bots.archive', { botId: bot.id })
              .then(() => {
                onDone();
                toast({
                  tone: 'info',
                  title: `${bot.name} archived`,
                  action: {
                    label: 'Undo',
                    run: () => void api.invoke('bots.restore', { botId: bot.id }),
                  },
                });
              })
              .catch((e: unknown) => toastError(asUserError(e)))
              .finally(() => setArchiving(false));
          }}
        >
          Archive
        </Button>
      </div>
      <div className="flex items-start gap-4 rounded-lg border border-danger-solid/40 p-4">
        <Trash2 size={18} className="mt-0.5 shrink-0 text-danger" aria-hidden />
        <div className="flex-1">
          <div className="text-sm font-medium text-fg">Delete {bot.name}</div>
          <p className="mt-0.5 text-sm text-fg-2">
            Deletes {bot.name}, all its conversations and its computer. This cannot be undone.
          </p>
        </div>
        <Button variant="danger" onClick={() => setDeleting(true)}>
          Delete…
        </Button>
      </div>
      <Confirm
        open={deleting}
        onOpenChange={(open) => {
          setDeleting(open);
          if (!open) setErase(false);
        }}
        title={`Delete ${bot.name}?`}
        description={<p>{bot.name} and all its conversations are deleted for good.</p>}
        confirmText={bot.name}
        confirmLabel={`Delete ${bot.name}`}
        onConfirm={async () => {
          try {
            await api.invoke('bots.delete', { botId: bot.id, eraseFiles: erase });
            onDone();
            toast({ tone: 'info', title: `${bot.name} deleted` });
          } catch (e) {
            toastError(asUserError(e));
          }
        }}
      >
        <label className="mt-4 flex items-start gap-2.5 text-sm text-fg">
          <input
            type="checkbox"
            checked={erase}
            onChange={(e) => setErase(e.target.checked)}
            className="mt-0.5 size-4 accent-(--danger-solid)"
          />
          <span>
            Also erase its files
            <span className="block text-xs text-fg-2">
              {isLocal
                ? `Empties ${computer.localPath ?? 'its folder'} if Kozmo created it. Otherwise the folder is kept.`
                : `Deletes ${possessive(bot.name)} home: its files, memory and installed tools. Otherwise they are kept on this machine.`}
            </span>
          </span>
        </label>
      </Confirm>
    </div>
  );
}
