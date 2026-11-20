import type { ProviderManifest } from '../../shared/model';
import { command, linkThen } from './common';

/** Asks which account to use, then runs Pi's own sign-in for it. */
const menu = [
  'echo "Which account do you want Pi to use?"',
  'echo "  1) Claude subscription"',
  'echo "  2) ChatGPT plan"',
  'echo "  3) GitHub Copilot"',
  'printf "Type 1, 2 or 3 and press Enter: "',
  'read -r choice',
  'case "$choice" in 1) p=anthropic ;; 2) p=openai-codex ;; 3) p=github-copilot ;; *) echo "Unknown choice."; exit 2 ;; esac',
  'pi auth login "$p" --no-browser',
].join('; ');

const keyRouting = [
  { prefix: 'sk-ant-', variable: 'ANTHROPIC_API_KEY' },
  { prefix: 'sk-or-', variable: 'OPENROUTER_API_KEY' },
  { prefix: 'sk-', variable: 'OPENAI_API_KEY' },
  { prefix: 'AIza', variable: 'GEMINI_API_KEY' },
];

/**
 * Pi through the community ACP adapter `pi-acp`. Pi has no permission system: a Pi bot always
 * works with full autonomy. Verified in docs/providers.md.
 */
export const piProvider: ProviderManifest = {
  id: 'pi',
  name: 'Pi',
  description:
    'A minimal coding agent for many model providers, including a Claude subscription. Always works with full autonomy.',
  homepage: 'https://github.com/earendil-works/pi',
  agentPackage: { name: 'pi-acp', verifiedVersion: '0.0.34 (Pi 1.5.2)' },
  developmentOnly: false,
  computerKinds: ['container', 'local'],
  install: [],
  start: command('pi-acp'),
  signIn: [
    {
      method: 'subscription',
      command: linkThen('.pi/agent/auth.json', `/bin/sh -c '${menu}'`),
      check: command('test', ['-s', '${authDir}/auth.json']),
      tokenOutput: 'auth-files',
      delivery: { kind: 'shared-file', file: '.pi/agent/auth.json' },
      label: 'Claude subscription, ChatGPT plan or GitHub Copilot',
      instructions:
        'Choose an account, open the link it shows, sign in, then paste the code or enter it on the page.',
      unlocks: 'Claude Pro and Max, ChatGPT Plus and Pro, GitHub Copilot',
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
  models: [],
  defaultModel: null,
  modelSelection: { kind: 'session-config' },
  instructions: { kind: 'file', fileName: 'AGENTS.md' },
  runtimes: {
    container: {
      start: command('pi-acp'),
      env: {},
      autonomy: [{ level: 'full', sessionMode: null, env: {} }],
      instructions: { kind: 'home-file', path: '.pi/agent/APPEND_SYSTEM.md' },
      programs: [],
      installHint: null,
    },
    local: {
      start: command('pi-acp'),
      env: {},
      autonomy: [{ level: 'full', sessionMode: null, env: {} }],
      instructions: { kind: 'file', fileName: 'AGENTS.md' },
      programs: ['pi-acp', 'pi'],
      installHint:
        'Install Pi and its ACP adapter: npm install -g @earendil-works/pi-coding-agent pi-acp',
    },
  },
  worksWithoutSignIn: false,
  acpApiKeyAuthentication: false,
  notSignedInHint: 'Connect Pi in Connections with a subscription or an API key.',
};
