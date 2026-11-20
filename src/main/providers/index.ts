import { KozmoError } from '../../shared/errors';
import {
  ProviderManifestSchema,
  type Autonomy,
  type AutonomySetup,
  type Bot,
  type ComputerKind,
  type ConnectionMethodInfo,
  type InstructionsDelivery,
  type ProviderInfo,
  type ProviderManifest,
  type ProviderRuntime,
  type SignInSpec,
} from '../../shared/model';
import { claudeProvider } from './claude';
import { codexProvider } from './codex';
import { customProvider } from './custom';
import { fakeProvider } from './fake';
import { geminiProvider } from './gemini';
import { opencodeProvider } from './opencode';
import { piProvider } from './pi';

/**
 * Every provider manifest, in display order. Adding a provider means adding a manifest here;
 * nothing else in the core changes. Everything that differs between agents lives in the
 * manifests; the rest of the core reads it through the helpers below.
 */
export const allProviders: readonly ProviderManifest[] = [
  claudeProvider,
  codexProvider,
  opencodeProvider,
  piProvider,
  geminiProvider,
  customProvider,
  fakeProvider,
].map((m) => ProviderManifestSchema.parse(m));

export interface ProviderRegistryOptions {
  /** Offer development-only providers (the fake agent). */
  includeDevelopment: boolean;
  /** Finds a program on this machine's PATH (local computers); `null` when absent. */
  findProgram?: (name: string) => string | null;
}

const allLevels: readonly Autonomy[] = ['ask', 'auto-edit', 'full'];

/** How the agent runs on a kind of computer, or `null` when it cannot run there. */
export function runtimeFor(manifest: ProviderManifest, kind: ComputerKind): ProviderRuntime | null {
  if (!manifest.computerKinds.includes(kind)) return null;
  if (manifest.runtimes) return manifest.runtimes[kind];
  return {
    start: manifest.start ?? { command: '', args: [], env: {} },
    env: {},
    autonomy: allLevels.map((level) => ({ level, sessionMode: null, env: {} })),
    instructions: manifest.instructions,
    programs: [],
    installHint: null,
  };
}

export function supportedAutonomy(manifest: ProviderManifest, kind: ComputerKind): Autonomy[] {
  return runtimeFor(manifest, kind)?.autonomy.map((a) => a.level) ?? [];
}

/** The setup of one autonomy level; rejects a level the agent cannot honour on this computer. */
export function autonomySetup(
  manifest: ProviderManifest,
  kind: ComputerKind,
  level: Autonomy,
): AutonomySetup {
  const setup = runtimeFor(manifest, kind)?.autonomy.find((a) => a.level === level);
  if (!setup) {
    const supported = supportedAutonomy(manifest, kind);
    throw new KozmoError(
      'VALIDATION',
      supported.length === 1 && supported[0] === 'full'
        ? `${manifest.name} can only work with full autonomy${kind === 'container' ? ' in a container computer' : ''}.`
        : `${manifest.name} cannot use this autonomy level here.`,
    );
  }
  return setup;
}

/** The autonomy a new bot gets when none was chosen: the kind's default when supported. */
export function defaultAutonomy(manifest: ProviderManifest, kind: ComputerKind): Autonomy {
  const supported = supportedAutonomy(manifest, kind);
  const preferred: Autonomy = kind === 'container' ? 'full' : 'ask';
  if (supported.includes(preferred)) return preferred;
  return supported[0] ?? preferred;
}

export function instructionsFor(
  manifest: ProviderManifest,
  kind: ComputerKind,
): InstructionsDelivery {
  return runtimeFor(manifest, kind)?.instructions ?? manifest.instructions;
}

export function signInSpec<M extends SignInSpec['method']>(
  manifest: ProviderManifest,
  method: M,
): Extract<SignInSpec, { method: M }> | null {
  const spec = manifest.signIn.find((s) => s.method === method);
  return (spec as Extract<SignInSpec, { method: M }> | undefined) ?? null;
}

function connectionMethods(manifest: ProviderManifest): ConnectionMethodInfo[] {
  const methods: ConnectionMethodInfo[] = [];
  for (const spec of manifest.signIn) {
    if (spec.method === 'subscription') {
      methods.push({
        method: 'subscription',
        label: spec.label,
        instructions: spec.instructions,
        unlocks: spec.unlocks,
        // A token in the environment works anywhere; credential files live in Kozmo's volumes.
        computerKinds: spec.delivery.kind === 'env' ? [...manifest.computerKinds] : ['container'],
        acceptsPastedToken: spec.delivery.kind === 'env' && spec.tokenPattern !== null,
        guide: spec.guide,
      });
    } else if (spec.method === 'api-key') {
      methods.push({
        method: 'api-key',
        label: spec.label,
        instructions: spec.helpUrl
          ? `Create a key at ${spec.helpUrl} and paste it here.`
          : 'Paste the key here.',
        unlocks: null,
        computerKinds: [...manifest.computerKinds],
        acceptsPastedToken: false,
        guide: null,
      });
    } else if (
      manifest.computerKinds.includes('local') &&
      manifest.start !== null &&
      manifest.id !== 'fake'
    ) {
      methods.push({
        method: 'local-login',
        label: 'Already signed in on this machine',
        instructions: `Kozmo uses the sign-in of ${manifest.name} on this machine, for bots with a local computer.`,
        unlocks: null,
        computerKinds: ['local'],
        acceptsPastedToken: false,
        guide: null,
      });
    }
  }
  return methods;
}

export class ProviderRegistry {
  readonly #providers: readonly ProviderManifest[];
  readonly #findProgram: (name: string) => string | null;

