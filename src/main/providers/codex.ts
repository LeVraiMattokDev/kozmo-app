import type { ProviderManifest } from '../../shared/model';
import { command, linkThen } from './common';

/**
 * Codex through the ACP adapter `codex-acp`. Codex's own command sandbox (bubblewrap) cannot
 * start inside a bot computer, so a Codex bot in a container only runs with full autonomy (the
 * container is the sandbox). Verified in docs/providers.md.
 */
export const codexProvider: ProviderManifest = {
  id: 'codex',
  name: 'Codex',
  description: 'OpenAI’s coding agent. Works with a ChatGPT plan or an OpenAI API key.',
  homepage: 'https://developers.openai.com/codex',
  agentPackage: {
    name: '@agentclientprotocol/codex-acp',
    verifiedVersion: '2.8.0 (Codex 0.170.0)',
  },
  developmentOnly: false,
  computerKinds: ['container', 'local'],
  install: [],
  start: command('codex-acp'),
  signIn: [
    {
      method: 'subscription',
      command: linkThen('.codex/auth.json', 'codex login --device-auth'),
      check: command('test', ['-s', '${authDir}/auth.json']),
      tokenOutput: 'auth-files',
      delivery: { kind: 'shared-file', file: '.codex/auth.json' },
      label: 'ChatGPT plan',
      instructions:
        'Sign in to ChatGPT in your browser and type the code shown here. If ChatGPT refuses the code, allow device code sign-in in its security settings (or ask your workspace admin).',
      unlocks: 'ChatGPT Plus, Pro, Business, Edu and Enterprise',
      completion: 'exit-and-file',
      tokenPattern: null,
      guide: 'device-code',
      failurePattern: null,
      autoAnswers: [],
    },
    {
      method: 'api-key',
      label: 'OpenAI API key',
      helpUrl: 'https://platform.openai.com/api-keys',
      delivery: { kind: 'env', variable: 'OPENAI_API_KEY' },
      routing: [],
    },
    { method: 'local-login', check: command('codex', ['login', 'status']) },
  ],
  models: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', description: null },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', description: null },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', description: null },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna', description: null },
    { id: 'gpt-5.5', label: 'GPT-5.5', description: null },
  ],
  defaultModel: null,
  modelSelection: { kind: 'session-config' },
  instructions: { kind: 'system-prompt' },
  runtimes: {
    container: {
      start: command('codex-acp'),
      env: {},
      autonomy: [{ level: 'full', sessionMode: 'agent-full-access', env: {} }],
      instructions: { kind: 'system-prompt' },
      programs: [],
      installHint: null,
    },
    local: {
      start: command('codex-acp'),
      env: {},
      autonomy: [
        { level: 'ask', sessionMode: 'read-only', env: {} },
        { level: 'auto-edit', sessionMode: 'agent', env: {} },
        { level: 'full', sessionMode: 'agent-full-access', env: {} },
      ],
      instructions: { kind: 'system-prompt' },
      programs: ['codex-acp'],
      installHint: 'Install Codex’s ACP adapter: npm install -g @agentclientprotocol/codex-acp',
    },
  },
  worksWithoutSignIn: false,
  acpApiKeyAuthentication: true,
  notSignedInHint: 'Connect Codex in Connections with your ChatGPT plan or an OpenAI API key.',
};
