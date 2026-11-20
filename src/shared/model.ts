/**
 * Kozmo's domain model. Every entity has a schema; the TypeScript type is inferred from it so
 * the two never drift. This module has no Node and no DOM dependency.
 *
 * Conventions:
 * - Ids are opaque strings created by the core. The renderer never invents one.
 * - Timestamps are milliseconds since the Unix epoch (UTC), as integers.
 * - "Computer paths" are POSIX-style absolute paths inside a bot's computer ("/" is the root of
 *   the computer as the person sees it). See `ComputerPathSchema`.
 * - Optional values are `null`, not missing, so records round-trip through JSON and SQLite.
 */
import { z } from 'zod';
import { UserErrorSchema } from './errors';

// ---------------------------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------------------------

export const IdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/, 'Invalid id');
export type Id = z.infer<typeof IdSchema>;

export const TimestampSchema = z.number().int().nonnegative();
export type Timestamp = z.infer<typeof TimestampSchema>;

/**
 * A path inside a computer: absolute, POSIX separators, no `..` segment, no NUL, no backslash.
 * For a container computer it is the path inside the container (home is `/root`, shared
 * folders are under `/shared/<name>`). For a local computer `/` is the computer's folder.
 */
export const ComputerPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((p) => p.startsWith('/'), 'Path must be absolute')
  .refine((p) => !p.includes('\0') && !p.includes('\\'), 'Path contains a forbidden character')
  .refine((p) => !p.split('/').includes('..'), 'Path must not contain ".."');
export type ComputerPath = z.infer<typeof ComputerPathSchema>;

/** A file or folder name: one path segment. */
export const FileNameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (n) => n !== '.' && n !== '..' && !/[/\\\0]/.test(n),
    'Name must be a single path segment',
  );

// ---------------------------------------------------------------------------------------------
// Bots
// ---------------------------------------------------------------------------------------------

/**
 * A bot's avatar is Kozmo's comet, re-drawn from parts: a body, a face cut out of it, a colour
 * and an accessory. Values are only ever added to these lists, so stored avatars stay valid.
 */
export const avatarBodies = ['round', 'wide', 'blob', 'square', 'tall', 'ghost', 'mini'] as const;
export const avatarFaces = [
  'smile',
  'happy',
  'curious',
  'look',
  'cheeky',
  'calm',
  'sleepy',
  'focus',
  'grumpy',
  'wow',
  'stars',
  'hearts',
  'shades',
  'dizzy',
] as const;
export const avatarPalettes = [
  'ruby',
  'ember',
  'sun',
  'lime',
  'moss',
  'mint',
  'ocean',
  'cobalt',
  'iris',
  'grape',
  'rose',
  'slate',
] as const;
export const avatarAccessories = [
  'none',
  'glasses',
  'monocle',
  'mustache',
  'headset',
  'antenna',
  'cap',
  'tophat',
  'crown',
  'halo',
  'horns',
  'sprout',
  'flower',
  'bow',
] as const;

export const AvatarSchema = z.object({
  body: z.enum(avatarBodies),
  face: z.enum(avatarFaces),
  palette: z.enum(avatarPalettes),
  accessory: z.enum(avatarAccessories),
});
export type Avatar = z.infer<typeof AvatarSchema>;

/**
 * How much a bot may do without asking.
 * - `ask`: asks before edits and commands.
 * - `auto-edit`: edits freely, asks before commands.
 * - `full`: never asks (the default in a container computer, which is the sandbox).
 */
export const AutonomySchema = z.enum(['ask', 'auto-edit', 'full']);
export type Autonomy = z.infer<typeof AutonomySchema>;

/** A command line, used for custom agents and in provider manifests. */
export const CommandSchema = z.object({
  command: z.string().min(1).max(4096),
  args: z.array(z.string().max(8192)).max(256),
  /** Extra environment variables. Never secrets: those come from connections. */
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(8192)),
});
export type Command = z.infer<typeof CommandSchema>;

export const BotNameSchema = z.string().trim().min(1).max(40);
export const BotRoleSchema = z.string().trim().max(60);
export const BotInstructionsSchema = z.string().max(20_000);

export const BotSchema = z.object({
  id: IdSchema,
  name: BotNameSchema,
  avatar: AvatarSchema,
  /** Short label shown under the name, for example "Researcher". */
  role: BotRoleSchema,
  /** The bot's standing brief, given to its agent at the start of every session. */
  instructions: BotInstructionsSchema,
  providerId: IdSchema,
  /** Model id from the provider's model list; `null` means the provider's default. */
  model: z.string().max(200).nullable(),
  autonomy: AutonomySchema,
  computerId: IdSchema,
  /** Only for the `custom` provider: the command that starts the agent in ACP mode. */
  agentCommand: CommandSchema.nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  archivedAt: TimestampSchema.nullable(),
  /** Where the bot sits in the person's order of the team (`bots.reorder`); lower comes first. */
  position: z.number().int().nonnegative(),
});
export type Bot = z.infer<typeof BotSchema>;

/**
 * What a bot is doing right now, derived by the core from its conversations' turns.
 * - `idle`: nothing running.
 * - `working`: a turn is running.
 * - `waiting`: a turn is waiting for the person to answer an approval.
 */
export const BotActivityStateSchema = z.enum(['idle', 'working', 'waiting']);
export type BotActivityState = z.infer<typeof BotActivityStateSchema>;