  constructor(
    options: ProviderRegistryOptions,
    providers: readonly ProviderManifest[] = allProviders,
  ) {
    this.#providers = providers.filter((p) => options.includeDevelopment || !p.developmentOnly);
    this.#findProgram = options.findProgram ?? (() => null);
  }

  list(): readonly ProviderManifest[] {
    return this.#providers;
  }

  get(id: string): ProviderManifest {
    const provider = this.#providers.find((p) => p.id === id);
    if (!provider) throw new KozmoError('NOT_FOUND', 'This provider is not available.');
    return provider;
  }

  /** Whether the programs a local computer needs are on this machine. */
  localSetup(manifest: ProviderManifest): ProviderInfo['local'] {
    const local = manifest.runtimes?.local;
    if (!local || local.programs.length === 0) return null;
    const found = local.programs.every((p) => this.#findProgram(p) !== null);
    return { found, programs: [...local.programs], installHint: found ? null : local.installHint };
  }

  info(manifest: ProviderManifest): ProviderInfo {
    const apiKey = signInSpec(manifest, 'api-key');
    return {
      id: manifest.id,
      name: manifest.name,
      description: manifest.description,
      homepage: manifest.homepage,
      computerKinds: [...manifest.computerKinds],
      signInMethods: manifest.signIn.map((s) => s.method),
      apiKeyLabel: apiKey?.label ?? null,
      apiKeyHelpUrl: apiKey?.helpUrl ?? null,
      models: manifest.models.map((m) => ({ ...m })),
      defaultModel: manifest.defaultModel,
      needsAgentCommand: manifest.start === null,
      available: true,
      unavailableReason: null,
      autonomyLevels: {
        container: supportedAutonomy(manifest, 'container'),
        local: supportedAutonomy(manifest, 'local'),
      },
      connectionMethods: connectionMethods(manifest),
      local: this.localSetup(manifest),
      worksWithoutSignIn: manifest.worksWithoutSignIn,
      verifiedVersion: manifest.agentPackage?.verifiedVersion ?? null,
    };
  }

  /** Rejects a provider that cannot run on this kind of computer. */
  assertSupports(manifest: ProviderManifest, kind: ComputerKind): void {
    if (!manifest.computerKinds.includes(kind)) {
      throw new KozmoError(
        'PROVIDER_UNAVAILABLE',
        `${manifest.name} cannot run on a ${kind === 'local' ? 'local' : 'container'} computer.`,
      );
    }
  }

  /** On a local computer: rejects with what to install when the agent program is missing. */
  assertInstalledLocally(manifest: ProviderManifest): void {
    const setup = this.localSetup(manifest);
    if (setup && !setup.found) {
      throw new KozmoError(
        'PROVIDER_UNAVAILABLE',
        `${manifest.name} is not installed on this machine. ${setup.installHint ?? ''}`.trim(),
      );
    }
  }
}

export interface LaunchVariables {
  /** The Node runtime to use for Node-based agents. */
  node: string;
  /** Path of the fake agent script (development and tests), as the computer sees it. */
  fakeAgent: string;
  /** The bot's home as the agent sees it. */
  home: string;
  /** The provider's auth volume inside a container computer. */
  authDir: string;
}

export interface AgentLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** ACP session mode to set on every new and loaded session. */
  sessionMode: string | null;
}

export function substitute(value: string, variables: Readonly<Record<string, string>>): string {
  return value.replace(/\$\{(\w+)\}/g, (whole, name: string) => variables[name] ?? whole);
}

/**
 * Builds the command that starts a bot's agent in ACP mode on a kind of computer: the runtime's
 * command and environment, the autonomy level's environment and session mode, `${…}` variables
 * and the model selection. Secrets are added later by the connection layer.
 */
export function resolveAgentLaunch(
  manifest: ProviderManifest,
  bot: Pick<Bot, 'agentCommand' | 'model' | 'autonomy'>,
  kind: ComputerKind,
  variables: LaunchVariables,
): AgentLaunch {
  const runtime = runtimeFor(manifest, kind);
  if (!runtime) {
    throw new KozmoError(
      'PROVIDER_UNAVAILABLE',
      `${manifest.name} cannot run on this kind of computer.`,
    );
  }
  const base = manifest.start === null ? bot.agentCommand : runtime.start;
  if (!base) {
    throw new KozmoError('AGENT_START_FAILED', 'This bot has no command to start its agent.');
  }
  const setup = autonomySetup(manifest, kind, bot.autonomy);
  const model = bot.model ?? manifest.defaultModel ?? '';
  const vars: Record<string, string> = { ...variables, model };
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...runtime.env, ...setup.env, ...base.env }))
    env[k] = substitute(v, vars);
  const launch: AgentLaunch = {
    command: substitute(base.command, vars),
    args: base.args.map((a) => substitute(a, vars)),
    env,
    sessionMode: setup.sessionMode,
  };
  if (model) {
    if (manifest.modelSelection.kind === 'arg')
      launch.args.push(manifest.modelSelection.flag, model);
    if (manifest.modelSelection.kind === 'env')
      launch.env[manifest.modelSelection.variable] = model;
  }
  return launch;
}

/** The variable an API key goes into, from the key's prefix where the agent takes several kinds. */
export function apiKeyVariable(manifest: ProviderManifest, key: string): string | null {
  const spec = signInSpec(manifest, 'api-key');
  if (spec?.delivery.kind !== 'env') return null;
  return spec.routing.find((r) => key.startsWith(r.prefix))?.variable ?? spec.delivery.variable;
}
