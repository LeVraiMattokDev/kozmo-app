/**
 * The API between the interface (renderer) and the core (main process).
 *
 * This file is the single definition of every call and every event. Both sides are typed from
 * it (see `ipc.ts`): the main process must implement every call, validates every input against
 * the schema here before acting, and the preload bridge exposes exactly this surface as
 * `window.kozmo`. `src/renderer/dev/mockApi.ts` implements the same surface in the browser.
 *
 * General guarantees:
 * - Calls resolve with the output, or reject with a `KozmoError` whose `code` is one of
 *   `errorCodes` and whose `message` is safe to show.
 * - Events are delivered in the order the core emitted them, on one channel. In particular,
 *   for a conversation, every `item.upsert` that precedes a `turn.changed` in the core is
 *   delivered before that `turn.changed`.
 * - Lists are returned in a stable, documented order.
 */
import { z } from 'zod';
import {
  AppInfoSchema,
  ApprovalSchema,
  AutonomySchema,
  AvatarSchema,
  BotActivitySchema,
  BotInstructionsSchema,
  BotNameSchema,
  BotRoleSchema,
  BotSchema,
  CommandSchema,
  ComputerPathSchema,
  ComputerProgressSchema,
  ComputerSchema,
  ComputerStatsSchema,
  ConnectionSchema,
  ConversationSchema,
  ConversationTitleSchema,
  DesktopStatusSchema,
  EngineStatusSchema,
  FileContentSchema,
  FileEntrySchema,
  FileNameSchema,
  FirstRunStateSchema,
  FirstRunStepSchema,
  FirstRunStepStateSchema,
  IdSchema,
  ItemChangeSchema,
  ItemSchema,
  ModelInfoSchema,
  ModelPriceSchema,
  PriceSchema,
  ProviderInfoSchema,
  RoutineNameSchema,
  RoutinePromptSchema,
  RoutineScheduleSchema,
  RoutineSchema,
  SettingsSchema,
  SharedFolderNameSchema,
  SignInMethodSchema,
  SignInSessionSchema,
  TerminalSessionSchema,
  TurnSchema,
  UsageSummarySchema,
  UserMessageItemSchema,
  WindowStateSchema,
} from './model';

const Empty = z.object({}).strict();
const Void = z.null();

const BotRef = z.object({ botId: IdSchema }).strict();
const ConversationRef = z.object({ conversationId: IdSchema }).strict();
const ComputerRef = z.object({ computerId: IdSchema }).strict();
const ProviderRef = z.object({ providerId: IdSchema }).strict();
const ComputerFileRef = z.object({ computerId: IdSchema, path: ComputerPathSchema }).strict();

/** Size limits that bound what the renderer can ask the core to move in one call. */
export const apiLimits = {
  /** Largest message a person can send. */
  maxMessageChars: 100_000,
  /** Largest file the interface can read through `computers.files.read`. */
  maxFileReadBytes: 5 * 1024 * 1024,
  /** Largest file the interface can write through `computers.files.write`. */
  maxFileWriteBytes: 5 * 1024 * 1024,
  /** Largest page of transcript items. */
  maxItemsPage: 1000,
  /** Largest terminal input in one call. */
  maxTerminalInput: 64 * 1024,
  /** Largest piece of screen input in one call, in base64 characters. */
  maxDesktopInput: 1024 * 1024,
} as const;

/** How a new bot gets its computer. */
export const NewComputerSchema = z.discriminatedUnion('kind', [
  /** A container computer from the default (or given) base image. */
  z.object({ kind: z.literal('container'), image: z.string().max(500).nullable() }).strict(),
  /**
   * A local folder. `folderToken` comes from `system.pickFolder`; `null` creates a new folder
   * for the bot under Kozmo's data directory. The renderer never sends a host path.
   */
  z.object({ kind: z.literal('local'), folderToken: IdSchema.nullable() }).strict(),
]);
export type NewComputer = z.infer<typeof NewComputerSchema>;

export const BotCreateInputSchema = z
  .object({
    name: BotNameSchema,
    avatar: AvatarSchema,
    role: BotRoleSchema,
    instructions: BotInstructionsSchema,
    providerId: IdSchema,
    model: z.string().max(200).nullable(),
    /** `null` picks the default for the computer kind (`full` in a container, `ask` locally). */
    autonomy: AutonomySchema.nullable(),
    computer: NewComputerSchema,
    agentCommand: CommandSchema.nullable(),
  })
  .strict();
