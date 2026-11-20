import type { AutonomySetup, ProviderManifest } from '../../shared/model';
import { command, linkThen } from './common';

/** OpenCode's permissions are configuration, passed per process. */
function permissions(edit: 'ask' | 'allow', bash: 'ask' | 'allow'): string {
  return JSON.stringify({ edit, bash, webfetch: bash, external_directory: bash });
}

const autonomy: AutonomySetup[] = [
  { level: 'ask', sessionMode: null, env: { OPENCODE_PERMISSION: permissions('ask', 'ask') } },
  {
    level: 'auto-edit',
    sessionMode: null,
    env: { OPENCODE_PERMISSION: permissions('allow', 'ask') },
  },
  { level: 'full', sessionMode: null, env: { OPENCODE_PERMISSION: permissions('allow', 'allow') } },
];

const keyRouting = [
  { prefix: 'sk-ant-', variable: 'ANTHROPIC_API_KEY' },
  { prefix: 'sk-or-', variable: 'OPENROUTER_API_KEY' },
  { prefix: 'sk-', variable: 'OPENAI_API_KEY' },
  { prefix: 'AIza', variable: 'GEMINI_API_KEY' },
];

/**
 * OpenCode in its native ACP mode. It answers without any sign-in through OpenCode's free models.
 * It has no Claude subscription sign-in (Anthropic is API key only). Verified in docs/providers.md.
 */
export const opencodeProvider: ProviderManifest = {
  id: 'opencode',
  name: 'OpenCode',
  description:
    'An open-source coding agent for many model providers. Free models work without an account.',
  homepage: 'https://opencode.ai',
  agentPackage: { name: 'opencode-ai', verifiedVersion: '1.19.6' },
  developmentOnly: false,
  computerKinds: ['container', 'local'],
  install: [],
  start: command('opencode', ['acp']),
  signIn: [
    {
      method: 'subscription',
      command: linkThen('.local/share/opencode/auth.json', 'opencode auth login'),
      check: command('test', ['-s', '${authDir}/auth.json']),
      tokenOutput: 'auth-files',
      delivery: { kind: 'shared-file', file: '.local/share/opencode/auth.json' },
      label: 'ChatGPT, GitHub Copilot or OpenCode Zen',
      instructions:
        'Pick a provider with the arrow keys, then follow the steps: for ChatGPT choose the headless option, open the link and enter the code.',
      unlocks: 'ChatGPT Plus and Pro, GitHub Copilot, OpenCode Zen (not a Claude subscription)',
      completion: 'exit-and-file',
      tokenPattern: null,
      guide: 'terminal',
      failurePattern: null,
      autoAnswers: [],
    },
    {
      method: 'api-key',
      label: 'Anthropic, OpenAI, OpenRouter or Gemini API key',
      helpUrl: null,
      delivery: { kind: 'env', variable: 'ANTHROPIC_API_KEY' },
      routing: keyRouting,
    },
    { method: 'local-login', check: null },
  ],
  models: [
    {
      id: 'opencode/big-pickle',
      label: 'Big Pickle (free)',
      description: 'OpenCode’s free model.',
    },
  ],
  defaultModel: null,
  modelSelection: { kind: 'session-config' },
  instructions: { kind: 'file', fileName: 'AGENTS.md' },
  runtimes: {
    container: {
      start: command('opencode', ['acp']),
      env: {
        OPENCODE_DISABLE_AUTOUPDATE: 'true',
        // Its first start installs a plugin with npm; keep npm's cache out of the bot's home.
        npm_config_cache: '/tmp/kozmo-npm-cache',
      },
      autonomy,
      instructions: { kind: 'home-file', path: '.config/opencode/AGENTS.md' },
      programs: [],
      installHint: null,
    },
    local: {
      start: command('opencode', ['acp']),
      env: {},
      autonomy,
      instructions: { kind: 'file', fileName: 'AGENTS.md' },
      programs: ['opencode'],
      installHint: 'Install OpenCode: npm install -g opencode-ai',
    },
  },
  worksWithoutSignIn: true,
  acpApiKeyAuthentication: false,
  notSignedInHint: 'Connect OpenCode in Connections, or choose one of its free models.',
};
