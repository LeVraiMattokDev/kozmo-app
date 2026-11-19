import type { ProviderManifest } from '../../shared/model';

/**
 * The scripted agent in `tests/fake-agent/`. Development builds and tests only. It runs with
 * Electron's own Node on a local computer; in a container computer Kozmo copies it into the
 * computer and runs it with the tools volume's Node.js.
 */
export const fakeProvider: ProviderManifest = {
  id: 'fake',
  name: 'Fake agent',
  description:
    'A scripted agent for development and tests. Start a message with "tools", "plan", "permission", "stream" and so on.',
  homepage: null,
  agentPackage: null,
  developmentOnly: true,
  computerKinds: ['local', 'container'],
  install: [],
  start: { command: '${node}', args: ['${fakeAgent}'], env: { ELECTRON_RUN_AS_NODE: '1' } },
  signIn: [{ method: 'local-login', check: null }],
  models: [
    { id: 'fake-small', label: 'Fake Small', description: 'The default.' },
    { id: 'fake-large', label: 'Fake Large', description: null },
  ],
  defaultModel: 'fake-small',
  modelSelection: { kind: 'session-config' },
  instructions: { kind: 'system-prompt' },
  runtimes: null,
  worksWithoutSignIn: true,
  acpApiKeyAuthentication: false,
  notSignedInHint: 'The fake agent needs no sign-in.',
};