export type BotCreateInput = z.infer<typeof BotCreateInputSchema>;

export const BotUpdateInputSchema = z
  .object({
    botId: IdSchema,
    patch: z
      .object({
        name: BotNameSchema,
        avatar: AvatarSchema,
        role: BotRoleSchema,
        instructions: BotInstructionsSchema,
        providerId: IdSchema,
        model: z.string().max(200).nullable(),
        autonomy: AutonomySchema,
        agentCommand: CommandSchema.nullable(),
      })
      .partial()
      .strict(),
  })
  .strict();
export type BotUpdateInput = z.infer<typeof BotUpdateInputSchema>;

/** Definition of one call: input schema, output schema. */
interface CallDefinition<I extends z.ZodType, O extends z.ZodType> {
  input: I;
  output: O;
}
function call<I extends z.ZodType, O extends z.ZodType>(input: I, output: O): CallDefinition<I, O> {
  return { input, output };
}

/**
 * Every call. Keys are `<area>.<verb>`. Each comment says what the call does and which events
 * it causes; the events carry the authoritative new state, so the interface can rely on events
 * alone and treat return values as a convenience.
 */
export const apiCalls = {
  // --- App -------------------------------------------------------------------------------------

  /** Version, platform and whether storage opened. Never fails. */
  'app.info': call(Empty, AppInfoSchema),
  /**
   * Opens a link in the system browser after a scheme check: `https`, `http` and `mailto` only.
   * Rejects with `UNSAFE_URL` otherwise.
   */
  'app.openExternal': call(z.object({ url: z.string().max(8192) }).strict(), Void),
  /** Quits the app cleanly: stops agents, stops computers unless the settings keep them. */
  'app.quit': call(Empty, Void),

  /** Where the first-run flow is. */
  'firstRun.get': call(Empty, FirstRunStateSchema),
  /** Marks one first-run step done or skipped. Emits `firstRun.changed`. */
  'firstRun.setStep': call(
    z.object({ step: FirstRunStepSchema, state: FirstRunStepStateSchema }).strict(),
    FirstRunStateSchema,
  ),

  // --- Window ----------------------------------------------------------------------------------

  'window.getState': call(Empty, WindowStateSchema),
  'window.minimize': call(Empty, Void),
  /** Maximises, or restores when already maximised. Emits `window.changed`. */
  'window.toggleMaximize': call(Empty, Void),
  /** Closes the window, which quits the app. */
  'window.close': call(Empty, Void),

  // --- Settings --------------------------------------------------------------------------------

  'settings.get': call(Empty, SettingsSchema),
  /** Applies a partial update and returns the full settings. Emits `settings.changed`. */
  'settings.update': call(SettingsSchema.partial().strict(), SettingsSchema),

  // --- Usage -----------------------------------------------------------------------------------

  /**
   * Tokens spent over the last `days` days (`null`: since the beginning), with what they would
   * have cost at API prices. Only turns whose agent reported tokens can be counted.
   */
  'usage.summary': call(
    z.object({ days: z.number().int().min(1).max(3660).nullable() }).strict(),
    UsageSummarySchema,
  ),
  /** The price of every model seen in the usage, and of every model Kozmo has a price for. */
  'usage.prices': call(Empty, z.array(ModelPriceSchema)),
  /** Sets the person's own price for a model; `null` goes back to the built-in one. */
  'usage.setPrice': call(
    z.object({ model: z.string().trim().min(1).max(200), price: PriceSchema.nullable() }).strict(),
    z.array(ModelPriceSchema),
  ),

  // --- System dialogs --------------------------------------------------------------------------

  /**
   * Shows the system folder picker. Returns `null` when cancelled; otherwise the chosen path
   * (for display) and a token that other calls accept in place of a path. Tokens are valid for
   * this run of the app only.
   */
  'system.pickFolder': call(
    z.object({ title: z.string().max(200).nullable() }).strict(),
    z.object({ folderToken: IdSchema, path: z.string() }).nullable(),
  ),

  /**
   * Puts text on the system clipboard. The interface cannot write to the clipboard itself (it
   * holds no browser permission), so every copy goes through here.
   */
  'system.copyText': call(z.object({ text: z.string().max(4_000_000) }).strict(), Void),

  // --- Providers and connections ---------------------------------------------------------------

  /** Every provider this build offers, in display order. */
  'providers.list': call(Empty, z.array(ProviderInfoSchema)),
  /**
   * Models of a provider. Starts from the manifest's list; may be refined by asking the agent.
   * Rejects with `NOT_FOUND` for an unknown provider.
   */
  'providers.models': call(ProviderRef, z.array(ModelInfoSchema)),

  /** One connection per provider, in the order of `providers.list`. */
  'connections.list': call(Empty, z.array(ConnectionSchema)),
  /**
   * Checks whether the provider's sign-in still works. Emits `connection.changed` with
   * `checking`, then with the result.
   */
  'connections.check': call(ProviderRef, ConnectionSchema),
  /**
   * Stores an API key (encrypted with the OS keychain; never returned). Emits
   * `connection.changed`. Rejects with `SECURE_STORAGE_UNAVAILABLE` when there is no keychain.
   */
  'connections.setApiKey': call(
    z.object({ providerId: IdSchema, apiKey: z.string().trim().min(1).max(10_000) }).strict(),
    ConnectionSchema,
  ),
  /** Forgets the stored credential. Emits `connection.changed`. */
  'connections.disconnect': call(ProviderRef, ConnectionSchema),
  /**
   * Stores a subscription token the person copied from a sign-in (for example the token
   * `claude setup-token` prints, when Kozmo could not read it from the terminal itself).
   * Encrypted with the OS keychain; never returned. Rejects with `VALIDATION` when the provider
   * has no token-based subscription or the text does not look like its token, and with
   * `SECURE_STORAGE_UNAVAILABLE` when there is no keychain. Emits `connection.changed`.
   */
  'connections.setSubscriptionToken': call(
    z.object({ providerId: IdSchema, token: z.string().trim().min(1).max(10_000) }).strict(),
    ConnectionSchema,
  ),
  /**
   * Starts the provider's own sign-in command in a short-lived computer and returns the session.
   * Output arrives as `signIn.output`; the end arrives as `signIn.changed`, followed by
   * `connection.changed` on success.
   */
  'connections.signIn.start': call(
    z
      .object({
        providerId: IdSchema,
        method: SignInMethodSchema,
        cols: z.number().int().min(10).max(1000),
        rows: z.number().int().min(2).max(500),
      })
      .strict(),
    SignInSessionSchema,
  ),
  /** Sends keystrokes or pasted text to a running sign-in. */
  'connections.signIn.input': call(
    z.object({ signInId: IdSchema, data: z.string().max(apiLimits.maxTerminalInput) }).strict(),
    Void,
  ),
  'connections.signIn.resize': call(
    z
      .object({
        signInId: IdSchema,
        cols: z.number().int().min(10).max(1000),
        rows: z.number().int().min(2).max(500),
      })
      .strict(),
    Void,
  ),
  /**
   * Gives the sign-in program the code its page showed the person (`paste-code` sign-ins): types
   * it and presses Enter.
   */
  'connections.signIn.submitCode': call(
    z.object({ signInId: IdSchema, code: z.string().trim().min(1).max(4096) }).strict(),
    Void,
  ),
  /** Stops a running sign-in. Emits `signIn.changed` with `cancelled`. */
  'connections.signIn.cancel': call(z.object({ signInId: IdSchema }).strict(), Void),

  // --- Bots ------------------------------------------------------------------------------------

  /** Bots in the person's order (`position`, then oldest first). Archived bots only when asked. */
  'bots.list': call(z.object({ includeArchived: z.boolean() }).strict(), z.array(BotSchema)),
  /**
   * Stores the person's order of the team: `botIds` in the order to show them (usually every
   * active bot). Bots left out keep their order, after these. Rejects with `NOT_FOUND` for an
   * unknown bot and `VALIDATION` for a repeated one. Emits `bot.changed` for every bot whose
   * `position` changed; returns the active bots in the new order.
   */
  'bots.reorder': call(
    z.object({ botIds: z.array(IdSchema).min(1).max(1000) }).strict(),
    z.array(BotSchema),
  ),
  'bots.get': call(BotRef, BotSchema),
  /**
   * Creates a bot, placed after every other bot, and its computer (the computer starts in
   * `missing` and is prepared on first use). Emits `bot.changed` and `computer.changed`.
   */
  'bots.create': call(BotCreateInputSchema, BotSchema),
  /** Emits `bot.changed`. Changing the provider ends live agent sessions of the bot. */
  'bots.update': call(BotUpdateInputSchema, BotSchema),
  /** Hides the bot and stops its agents and computer. Emits `bot.changed`. */
  'bots.archive': call(BotRef, BotSchema),
  'bots.restore': call(BotRef, BotSchema),
  /**
   * Deletes the bot, its conversations and its computer. A local computer's folder is kept on
   * disk unless `eraseFiles`; a container computer's home volume is deleted only with
   * `eraseFiles`. Emits `bot.removed` and `computer.removed`.
   */
  'bots.delete': call(z.object({ botId: IdSchema, eraseFiles: z.boolean() }).strict(), Void),
  /** What every bot is doing now. */
  'bots.activity': call(Empty, z.array(BotActivitySchema)),
  /** The bot's memory file (`~/MEMORY.md` in its computer). Empty when it does not exist yet. */
  'bots.memory.read': call(BotRef, z.object({ text: z.string() })),
  'bots.memory.write': call(
    z.object({ botId: IdSchema, text: z.string().max(1_000_000) }).strict(),
    Void,
  ),

  /**
   * Names the chief of the team (`null`: nobody). The chief may create bots and give routines
   * to any bot. Emits `settings.changed`.
   */
  'bots.setChief': call(z.object({ botId: IdSchema.nullable() }).strict(), SettingsSchema),

  // --- Routines --------------------------------------------------------------------------------

  /** Routines of one bot (`null`: of every bot), oldest first. */
  'routines.list': call(z.object({ botId: IdSchema.nullable() }).strict(), z.array(RoutineSchema)),
  /** Emits `routine.changed`. */
  'routines.create': call(
    z
      .object({
        botId: IdSchema,
        name: RoutineNameSchema,
        prompt: RoutinePromptSchema,
        schedule: RoutineScheduleSchema,
        enabled: z.boolean(),
      })
      .strict(),
    RoutineSchema,
  ),
  /** Emits `routine.changed`. A new schedule, or switching it on again, counts from now. */
  'routines.update': call(
    z
      .object({
        routineId: IdSchema,
        patch: z
          .object({
            name: RoutineNameSchema,
            prompt: RoutinePromptSchema,
            schedule: RoutineScheduleSchema,
            enabled: z.boolean(),
          })
          .partial()
          .strict(),
      })
      .strict(),
    RoutineSchema,
  ),
  /** Emits `routine.removed`. Its conversation is kept. */
  'routines.delete': call(z.object({ routineId: IdSchema }).strict(), Void),
  /**
   * Runs the routine now, in its conversation. Rejects with `TURN_IN_PROGRESS` while a run is
   * under way. Emits `routine.changed`.
   */
  'routines.run': call(z.object({ routineId: IdSchema }).strict(), RoutineSchema),

  // --- Conversations ---------------------------------------------------------------------------

  /** A bot's conversations, most recently updated first. */
  'conversations.list': call(
    z.object({ botId: IdSchema, includeArchived: z.boolean() }).strict(),
    z.array(ConversationSchema),
  ),
  'conversations.get': call(ConversationRef, ConversationSchema),
  /** Emits `conversation.changed`. The agent session is created lazily on the first send. */
  'conversations.create': call(
    z.object({ botId: IdSchema, title: ConversationTitleSchema.nullable() }).strict(),
    ConversationSchema,
  ),
  'conversations.rename': call(
    z.object({ conversationId: IdSchema, title: ConversationTitleSchema }).strict(),
    ConversationSchema,
  ),
  /** Cancels a running turn first. Emits `conversation.changed`. */
  'conversations.archive': call(ConversationRef, ConversationSchema),
  'conversations.restore': call(ConversationRef, ConversationSchema),
  /** Cancels a running turn, then deletes. Emits `conversation.removed`. */
  'conversations.delete': call(ConversationRef, Void),
  /**
   * A page of the transcript in `seq` order. Without `beforeSeq`, the most recent `limit`
   * items. `hasMore` says whether older items exist.
   */
  'conversations.items': call(
    z
      .object({
        conversationId: IdSchema,
        beforeSeq: z.number().int().nonnegative().nullable(),
        limit: z.number().int().min(1).max(apiLimits.maxItemsPage),
      })
      .strict(),
    z.object({ items: z.array(ItemSchema), hasMore: z.boolean() }),
  ),
  /** Turns of a conversation, oldest first. */
  'conversations.turns': call(ConversationRef, z.array(TurnSchema)),
  /**
   * Sends a message. Creates a turn and the user message item, starts the agent (and the
   * computer) when needed, and returns at once; progress arrives as `turn.changed` and
   * `item.upsert`. Rejects with `TURN_IN_PROGRESS` when a turn is not finished.
   */
  'conversations.send': call(
    z
      .object({
        conversationId: IdSchema,
        text: z.string().trim().min(1).max(apiLimits.maxMessageChars),
      })
      .strict(),
    z.object({ turn: TurnSchema, item: UserMessageItemSchema }),
  ),
  /**
   * Asks the agent to stop the current turn. Pending approvals are withdrawn. If the agent has
   * not stopped after a bounded wait, its process is killed. The turn always ends in
   * `cancelled` (or `completed`/`failed` if it finished first). Rejects with
   * `NO_TURN_IN_PROGRESS` when nothing is running.
   */
  'conversations.cancel': call(ConversationRef, Void),

  // --- Approvals -------------------------------------------------------------------------------

  /** Pending approvals across all bots, oldest first. */
  'approvals.list': call(Empty, z.array(ApprovalSchema)),
  /**
   * Answers an approval with one of its options. Emits `item.upsert` (the approval item) and
   * `turn.changed`. Rejects with `APPROVAL_CLOSED` if it was already answered or withdrawn.
   */
  'approvals.respond': call(
    z.object({ approvalId: IdSchema, optionId: z.string().min(1).max(200) }).strict(),
    ApprovalSchema,
  ),

  // --- Computers -------------------------------------------------------------------------------

  /** The container engine Kozmo would use. Checks again on every call. */
  'computers.engine': call(Empty, EngineStatusSchema),
  'computers.list': call(Empty, z.array(ComputerSchema)),
  'computers.get': call(ComputerRef, ComputerSchema),
  /** Creates the computer if needed and starts it. Emits `computer.changed` per state. */
  'computers.start': call(ComputerRef, ComputerSchema),
  /** Stops agents running on it, then the computer. Emits `computer.changed`. */
  'computers.stop': call(ComputerRef, ComputerSchema),
  /**
   * Deletes and recreates the computer, keeping the bot's home. For a local computer this only
   * stops its processes.
   */
  'computers.reset': call(ComputerRef, ComputerSchema),
  /**
   * Deletes the computer and its home (the bot's files, installed tools and memory). For a local
   * computer, empties its folder only if Kozmo created it. Then recreates it empty.
   */
  'computers.erase': call(ComputerRef, ComputerSchema),
  /** Resource use, for the computer panel. Fields the kind cannot measure are `null`. */
  'computers.stats': call(ComputerRef, ComputerStatsSchema),
  /**
   * Shares a folder of this machine with the computer, picked with the system dialog by the core
   * itself. Returns `null` when the person cancels. Applies the next time the computer starts.
   */
  'computers.shareFolder': call(
    z
      .object({ computerId: IdSchema, name: SharedFolderNameSchema, readOnly: z.boolean() })
      .strict(),
    ComputerSchema.nullable(),
  ),
  'computers.unshareFolder': call(
    z.object({ computerId: IdSchema, name: SharedFolderNameSchema }).strict(),
    ComputerSchema,
  ),
  /**
   * Makes a folder that is already shared read-only, or lets the bot change its files. Applies
   * the next time the computer starts, like sharing. Rejects with `NOT_FOUND` when no folder is
   * shared under that name. Emits `computer.changed`.
   */
  'computers.setSharedFolderReadOnly': call(
    z
      .object({ computerId: IdSchema, name: SharedFolderNameSchema, readOnly: z.boolean() })
      .strict(),
    ComputerSchema,
  ),
  /** Entries of a folder, folders first, then by name. */
  'computers.files.list': call(ComputerFileRef, z.array(FileEntrySchema)),
  /** Reads up to `maxBytes` of a file. */
  'computers.files.read': call(
    z
      .object({
        computerId: IdSchema,
        path: ComputerPathSchema,
        maxBytes: z.number().int().min(1).max(apiLimits.maxFileReadBytes),
      })
      .strict(),
    FileContentSchema,
  ),
  /** Writes a whole text file, creating parent folders. */
  'computers.files.write': call(
    z
      .object({
        computerId: IdSchema,
        path: ComputerPathSchema,
        text: z.string().max(apiLimits.maxFileWriteBytes),
      })
      .strict(),
    Void,
  ),
  'computers.files.mkdir': call(ComputerFileRef, Void),
  'computers.files.rename': call(
    z.object({ computerId: IdSchema, path: ComputerPathSchema, newName: FileNameSchema }).strict(),
    Void,
  ),
  /** Deletes a file or a folder with its contents. */
  'computers.files.remove': call(ComputerFileRef, Void),
  /**
   * Copies files from this machine into a folder of the computer. The core shows the system file
   * picker; returns the computer paths written (empty when cancelled).
   */
  'computers.files.upload': call(
    z.object({ computerId: IdSchema, directory: ComputerPathSchema }).strict(),
    z.array(ComputerPathSchema),
  ),
  /**
   * Copies a file or folder from the computer to this machine. The core shows the system save
   * dialog; returns whether something was saved.
   */
  'computers.files.download': call(ComputerFileRef, z.object({ saved: z.boolean() })),
  /** The state of the computer's graphical screen. */
  'computers.desktop.status': call(ComputerRef, DesktopStatusSchema),
  /**
   * Turns the screen on: a desktop and a browser in the computer, which the person can watch
   * and control and where the bot's programs with windows show. Returns at once; installing
   * (the first time) and starting are reported as `desktop.changed`.
   */
  'computers.desktop.start': call(ComputerRef, DesktopStatusSchema),
  /** Turns the screen off. The programs on it end. */
  'computers.desktop.stop': call(ComputerRef, DesktopStatusSchema),
  /**
   * Opens a connection to a running screen. What it shows arrives as `desktop.data` (the RFB
   * protocol's bytes, in base64, in order); it ends with `desktop.closed`.
   */
  'computers.desktop.connect': call(ComputerRef, z.object({ connectionId: IdSchema })),
  /** Keys and pointer of the person, as the RFB protocol's bytes in base64. */
  'computers.desktop.send': call(
    z.object({ connectionId: IdSchema, data: z.string().max(apiLimits.maxDesktopInput) }).strict(),
    Void,
  ),
  'computers.desktop.disconnect': call(z.object({ connectionId: IdSchema }).strict(), Void),

  /**
   * Opens an interactive terminal on the computer, starting it when needed. Output arrives as
   * `terminal.data` in order; the end arrives once as `terminal.exit`.
   */
  'computers.openTerminal': call(
    z
      .object({
        computerId: IdSchema,
        cols: z.number().int().min(10).max(1000),
        rows: z.number().int().min(2).max(500),
      })
      .strict(),
    TerminalSessionSchema,
  ),
  'terminals.write': call(
    z.object({ terminalId: IdSchema, data: z.string().max(apiLimits.maxTerminalInput) }).strict(),
    Void,
  ),
  'terminals.resize': call(
    z
      .object({
        terminalId: IdSchema,
        cols: z.number().int().min(10).max(1000),
        rows: z.number().int().min(2).max(500),
      })
      .strict(),
    Void,
  ),
  /** Ends the terminal. Emits `terminal.exit` if it was still open. */
  'terminals.close': call(z.object({ terminalId: IdSchema }).strict(), Void),
} as const;

