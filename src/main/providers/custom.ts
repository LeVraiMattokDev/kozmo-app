import type { ProviderManifest } from '../../shared/model';

/**
 * Any program that speaks ACP over stdio. The bot supplies the command (`Bot.agentCommand`), and
 * the program is expected to be signed in already, so there is nothing to check.
 */
export const customProvider: ProviderManifest = {
  id: 'custom',
  name: 'Custom agent',
  description:
    'Any program that speaks the Agent Client Protocol. You give the command that starts it.',
  homepage: 'https://agentclientprotocol.com',
  agentPackage: null,
  developmentOnly: false,
  computerKinds: ['local', 'container'],
  install: [],
  start: null,
  signIn: [{ method: 'local-login', check: null }],
  models: [],
  defaultModel: null,
  modelSelection: { kind: 'session-config' },
  instructions: { kind: 'system-prompt' },
  runtimes: null,
  worksWithoutSignIn: true,
  acpApiKeyAuthentication: false,
  notSignedInHint: 'Sign the agent program in on its own, then try again.',
};