export const BotActivitySchema = z.object({
  botId: IdSchema,
  state: BotActivityStateSchema,
  /** The conversation that is working or waiting, when there is one. */
  conversationId: IdSchema.nullable(),
});
export type BotActivity = z.infer<typeof BotActivitySchema>;

// ---------------------------------------------------------------------------------------------
// Computers
// ---------------------------------------------------------------------------------------------

export const ComputerKindSchema = z.enum(['container', 'local']);
export type ComputerKind = z.infer<typeof ComputerKindSchema>;

export const ComputerStateSchema = z.enum([
  'missing',
  'creating',
  'stopped',
  'starting',
  'running',
  'error',
]);
export type ComputerState = z.infer<typeof ComputerStateSchema>;

export const SharedFolderNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Use letters, digits, dots, dashes and underscores');

export const SharedFolderSchema = z.object({
  /** Appears inside the computer as `/shared/<name>`. */
  name: SharedFolderNameSchema,
  /** Folder on this machine. Shown to the person; never accepted from the renderer. */
  hostPath: z.string().min(1).max(4096),
  readOnly: z.boolean(),
});
export type SharedFolder = z.infer<typeof SharedFolderSchema>;

export const ComputerSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  kind: ComputerKindSchema,
  state: ComputerStateSchema,
  /** Base image of a container computer; `null` for a local computer. */
  image: z.string().max(500).nullable(),
  /** Folder on this machine of a local computer; `null` for a container computer. */
  localPath: z.string().max(4096).nullable(),
  /** The bot's home inside the computer, as a computer path. */
  homePath: ComputerPathSchema,
  sharedFolders: z.array(SharedFolderSchema).max(32),
  /** Why the computer is in the `error` state. */
  error: UserErrorSchema.nullable(),
  createdAt: TimestampSchema,
});
export type Computer = z.infer<typeof ComputerSchema>;

/**
 * The graphical screen of a bot's computer.
 * - `unavailable`: the bot works on this machine, which has the person's own screen;
 * - `off`: not started; `installing`: the desktop is being put in the computer (first time);
 * - `starting`, `running`; `failed`: `error` says why.
 */
export const DesktopStatusSchema = z.object({
  computerId: IdSchema,
  state: z.enum(['unavailable', 'off', 'installing', 'starting', 'running', 'failed']),
  /** What is happening now, in plain words, while installing or starting. */
  step: z.string().max(300).nullable(),
  error: UserErrorSchema.nullable(),
});
export type DesktopStatus = z.infer<typeof DesktopStatusSchema>;

export const ComputerStatsSchema = z.object({
  computerId: IdSchema,
  /** `null` when the kind of computer cannot measure it. */
  cpuPercent: z.number().nonnegative().nullable(),
  memoryBytes: z.number().int().nonnegative().nullable(),
  memoryLimitBytes: z.number().int().nonnegative().nullable(),
  diskBytes: z.number().int().nonnegative().nullable(),
  processCount: z.number().int().nonnegative().nullable(),
});
export type ComputerStats = z.infer<typeof ComputerStatsSchema>;

export const FileEntrySchema = z.object({
  name: z.string().min(1).max(1024),
  path: ComputerPathSchema,
  type: z.enum(['file', 'directory', 'symlink', 'other']),
  sizeBytes: z.number().int().nonnegative(),
  modifiedAt: TimestampSchema,
});
export type FileEntry = z.infer<typeof FileEntrySchema>;

export const FileContentSchema = z.object({
  path: ComputerPathSchema,
  /** `text` is UTF-8 text; `base64` is used when the file is not valid UTF-8. */
  encoding: z.enum(['text', 'base64']),
  content: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  /** True when only the first `maxBytes` were returned. */
  truncated: z.boolean(),
});
export type FileContent = z.infer<typeof FileContentSchema>;

/** One place Kozmo looked for a container engine, and what it found there. */
export const EngineAttemptSchema = z.object({
  /** For example "Docker Desktop", "Podman", "DOCKER_HOST", "Your setting". */
  label: z.string(),
  endpoint: z.string(),
  /**
   * - `found`: an engine answered; `absent`: nothing there; `refused`: a socket that nobody
   *   answers on; `denied`: this user may not use it; `unsupported`: an engine Kozmo cannot use
   *   (too old, Windows containers, remote); `failed`: anything else.
   */
  outcome: z.enum(['found', 'absent', 'refused', 'denied', 'unsupported', 'failed']),
});
export type EngineAttempt = z.infer<typeof EngineAttemptSchema>;

/** A container engine found (or not) on this machine. */
export const EngineStatusSchema = z.object({
  state: z.enum(['checking', 'found', 'missing', 'error']),
  /** For example "Docker Engine", "Podman", "OrbStack". */
  name: z.string().nullable(),
  version: z.string().nullable(),
  /** Where it was found: a socket path, named pipe or URL. */
  endpoint: z.string().nullable(),
  /** Plain-words instructions to install one on this platform when none was found. */
  installHint: z.string().nullable(),
  error: UserErrorSchema.nullable(),
  /** Which API family answered; `null` when none was found. */
  kind: z.enum(['docker', 'podman']).nullable(),
  /** True when containers run without root on this machine; `null` when unknown. */
  rootless: z.boolean().nullable(),
  /** Every place Kozmo looked, in order, for the explanation when none works. */
  attempts: z.array(EngineAttemptSchema),
  checkedAt: TimestampSchema.nullable(),
});
export type EngineStatus = z.infer<typeof EngineStatusSchema>;