/**
 * Every event, with its payload schema.
 */
export const apiEvents = {
  /**
   * Transcript changes of one conversation. At most one per conversation per animation frame
   * (about 16 ms) while a turn streams. Within an event, changes are in `seq` order; across
   * events of one conversation, `seq` order is kept and each change is applied after the
   * previous ones. Everything in an event is already saved to disk.
   */
  'item.upsert': z.object({ conversationId: IdSchema, changes: z.array(ItemChangeSchema) }),
  /**
   * A turn was created or changed state, usage or error. Pending `item.upsert` changes of the
   * same conversation are always delivered first, so a finished turn's items are complete.
   */
  'turn.changed': z.object({ turn: TurnSchema }),
  /** A conversation was created or changed (title, session, archive, `updatedAt`). */
  'conversation.changed': z.object({ conversation: ConversationSchema }),
  'conversation.removed': z.object({ conversationId: IdSchema, botId: IdSchema }),
  /** A bot was created or changed. */
  'bot.changed': z.object({ bot: BotSchema }),
  'bot.removed': z.object({ botId: IdSchema }),
  'desktop.changed': z.object({ status: DesktopStatusSchema }),
  'desktop.data': z.object({ connectionId: IdSchema, data: z.string() }),
  'desktop.closed': z.object({ connectionId: IdSchema }),
  'routine.changed': z.object({ routine: RoutineSchema }),
  'routine.removed': z.object({ routineId: IdSchema }),
  /** A bot started working, started waiting for the person, or became idle. */
  'bot.activity': z.object({ activity: BotActivitySchema }),
  /** A computer was created or changed state, shared folders or error. */
  'computer.changed': z.object({ computer: ComputerSchema }),
  /**
   * Progress while a computer is prepared (first start, reset, erase, tools update). Several
   * per second at most; the final state arrives as `computer.changed`.
   */
  'computer.progress': z.object({ progress: ComputerProgressSchema }),
  /**
   * The container engine was found, went away or came back. Sent when Kozmo notices on its own
   * (it re-checks while container computers exist) and after `computers.engine`.
   */
  'engine.changed': z.object({ status: EngineStatusSchema }),
  'computer.removed': z.object({ computerId: IdSchema }),
  /** A connection changed state. Never carries a secret. */
  'connection.changed': z.object({ connection: ConnectionSchema }),
  /** Output of a sign-in session, in order. */
  'signIn.output': z.object({ signInId: IdSchema, data: z.string() }),
  /** A sign-in session ended (or changed state). */
  'signIn.changed': z.object({ session: SignInSessionSchema }),
  /** Output of a terminal, in order. */
  'terminal.data': z.object({ terminalId: IdSchema, data: z.string() }),
  /** A terminal ended. Sent once, after its last `terminal.data`. */
  'terminal.exit': z.object({ terminalId: IdSchema, exitCode: z.number().int().nullable() }),
  'settings.changed': z.object({ settings: SettingsSchema }),
  'firstRun.changed': z.object({ state: FirstRunStateSchema }),
  'window.changed': z.object({ state: WindowStateSchema }),
} as const;

