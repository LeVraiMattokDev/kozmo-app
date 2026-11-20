import type { ProviderManifest } from '../../shared/model';
import { command } from './common';

const trust = { GEMINI_CLI_TRUST_WORKSPACE: 'true' };

/**
 * Gemini CLI in its native ACP mode. Its Google sign-in breaks the ACP stream, so it runs in a
 * sign-in terminal and the resulting credential file is copied into each bot. Verified in
 * docs/providers.md.
 */
export const geminiProvider: ProviderManifest = {
  id: 'gemini',
  name: 'Gemini CLI',
  description:
    'Google’s coding agent. Works with a Google account (Google AI Pro or Ultra) or a Gemini API key.',
  homepage: 'https://github.com/google-gemini/gemini-cli',
  agentPackage: { name: '@google/gemini-cli', verifiedVersion: '0.69.0' },
  developmentOnly: false,
  computerKinds: ['container', 'local'],
  install: [],
  start: command('gemini', ['--acp']),
  signIn: [
    {
      method: 'subscription',
      command: command(
        '/bin/sh',
        ['-c', 'mkdir -p "$HOME/work" && cd "$HOME/work" && exec gemini'],
        {
          NO_BROWSER: 'true',
          GEMINI_CLI_TRUST_WORKSPACE: 'true',
        },
      ),
      check: command('test', ['-s', '/root/.gemini/oauth_creds.json']),
      tokenOutput: 'auth-files',
      delivery: {
        kind: 'copied-file',
        file: '.gemini/oauth_creds.json',
        settings: {
          file: '.gemini/settings.json',
          merge: { security: { auth: { selectedType: 'oauth-personal' } } },
        },
      },
      label: 'Google account',
      instructions:
        'Sign in with your Google account in your browser and approve. Google then shows an authorization code: paste it here.',
      unlocks: 'Google AI Pro and Ultra, Gemini Code Assist',
      completion: 'file-appears',
      tokenPattern: null,
      guide: 'paste-code',
      // Its first question is how to authenticate; "Sign in with Google" is already selected.
      failurePattern: null,
      autoAnswers: [{ pattern: '1\\. Sign in with Google', input: '\r' }],
    },
    {
      method: 'api-key',
      label: 'Gemini API key',
      helpUrl: 'https://aistudio.google.com/apikey',
      delivery: { kind: 'env', variable: 'GEMINI_API_KEY' },
      routing: [],
    },
    { method: 'local-login', check: null },
  ],
  models: [
    { id: 'auto', label: 'Auto', description: 'Gemini CLI picks the model for each task.' },
    { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro (preview)', description: null },
    { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash (preview)', description: null },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', description: null },
  ],
  defaultModel: null,
  // Gemini offers models only through ACP's unstable `models` field; the model is chosen per process.
  modelSelection: { kind: 'env', variable: 'GEMINI_MODEL' },
  instructions: { kind: 'file', fileName: 'GEMINI.md' },
  runtimes: {
    container: {
      start: command('gemini', ['--acp']),
      env: { ...trust, NO_BROWSER: 'true' },
      autonomy: [
        { level: 'ask', sessionMode: 'default', env: {} },
        { level: 'auto-edit', sessionMode: 'autoEdit', env: {} },
        { level: 'full', sessionMode: 'yolo', env: {} },
      ],
      instructions: { kind: 'home-file', path: '.gemini/GEMINI.md' },
      programs: [],
      installHint: null,
    },
    local: {
      start: command('gemini', ['--acp']),
      env: {},
      autonomy: [
        { level: 'ask', sessionMode: 'default', env: {} },
        // Privileged modes are refused in a folder Gemini does not trust.
        { level: 'auto-edit', sessionMode: 'autoEdit', env: trust },
        { level: 'full', sessionMode: 'yolo', env: trust },
      ],
      instructions: { kind: 'file', fileName: 'GEMINI.md' },
      programs: ['gemini'],
      installHint: 'Install Gemini CLI: npm install -g @google/gemini-cli',
    },
  },
  worksWithoutSignIn: false,
  acpApiKeyAuthentication: false,
  notSignedInHint:
    'Connect Gemini CLI in Connections with your Google account or a Gemini API key.',
};