/**
 * Progress while a computer is prepared (`computer.progress`). Steps run in this order; a step
 * may be skipped when there is nothing to do.
 * - `engine`: finding the container engine;
 * - `image`: downloading the base image (`fraction` when the size is known);
 * - `tools`: preparing the shared tools volume (agents, Node.js), shared by every bot;
 * - `home`: creating the bot's home volume;
 * - `container`: creating the container;
 * - `starting`: starting it.
 */
export const ComputerProgressSchema = z.object({
  computerId: IdSchema,
  step: z.enum(['engine', 'image', 'tools', 'home', 'container', 'starting']),
  /** Plain words, for example "Downloading the base image" or "Installing Codex (5 of 11)". */
  label: z.string().max(300),
  /** 0 to 1 when known. */
  fraction: z.number().min(0).max(1).nullable(),
  /** True on the last event of a preparation (success or failure; see `computer.changed`). */
  done: z.boolean(),
});
export type ComputerProgress = z.infer<typeof ComputerProgressSchema>;

/** An interactive terminal on a computer (also used for sign-in sessions). */
export const TerminalSessionSchema = z.object({
  id: IdSchema,
  computerId: IdSchema.nullable(),
  /** True for a real TTY (container exec). A local computer gets a piped shell without TTY. */
  tty: z.boolean(),
  state: z.enum(['open', 'exited']),
  exitCode: z.number().int().nullable(),
});
export type TerminalSession = z.infer<typeof TerminalSessionSchema>;

// ---------------------------------------------------------------------------------------------
// Providers and connections
// ---------------------------------------------------------------------------------------------

export const SignInMethodSchema = z.enum(['subscription', 'api-key', 'local-login']);
export type SignInMethod = z.infer<typeof SignInMethodSchema>;

export const ModelInfoSchema = z.object({
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(100),
  description: z.string().max(300).nullable(),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

/** How the bot's instructions reach the agent. */
export const InstructionsDeliverySchema = z.discriminatedUnion('kind', [
  /** ACP `systemPrompt` on session creation when the agent advertises it, else `prompt-prefix`. */
  z.object({ kind: z.literal('system-prompt') }),
  /** A file Kozmo writes in the bot's home, for example `AGENTS.md` or `CLAUDE.md`. */
  z.object({ kind: z.literal('file'), fileName: FileNameSchema }),
  /** Sent as context before the first prompt of every session. */
  z.object({ kind: z.literal('prompt-prefix') }),
  /**
   * A file at a path relative to the agent's own home directory, for example
   * `.config/opencode/AGENTS.md`. Only used in container computers, where the agent's home is
   * the bot's home; on a local computer it would overwrite the person's own file.
   */
  z.object({ kind: z.literal('home-file'), path: z.string().min(1).max(500) }),
]);
export type InstructionsDelivery = z.infer<typeof InstructionsDeliverySchema>;

/** How the chosen model reaches the agent. */
export const ModelSelectionSchema = z.discriminatedUnion('kind', [
  /** ACP session config option with category `model`. */
  z.object({ kind: z.literal('session-config') }),
  z.object({ kind: z.literal('env'), variable: z.string().min(1) }),
  /** Appended to the start command as `<flag> <model>`. */
  z.object({ kind: z.literal('arg'), flag: z.string().min(1) }),
  z.object({ kind: z.literal('none') }),
]);
export type ModelSelection = z.infer<typeof ModelSelectionSchema>;

/** How a stored credential reaches the agent inside a computer. */
export const CredentialDeliverySchema = z.discriminatedUnion('kind', [
  /** The secret is injected as this environment variable. */
  z.object({ kind: z.literal('env'), variable: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/) }),
  /** A dedicated auth volume, mounted at `mountPath` inside the computer. */
  z.object({ kind: z.literal('auth-volume'), mountPath: ComputerPathSchema }),
  /** Nothing to deliver: the agent uses what the machine is already signed in to. */
  z.object({ kind: z.literal('none') }),
  /**
   * One credential file shared by every bot of the provider: it lives in the provider's auth
   * volume and `file` (relative to the bot's home) is a symlink to it. Refreshes by the agent
   * write through the link, so every bot sees them.
   */
  z.object({ kind: z.literal('shared-file'), file: z.string().min(1).max(500) }),
  /**
   * A credential file kept in the OS keychain and copied (mode 0600) to `file` in each bot's
   * home before its agent starts. `settings` names a JSON file merged with `merge` at the same
   * time, for agents that also need a setting to use it.
   */
  z.object({
    kind: z.literal('copied-file'),
    file: z.string().min(1).max(500),
    settings: z
      .object({ file: z.string().min(1).max(500), merge: z.record(z.string(), z.unknown()) })
      .nullable(),
  }),
]);
export type CredentialDelivery = z.infer<typeof CredentialDeliverySchema>;

/**
 * What a sign-in asks of the person, which decides what the app shows:
 * - `paste-code`: open the link, sign in, then give Kozmo the code the page shows;
 * - `device-code`: open the link and type the code Kozmo shows on that page;
 * - `terminal`: the program asks questions of its own first, so its terminal is shown.
 */
export const SignInGuideSchema = z.enum(['paste-code', 'device-code', 'terminal']);
export type SignInGuide = z.infer<typeof SignInGuideSchema>;

export const SignInSpecSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('subscription'),
    /** Runs in a short-lived container with a terminal shown in the app. */
    command: CommandSchema,
    /** Exits 0 when signed in. Runs in a short-lived container with the credential attached. */
    check: CommandSchema,
    /** Where the sign-in command leaves a long-lived token, when the provider offers one. */
    tokenOutput: z.enum(['stdout-token', 'auth-files']),
    delivery: CredentialDeliverySchema,
    /** What the person signs in with, for example "Claude Pro or Max subscription". */
    label: z.string().min(1).max(100),
    /** Shown next to the sign-in terminal: what the person will be asked to do. */
    instructions: z.string().max(1000),
    /** Which accounts this unlocks, for example "ChatGPT Plus, Pro, Business". */
    unlocks: z.string().max(300),
    /**
     * How Kozmo knows the sign-in worked:
     * - `token-in-output`: a token matching `tokenPattern` was printed;
     * - `exit-and-file`: the command exited 0 and the credential file exists;
     * - `file-appears`: the credential file appeared (the command keeps running, Kozmo ends it).
     */
    completion: z.enum(['token-in-output', 'exit-and-file', 'file-appears']),
    /** Regular expression source for `token-in-output`. */
    tokenPattern: z.string().max(200).nullable(),
    guide: SignInGuideSchema,
    /**
     * Regular expression source for what the program prints when it refuses the sign-in (a wrong
     * or expired code). Its first group is shown to the person; the sign-in then ends as failed.
     */
    failurePattern: z.string().max(200).nullable(),
    /**
     * Questions the program asks that have one right answer here: when its output matches
     * `pattern` (a regular expression source), Kozmo types `input`, once.
     */
    autoAnswers: z
      .array(z.object({ pattern: z.string().min(1).max(200), input: z.string().max(100) }))
      .max(8),
  }),
  z.object({
    method: z.literal('api-key'),
    /** Label of the key in the interface, for example "Anthropic API key". */
    label: z.string().min(1),
    /** Where the person gets a key. Opened in the system browser. */
    helpUrl: z.url().nullable(),
    delivery: CredentialDeliverySchema,
    /**
     * For agents that accept keys of several vendors: the variable chosen by the key's prefix
     * (first match wins). Empty means always `delivery`.
     */
    routing: z
      .array(
        z.object({
          prefix: z.string().min(1).max(40),
          variable: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
        }),
      )
      .max(16),
  }),
  z.object({
    method: z.literal('local-login'),
    /** Exits 0 when the program on this machine is signed in; `null` means nothing to check. */
    check: CommandSchema.nullable(),
  }),
]);
export type SignInSpec = z.infer<typeof SignInSpecSchema>;

