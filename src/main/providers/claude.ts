import type { ProviderManifest } from '../../shared/model';
import { command } from './common';

const autonomy = [
  { level: 'ask', sessionMode: 'default', env: {} },
  { level: 'auto-edit', sessionMode: 'acceptEdits', env: {} },
  { level: 'full', sessionMode: 'bypassPermissions', env: {} },
] as const;

/**
 * Claude Code through the ACP adapter `claude-agent-acp`, which bundles the Claude Code binary
 * (also the `claude` CLI used to sign in). Verified in docs/providers.md.
 */
export const claudeProvider: ProviderManifest = {
  id: 'claude',
  name: 'Claude Code',
  description:
    'Anthropic’s coding agent. Works with a Claude subscription or an Anthropic API key.',
  homepage: 'https://www.anthropic.com/claude-code',
  agentPackage: {
    name: '@agentclientprotocol/claude-agent-acp',
    verifiedVersion: '0.109.0 (Claude Code 2.1.328)',
  },
  developmentOnly: false,
  computerKinds: ['container', 'local'],
  install: [],
  start: command('claude-agent-acp'),
  signIn: [
    {
      method: 'subscription',
      command: command('claude', ['setup-token']),
      check: command('claude', ['auth', 'status', '--json']),
      tokenOutput: 'stdout-token',
      delivery: { kind: 'env', variable: 'CLAUDE_CODE_OAUTH_TOKEN' },
      label: 'Claude subscription',
      instructions:
        'Sign in to Claude in your browser and approve. Claude then shows a code: paste it here. Kozmo keeps the resulting sign-in on this machine and gives it only to Claude Code.',
      unlocks: 'Claude Pro, Max, Team and Enterprise',
      completion: 'token-in-output',
      tokenPattern: 'sk-ant-oat01-[A-Za-z0-9_-]{40,}',
      guide: 'paste-code',
      failurePattern: 'OAuth error: ([^\\n]{1,300})',
      autoAnswers: [],
    },
    {
      method: 'api-key',
      label: 'Anthropic API key',
      helpUrl: 'https://console.anthropic.com/settings/keys',
      delivery: { kind: 'env', variable: 'ANTHROPIC_API_KEY' },
      routing: [],
    },
    { method: 'local-login', check: command('claude', ['auth', 'status', '--json']) },
  ],
  models: [
    { id: 'default', label: 'Default', description: 'Claude Code’s recommended model.' },
    { id: 'opus', label: 'Opus', description: null },
    { id: 'fable', label: 'Fable', description: null },
    { id: 'sonnet', label: 'Sonnet', description: null },
    { id: 'haiku', label: 'Haiku', description: null },
  ],
  defaultModel: null,
  modelSelection: { kind: 'session-config' },
  instructions: { kind: 'system-prompt' },
  runtimes: {
    container: {
      start: command('claude-agent-acp'),
      env: {
        // The install is on a read-only volume.
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        // The bot is root in its computer: without this, bypassPermissions is refused.
        IS_SANDBOX: '1',
      },
      autonomy: [...autonomy],
      instructions: { kind: 'system-prompt' },
      programs: [],
      installHint: null,
    },
    local: {
      start: command('claude-agent-acp'),
      env: {},
      autonomy: [...autonomy],
      instructions: { kind: 'system-prompt' },
      programs: ['claude-agent-acp'],
      installHint:
        'Install Claude Code’s ACP adapter: npm install -g @agentclientprotocol/claude-agent-acp',
    },
  },
  worksWithoutSignIn: false,
  acpApiKeyAuthentication: false,
  notSignedInHint:
    'Connect Claude Code in Connections with your Claude subscription or an Anthropic API key.',
};