export type ApiCalls = typeof apiCalls;
export type ApiEvents = typeof apiEvents;
export type CallName = keyof ApiCalls;
export type EventName = keyof ApiEvents;

/** Input type of a call, as the caller writes it. */
export type CallInput<C extends CallName> = z.input<ApiCalls[C]['input']>;
/** Input type of a call after validation, as the handler receives it. */
export type CallParsedInput<C extends CallName> = z.output<ApiCalls[C]['input']>;
export type CallOutput<C extends CallName> = z.output<ApiCalls[C]['output']>;
export type EventPayload<E extends EventName> = z.output<ApiEvents[E]>;

export const callNames = Object.keys(apiCalls) as CallName[];
export const eventNames = Object.keys(apiEvents) as EventName[];

export function isCallName(value: unknown): value is CallName {
  return typeof value === 'string' && Object.hasOwn(apiCalls, value);
}
export function isEventName(value: unknown): value is EventName {
  return typeof value === 'string' && Object.hasOwn(apiEvents, value);
}

export type Unsubscribe = () => void;

/**
 * The API as the interface sees it (`window.kozmo`, or the mock in the browser).
 */
export interface KozmoApi {
  invoke<C extends CallName>(name: C, input: CallInput<C>): Promise<CallOutput<C>>;
  on<E extends EventName>(name: E, listener: (payload: EventPayload<E>) => void): Unsubscribe;
}