export const InstallStepSchema = z.object({
  /** Shown while the step runs, for example "Installing Claude Code". */
  label: z.string().min(1),
  command: CommandSchema,
  /** Exits 0 when the step is already done, so it can be skipped. */
  skipIf: CommandSchema.nullable(),
});
export type InstallStep = z.infer<typeof InstallStepSchema>;

/** What one autonomy level means for an agent. */
export const AutonomySetupSchema = z.object({
  level: AutonomySchema,
  /** ACP session mode set on every new and loaded session; `null` when the agent has none. */
  sessionMode: z.string().max(100).nullable(),
  /** Extra environment for the agent at this level. */
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(8192)),
});
export type AutonomySetup = z.infer<typeof AutonomySetupSchema>;

/** How an agent runs on one kind of computer. */
export const ProviderRuntimeSchema = z.object({
  /** Starts the agent in ACP mode over stdio. */
  start: CommandSchema,
  /** Environment for every agent process (never secrets). */
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(8192)),
  /** Supported autonomy levels, with what each needs. */
  autonomy: z.array(AutonomySetupSchema).min(1),
  instructions: InstructionsDeliverySchema,
  /** Programs that must be on this machine's PATH (local computers). */
  programs: z.array(z.string().min(1)).max(8),
  /** What to install when a program is missing (local computers). */
  installHint: z.string().max(500).nullable(),
});
export type ProviderRuntime = z.infer<typeof ProviderRuntimeSchema>;

/**
 * A provider manifest: everything Kozmo needs to know to run one kind of agent. Manifests live
 * in `src/main/providers/`; this schema is shared so they can be validated in tests.
 *
 * Command strings may contain `${home}` (the bot's home as the agent sees it) and
 * `${model}` (the chosen model id), resolved when the agent starts.
 */
export const ProviderManifestSchema = z.object({
  id: IdSchema,
  name: z.string().min(1).max(60),
  description: z.string().max(300),
  homepage: z.url().nullable(),
  /** The agent program or ACP adapter, and the version this manifest was verified against. */
  agentPackage: z
    .object({ name: z.string().min(1), verifiedVersion: z.string().min(1) })
    .nullable(),
  /** Only offered in development builds and tests. */
  developmentOnly: z.boolean(),
  computerKinds: z.array(ComputerKindSchema).min(1),
  /** Steps that install the agent into the shared tools volume of a container computer. */
  install: z.array(InstallStepSchema),
  /** Starts the agent in ACP mode over stdio. `null` when the bot supplies it (custom agent). */
  start: CommandSchema.nullable(),
  signIn: z.array(SignInSpecSchema),
  models: z.array(ModelInfoSchema),
  defaultModel: z.string().nullable(),
  modelSelection: ModelSelectionSchema,
  instructions: InstructionsDeliverySchema,
  /**
   * How the agent runs on each kind of computer. `null` (fake and custom agents) means: the
   * top-level `start` and `instructions`, every autonomy level, no session mode.
   */
  runtimes: z
    .object({
      container: ProviderRuntimeSchema.nullable(),
      local: ProviderRuntimeSchema.nullable(),
    })
    .nullable(),
  /** True when the agent answers without any sign-in (OpenCode's free models). */
  worksWithoutSignIn: z.boolean(),
  /**
   * After `initialize`, when the connection is an API key, call ACP `authenticate` with the
   * agent's API-key method (the one whose `_meta` declares `api-key`), as Codex requires.
   */
  acpApiKeyAuthentication: z.boolean(),
  /** What to do when the agent says it is not signed in, in plain words. */
  notSignedInHint: z.string().max(300),
});
export type ProviderManifest = z.infer<typeof ProviderManifestSchema>;

