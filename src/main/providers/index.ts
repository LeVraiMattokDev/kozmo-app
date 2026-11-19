import { KozmoError } from '../../shared/errors';
import {
  ProviderManifestSchema,
  type Bot,
  type ComputerKind,
  type ProviderInfo,
  type ProviderManifest,
} from '../../shared/model';
import { customProvider } from './custom';
import { fakeProvider } from './fake';

/**
 * Every provider manifest, in display order. Adding a provider means adding a manifest here;
 * nothing else in the core changes. Real providers (Claude Code, Codex, OpenCode, Pi, Gemini CLI)
 * are not in this build yet.
 */
export const allProviders: readonly ProviderManifest[] = [customProvider, fakeProvider].map((m) =>
  ProviderManifestSchema.parse(m),
);

export interface ProviderRegistryOptions {
  /** Offer development-only providers (the fake agent). */
  includeDevelopment: boolean;
}

export class ProviderRegistry {
  readonly #providers: readonly ProviderManifest[];

  constructor(
    options: ProviderRegistryOptions,
    providers: readonly ProviderManifest[] = allProviders,
  ) {
    this.#providers = providers.filter((p) => options.includeDevelopment || !p.developmentOnly);
  }

  list(): readonly ProviderManifest[] {
    return this.#providers;
  }

  get(id: string): ProviderManifest {
    const provider = this.#providers.find((p) => p.id === id);
    if (!provider) throw new KozmoError('NOT_FOUND', 'This provider is not available.');
    return provider;
  }

  info(manifest: ProviderManifest): ProviderInfo {
    const apiKey = manifest.signIn.find((s) => s.method === 'api-key');
    return {
      id: manifest.id,
      name: manifest.name,
      description: manifest.description,
      homepage: manifest.homepage,
      computerKinds: [...manifest.computerKinds],
      signInMethods: manifest.signIn.map((s) => s.method),
      apiKeyLabel: apiKey?.method === 'api-key' ? apiKey.label : null,
      apiKeyHelpUrl: apiKey?.method === 'api-key' ? apiKey.helpUrl : null,
      models: manifest.models.map((m) => ({ ...m })),
      defaultModel: manifest.defaultModel,
      needsAgentCommand: manifest.start === null,
      available: true,
      unavailableReason: null,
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
}

export interface LaunchVariables {
  /** The Node runtime to use for Node-based agents: Electron itself with ELECTRON_RUN_AS_NODE. */
  node: string;
  /** Path of the fake agent script (development and tests). */
  fakeAgent: string;
  /** The bot's home as the agent sees it. */
  home: string;
}

export interface AgentLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

function substitute(value: string, variables: Readonly<Record<string, string>>): string {
  return value.replace(/\$\{(\w+)\}/g, (whole, name: string) => variables[name] ?? whole);
}

/**
 * Builds the command that starts a bot's agent in ACP mode, resolving `${…}` variables and
 * applying the model selection. Secrets are added later by the connection layer.
 */
export function resolveAgentLaunch(
  manifest: ProviderManifest,
  bot: Pick<Bot, 'agentCommand' | 'model'>,
  variables: LaunchVariables,
): AgentLaunch {
  const base = manifest.start ?? bot.agentCommand;
  if (!base) {
    throw new KozmoError('AGENT_START_FAILED', 'This bot has no command to start its agent.');
  }
  const model = bot.model ?? manifest.defaultModel ?? '';
  const vars: Record<string, string> = { ...variables, model };
  const launch: AgentLaunch = {
    command: substitute(base.command, vars),
    args: base.args.map((a) => substitute(a, vars)),
    env: Object.fromEntries(Object.entries(base.env).map(([k, v]) => [k, substitute(v, vars)])),
  };
  if (model) {
    if (manifest.modelSelection.kind === 'arg')
      launch.args.push(manifest.modelSelection.flag, model);
    if (manifest.modelSelection.kind === 'env')
      launch.env[manifest.modelSelection.variable] = model;
  }
  return launch;
}