/** One way to connect a provider, as the interface shows it. */
export const ConnectionMethodInfoSchema = z.object({
  method: SignInMethodSchema,
  /** For example "Claude Pro or Max subscription", "Anthropic API key". */
  label: z.string(),
  /** What the person will be asked to do. */
  instructions: z.string(),
  /** Which accounts this unlocks, when it is a subscription. */
  unlocks: z.string().nullable(),
  /** Where this connection works. */
  computerKinds: z.array(ComputerKindSchema),
  /**
   * True when the person may paste the subscription's token themselves
   * (`connections.setSubscriptionToken`), for example the one `claude setup-token` prints.
   */
  acceptsPastedToken: z.boolean(),
  /** What an interactive sign-in asks of the person; `null` when there is none to run. */
  guide: SignInGuideSchema.nullable(),
});
export type ConnectionMethodInfo = z.infer<typeof ConnectionMethodInfoSchema>;

/** What the interface knows about a provider. */
export const ProviderInfoSchema = z.object({
  id: IdSchema,
  name: z.string(),
  description: z.string(),
  homepage: z.string().nullable(),
  computerKinds: z.array(ComputerKindSchema),
  signInMethods: z.array(SignInMethodSchema),
  /** Label for the API key field, when `api-key` is a sign-in method. */
  apiKeyLabel: z.string().nullable(),
  apiKeyHelpUrl: z.string().nullable(),
  models: z.array(ModelInfoSchema),
  defaultModel: z.string().nullable(),
  /** True when bots need an `agentCommand` (the custom agent). */
  needsAgentCommand: z.boolean(),
  /** False when this provider cannot run here yet; `unavailableReason` says why. */
  available: z.boolean(),
  unavailableReason: z.string().nullable(),
  /** Autonomy levels a bot of this provider may use, per kind of computer (empty: not offered). */
  autonomyLevels: z.object({ container: z.array(AutonomySchema), local: z.array(AutonomySchema) }),
  /** Ways to connect, with what each needs from the person. */
  connectionMethods: z.array(ConnectionMethodInfoSchema),
  /** On a local computer: whether the agent program was found on this machine. */
  local: z
    .object({
      found: z.boolean(),
      /** The programs looked for, for example "claude-agent-acp". */
      programs: z.array(z.string()),
      installHint: z.string().nullable(),
    })
    .nullable(),
  /** True when bots can talk without any connection (OpenCode's free models). */
  worksWithoutSignIn: z.boolean(),
  /** The agent version Kozmo was verified against. */
  verifiedVersion: z.string().nullable(),
});
export type ProviderInfo = z.infer<typeof ProviderInfoSchema>;

export const ConnectionStateSchema = z.enum(['connected', 'disconnected', 'checking', 'error']);
export type ConnectionState = z.infer<typeof ConnectionStateSchema>;

/** How a provider's sign-in reaches bots. Never contains the secret. */
export const ConnectionSchema = z.object({
  providerId: IdSchema,
  state: ConnectionStateSchema,
  method: SignInMethodSchema.nullable(),
  /** Account label when the provider reports one, for example an email address. */
  detail: z.string().max(200).nullable(),
  error: UserErrorSchema.nullable(),
  checkedAt: TimestampSchema.nullable(),
  /**
   * True once a bot's request to the model succeeded with this credential. No agent can check a
   * credential without using it, so `connected` alone means "signed in, not yet verified".
   */
  verified: z.boolean(),
  verifiedAt: TimestampSchema.nullable(),
});
export type Connection = z.infer<typeof ConnectionSchema>;

/** An interactive sign-in: the provider's own sign-in command, shown as a terminal. */
export const SignInSessionSchema = z.object({
  id: IdSchema,
  providerId: IdSchema,
  method: SignInMethodSchema,
  state: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
  error: UserErrorSchema.nullable(),
  /** The sign-in page the program printed (https only), once it did. */
  link: z.string().max(4096).nullable(),
  /** A one-time code to enter on that page, when the program printed one. */
  userCode: z.string().max(100).nullable(),
  /** What the person should do now, in plain words. */
  instructions: z.string().max(1000).nullable(),
  guide: SignInGuideSchema,
});
export type SignInSession = z.infer<typeof SignInSessionSchema>;

// ---------------------------------------------------------------------------------------------
// Conversations, turns, items, approvals
// ---------------------------------------------------------------------------------------------

export const ConversationTitleSchema = z.string().trim().min(1).max(200);

/**
 * Who a conversation is with, when it is not the person: another bot that writes to this one
 * (one conversation per pair), or a routine that runs in it.
 */
export const ConversationOriginSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('bot'), botId: IdSchema }),
  z.object({ kind: z.literal('routine'), routineId: IdSchema }),
]);
export type ConversationOrigin = z.infer<typeof ConversationOriginSchema>;

export const ConversationSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  /** `null` for a conversation with the person. */
  origin: ConversationOriginSchema.nullable(),
  title: ConversationTitleSchema,
  /** True once the person or the agent named it; until then Kozmo may rename it. */
  titleIsCustom: z.boolean(),
  /** The agent's ACP session id, once a session exists. */
  agentSessionId: z.string().max(500).nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  archivedAt: TimestampSchema.nullable(),
});
export type Conversation = z.infer<typeof ConversationSchema>;

export const TurnStateSchema = z.enum([
  'queued',
  'running',
  'waiting-approval',
  'completed',
  'cancelled',
  'failed',
]);
export type TurnState = z.infer<typeof TurnStateSchema>;

export const terminalTurnStates: readonly TurnState[] = ['completed', 'cancelled', 'failed'];
export function isTurnFinished(state: TurnState): boolean {
  return terminalTurnStates.includes(state);
}

/** Mirrors ACP's stop reasons, plus Kozmo's own. */
export const StopReasonSchema = z.enum([
  'end_turn',
  'max_tokens',
  'max_turn_requests',
  'refusal',
  'cancelled',
  'error',
]);
export type StopReason = z.infer<typeof StopReasonSchema>;

export const UsageSchema = z.object({
  /** Tokens currently in the context window. */
  contextUsed: z.number().int().nonnegative().nullable(),
  contextSize: z.number().int().nonnegative().nullable(),
  costAmount: z.number().nonnegative().nullable(),
  costCurrency: z.string().max(10).nullable(),
  /**
   * Tokens this turn spent, when the agent reports them (not every agent does): fresh input,
   * output, and input read from or written to the provider's cache.
   */
  inputTokens: z.number().int().nonnegative().nullable().default(null),
  outputTokens: z.number().int().nonnegative().nullable().default(null),
  cacheReadTokens: z.number().int().nonnegative().nullable().default(null),
  cacheWriteTokens: z.number().int().nonnegative().nullable().default(null),
  /** The provider and the model that answered, for pricing the turn later. */
  providerId: z.string().max(200).nullable().default(null),
  model: z.string().max(200).nullable().default(null),
});
export type Usage = z.infer<typeof UsageSchema>;

/** What a model costs through its provider's API, in US dollars per million tokens. */
export const PriceSchema = z.object({
  input: z.number().nonnegative().max(100_000),
  output: z.number().nonnegative().max(100_000),
  cacheRead: z.number().nonnegative().max(100_000),
  cacheWrite: z.number().nonnegative().max(100_000),
});
export type Price = z.infer<typeof PriceSchema>;

/** A model's price as the interface shows it. */
export const ModelPriceSchema = z.object({
  /** The model id agents report, for example `claude-opus-5-5`. */
  model: z.string().max(200),
  price: PriceSchema.nullable(),
  /** `built-in` prices ship with Kozmo (see `source`); `custom` ones were set by the person. */
  origin: z.enum(['built-in', 'custom', 'unknown']),
  /** Where a built-in price comes from and when it was read. */
  source: z.string().max(300).nullable(),
});
export type ModelPrice = z.infer<typeof ModelPriceSchema>;

export const TokenTotalsSchema = z.object({
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cacheReadTokens: z.number().nonnegative(),
  cacheWriteTokens: z.number().nonnegative(),
  /** Turns counted, and how many of them reported no tokens at all. */
  turns: z.number().int().nonnegative(),
  unreportedTurns: z.number().int().nonnegative(),
  /** What the tokens would have cost at API prices, over the turns whose model has a price. */
  estimatedCost: z.number().nonnegative(),
  /** Tokens of turns whose model has no known price (left out of `estimatedCost`). */
  unpricedTokens: z.number().nonnegative(),
});
export type TokenTotals = z.infer<typeof TokenTotalsSchema>;

/** Token use over a period, in total and broken down three ways. */
export const UsageSummarySchema = z.object({
  /** Start of the period (`null`: everything). */
  since: TimestampSchema.nullable(),
  total: TokenTotalsSchema,
  byBot: z.array(TokenTotalsSchema.extend({ botId: IdSchema })),
  byModel: z.array(
    TokenTotalsSchema.extend({
      providerId: z.string().nullable(),
      model: z.string().nullable(),
      priced: z.boolean(),
    }),
  ),
  /** One entry per local day that has turns, oldest first. `day` is `YYYY-MM-DD`. */
  byDay: z.array(TokenTotalsSchema.extend({ day: z.string() })),
});
export type UsageSummary = z.infer<typeof UsageSummarySchema>;

export const TurnSchema = z.object({
  id: IdSchema,
  conversationId: IdSchema,
  state: TurnStateSchema,
  stopReason: StopReasonSchema.nullable(),
  usage: UsageSchema.nullable(),
  error: UserErrorSchema.nullable(),
  startedAt: TimestampSchema,
  endedAt: TimestampSchema.nullable(),
});
export type Turn = z.infer<typeof TurnSchema>;

export const ToolKindSchema = z.enum([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch-mode',
  'other',
]);
export type ToolKind = z.infer<typeof ToolKindSchema>;

export const ToolStatusSchema = z.enum(['pending', 'running', 'completed', 'failed']);
export type ToolStatus = z.infer<typeof ToolStatusSchema>;

export const DiffSchema = z.object({
  /** As the agent reported it (a path inside the computer). */
  path: z.string().max(4096),
  /** `null` for a new file. */
  oldText: z.string().nullable(),
  newText: z.string(),
  truncated: z.boolean(),
});
export type Diff = z.infer<typeof DiffSchema>;

export const PlanEntrySchema = z.object({
  content: z.string(),
  priority: z.enum(['high', 'medium', 'low']),
  status: z.enum(['pending', 'in-progress', 'completed']),
});
export type PlanEntry = z.infer<typeof PlanEntrySchema>;

export const ApprovalOptionSchema = z.object({
  id: z.string().min(1).max(200),
  label: z.string().max(200),
  kind: z.enum(['allow-once', 'allow-always', 'deny-once', 'deny-always']),
});
export type ApprovalOption = z.infer<typeof ApprovalOptionSchema>;

export const ApprovalStateSchema = z.enum(['pending', 'answered', 'cancelled']);
export type ApprovalState = z.infer<typeof ApprovalStateSchema>;

/** Fields every transcript item has. */
const itemBase = {
  id: IdSchema,
  conversationId: IdSchema,
  /** The turn that produced it. */
  turnId: IdSchema,
  /** Position in the conversation, strictly increasing, assigned when the item is created. */
  seq: z.number().int().nonnegative(),
  createdAt: TimestampSchema,
};

/** Who wrote a message to a bot, when it was not the person. */
export const MessageAuthorSchema = z.discriminatedUnion('kind', [
  /** Another bot; `name` is its name when it wrote. */
  z.object({ kind: z.literal('bot'), botId: IdSchema, name: z.string().max(40) }),
  /** A routine of this bot, started by the clock or by "Run now". */
  z.object({ kind: z.literal('routine'), routineId: IdSchema, name: z.string().max(80) }),
]);
export type MessageAuthor = z.infer<typeof MessageAuthorSchema>;

export const UserMessageItemSchema = z.object({
  ...itemBase,
  type: z.literal('user-message'),
  text: z.string(),
  /** `null`: the person wrote it. */
  author: MessageAuthorSchema.nullable().default(null),
});

export const BotMessageItemSchema = z.object({
  ...itemBase,
  type: z.literal('bot-message'),
  /** Markdown. Untrusted: render as data. */
  text: z.string(),
});

export const ThoughtItemSchema = z.object({
  ...itemBase,
  type: z.literal('thought'),
  text: z.string(),
});

export const ToolCallItemSchema = z.object({
  ...itemBase,
  type: z.literal('tool-call'),
  /** The agent's id for this tool call, unique within the session. */
  toolCallId: z.string().max(500),
  kind: ToolKindSchema,
  title: z.string().max(2000),
  status: ToolStatusSchema,
  /** Short summary of the input, for example the command line or the file path. */
  input: z.string().nullable(),
  /** Text output, truncated to a fixed size in storage. */
  output: z.string().nullable(),
  diffs: z.array(DiffSchema),
  /** Output of the terminal the tool ran in, when it ran one. */
  terminalOutput: z.string().nullable(),
  locations: z.array(z.object({ path: z.string(), line: z.number().int().nullable() })),
  /** True when `output` or `terminalOutput` was cut to fit in storage. */
  truncated: z.boolean(),
});

export const PlanItemSchema = z.object({
  ...itemBase,
  type: z.literal('plan'),
  entries: z.array(PlanEntrySchema),
});

export const ApprovalRequestItemSchema = z.object({
  ...itemBase,
  type: z.literal('approval-request'),
  approvalId: IdSchema,
  toolCallId: z.string().nullable(),
  title: z.string(),
  toolKind: ToolKindSchema,
  options: z.array(ApprovalOptionSchema),
  state: ApprovalStateSchema,
  /** The option the person (or the bot's autonomy) chose. */
  chosenOptionId: z.string().nullable(),
});

export const NoticeItemSchema = z.object({
  ...itemBase,
  type: z.literal('notice'),
  level: z.enum(['info', 'warning', 'error']),
  /** Set for errors, so the interface can offer the right next step. */
  code: z.string().nullable(),
  /** User-safe text. */
  message: z.string(),
});

export const ItemSchema = z.discriminatedUnion('type', [
  UserMessageItemSchema,
  BotMessageItemSchema,
  ThoughtItemSchema,
  ToolCallItemSchema,
  PlanItemSchema,
  ApprovalRequestItemSchema,
  NoticeItemSchema,
]);
export type Item = z.infer<typeof ItemSchema>;
export type ItemType = Item['type'];
export type UserMessageItem = z.infer<typeof UserMessageItemSchema>;
export type BotMessageItem = z.infer<typeof BotMessageItemSchema>;
export type ThoughtItem = z.infer<typeof ThoughtItemSchema>;
export type ToolCallItem = z.infer<typeof ToolCallItemSchema>;
export type PlanItem = z.infer<typeof PlanItemSchema>;
export type ApprovalRequestItem = z.infer<typeof ApprovalRequestItemSchema>;
export type NoticeItem = z.infer<typeof NoticeItemSchema>;

/**
 * One change to a conversation's transcript, as delivered by the `item.upsert` event.
 * - `upsert`: the full item; replace any copy with the same id.
 * - `append`: append `text` to the `text` field of an item already received (bot messages and
 *   thoughts while they stream). Never sent for an item the renderer has not been sent yet.
 */
export const ItemChangeSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('upsert'), item: ItemSchema }),
  z.object({
    op: z.literal('append'),
    itemId: IdSchema,
    seq: z.number().int().nonnegative(),
    text: z.string(),
  }),
]);
export type ItemChange = z.infer<typeof ItemChangeSchema>;

export const ApprovalSchema = z.object({
  id: IdSchema,
  conversationId: IdSchema,
  botId: IdSchema,
  turnId: IdSchema,
  /** The transcript item that shows this approval. */
  itemId: IdSchema,
  toolCallId: z.string().nullable(),
  title: z.string(),
  toolKind: ToolKindSchema,
  options: z.array(ApprovalOptionSchema),
  state: ApprovalStateSchema,
  chosenOptionId: z.string().nullable(),
  createdAt: TimestampSchema,
  decidedAt: TimestampSchema.nullable(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

// ---------------------------------------------------------------------------------------------
// App, settings, first run, window
// ---------------------------------------------------------------------------------------------

export const ThemeSchema = z.enum(['system', 'dark', 'light']);
export type Theme = z.infer<typeof ThemeSchema>;

export const SettingsSchema = z.object({
  theme: ThemeSchema,
  /** Stop an idle container computer after this many minutes; `null` keeps it running. */
  computerIdleStopMinutes: z.number().int().min(1).max(1440).nullable(),
  /** Keep container computers running when Kozmo quits. */
  keepComputersRunningOnQuit: z.boolean(),
  /** Explicit container engine endpoint; `null` lets Kozmo find one. */
  engineEndpoint: z.string().max(1000).nullable(),
  /**
   * The bot in charge of the team, if the person named one: it may create bots and manage
   * every bot's routines. Every bot can write to the others either way.
   */
  chiefBotId: IdSchema.nullable(),
  /** API prices the person set, by model id; they win over the built-in ones. */
  prices: z.record(z.string().min(1).max(200), PriceSchema),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const defaultSettings: Settings = {
  theme: 'system',
  computerIdleStopMinutes: 30,
  keepComputersRunningOnQuit: false,
  engineEndpoint: null,
  chiefBotId: null,
  prices: {},
};

// ---------------------------------------------------------------------------------------------
// Routines
// ---------------------------------------------------------------------------------------------

/**
 * When a routine runs:
 * - `interval`: every so many minutes, counted from its last run;
 * - `daily`: at a time of day (local time, `HH:MM`), on the given week days (0 is Sunday; an
 *   empty list means every day).
 */
export const RoutineScheduleSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('interval'), minutes: z.number().int().min(5).max(10_080) }),
  z.object({
    kind: z.literal('daily'),
    time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    days: z.array(z.number().int().min(0).max(6)).max(7),
  }),
]);
export type RoutineSchedule = z.infer<typeof RoutineScheduleSchema>;

export const RoutineNameSchema = z.string().trim().min(1).max(80);
export const RoutinePromptSchema = z.string().trim().min(1).max(20_000);

/** Work a bot does by itself on a schedule, while Kozmo is open. */
export const RoutineSchema = z.object({
  id: IdSchema,
  botId: IdSchema,
  name: RoutineNameSchema,
  /** What the bot is asked each time. */
  prompt: RoutinePromptSchema,
  schedule: RoutineScheduleSchema,
  enabled: z.boolean(),
  /** The conversation its runs happen in, once it has run. */
  conversationId: IdSchema.nullable(),
  /** `null`: the person made it; otherwise the bot that did (itself, or the chief). */
  createdByBotId: IdSchema.nullable(),
  createdAt: TimestampSchema,
  lastRunAt: TimestampSchema.nullable(),
  /** How the last run ended; `running` while it is under way. */
  lastStatus: z.enum(['running', 'completed', 'failed', 'cancelled', 'skipped']).nullable(),
  /** When it runs next; `null` while it is paused. */
  nextRunAt: TimestampSchema.nullable(),
});
export type Routine = z.infer<typeof RoutineSchema>;

export const FirstRunStepStateSchema = z.enum(['pending', 'done', 'skipped']);
export type FirstRunStepState = z.infer<typeof FirstRunStepStateSchema>;

export const FirstRunStepSchema = z.enum(['engine', 'connection', 'bot']);
export type FirstRunStep = z.infer<typeof FirstRunStepSchema>;

export const FirstRunStateSchema = z.object({
  /** True once every step is done or skipped; the first-run flow is not shown again. */
  completed: z.boolean(),
  steps: z.object({
    engine: FirstRunStepStateSchema,
    connection: FirstRunStepStateSchema,
    bot: FirstRunStepStateSchema,
  }),
});
export type FirstRunState = z.infer<typeof FirstRunStateSchema>;

export const AppInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  platform: z.enum(['linux', 'darwin', 'win32', 'other']),
  arch: z.string(),
  electronVersion: z.string(),
  chromeVersion: z.string(),
  /** True in development builds and test runs. */
  isDevelopment: z.boolean(),
  /**
   * Where secrets are kept: the system `keychain`, or (Linux desktops without one) a key `file`
   * only this account can read.
   */
  secretStorage: z.enum(['keychain', 'file']),
  /** Set when storage failed to open; the interface shows it instead of the app. */
  startupError: UserErrorSchema.nullable(),
});
export type AppInfo = z.infer<typeof AppInfoSchema>;

export const WindowStateSchema = z.object({
  maximized: z.boolean(),
  fullScreen: z.boolean(),
  focused: z.boolean(),
});
export type WindowState = z.infer<typeof WindowStateSchema>;

/** Default autonomy for a computer kind: the container is the sandbox, a local folder is not. */
export function defaultAutonomyFor(kind: ComputerKind): Autonomy {
  return kind === 'container' ? 'full' : 'ask';
}
