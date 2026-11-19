/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- asymmetric matchers are typed any */
import { describe, expect, it } from 'vitest';
import { ProviderManifestSchema } from '../../../src/shared/model';
import { explainAgentFailure, modelsFromSessionResult } from '../../../src/main/agents/manager';
import {
  ProviderRegistry,
  allProviders,
  apiKeyVariable,
  autonomySetup,
  defaultAutonomy,
  instructionsFor,
  resolveAgentLaunch,
  supportedAutonomy,
} from '../../../src/main/providers';
import * as acp from '@agentclientprotocol/sdk';
import { KozmoError } from '../../../src/shared/errors';

const vars = { node: '/n', fakeAgent: '/f', home: '/root', authDir: '/opt/kozmo-auth/x' };
const get = (id: string) => {
  const manifest = allProviders.find((p) => p.id === id);
  if (!manifest) throw new Error(id);
  return manifest;
};

describe('provider manifests', () => {
  it('are valid, and list the five agents plus the custom one in order', () => {
    for (const m of allProviders)
      expect(ProviderManifestSchema.safeParse(m).success, m.id).toBe(true);
    expect(allProviders.map((m) => m.id)).toEqual([
      'claude',
      'codex',
      'opencode',
      'pi',
      'gemini',
      'custom',
      'fake',
    ]);
    for (const id of ['claude', 'codex', 'opencode', 'pi', 'gemini']) {
      expect(get(id).agentPackage?.verifiedVersion, id).toBeTruthy();
      expect(get(id).runtimes?.container, id).not.toBeNull();
    }
  });

  it('offer only the autonomy each agent can honour', () => {
    expect(supportedAutonomy(get('codex'), 'container')).toEqual(['full']);
    expect(supportedAutonomy(get('codex'), 'local')).toEqual(['ask', 'auto-edit', 'full']);
    expect(supportedAutonomy(get('pi'), 'container')).toEqual(['full']);
    expect(supportedAutonomy(get('pi'), 'local')).toEqual(['full']);
    expect(defaultAutonomy(get('pi'), 'local')).toBe('full');
    expect(defaultAutonomy(get('claude'), 'local')).toBe('ask');
    expect(() => autonomySetup(get('codex'), 'container', 'ask')).toThrow(KozmoError);
    expect(() => autonomySetup(get('codex'), 'container', 'ask')).toThrow(
      /only work with full autonomy in a container/,
    );
  });

  it('start each agent with the environment and session mode its autonomy needs', () => {
    const claude = resolveAgentLaunch(
      get('claude'),
      { agentCommand: null, model: 'opus', autonomy: 'full' },
      'container',
      vars,
    );
    expect(claude).toMatchObject({ command: 'claude-agent-acp', sessionMode: 'bypassPermissions' });
    expect(claude.env['IS_SANDBOX']).toBe('1');
    const local = resolveAgentLaunch(
      get('claude'),
      { agentCommand: null, model: null, autonomy: 'ask' },
      'local',
      vars,
    );
    expect(local.env['IS_SANDBOX']).toBeUndefined();
    expect(local.sessionMode).toBe('default');
    const gemini = resolveAgentLaunch(
      get('gemini'),
      { agentCommand: null, model: 'gemini-2.5-pro', autonomy: 'full' },
      'container',
      vars,
    );
    expect(gemini).toMatchObject({ command: 'gemini', args: ['--acp'], sessionMode: 'yolo' });
    expect(gemini.env).toMatchObject({
      GEMINI_CLI_TRUST_WORKSPACE: 'true',
      GEMINI_MODEL: 'gemini-2.5-pro',
    });
    const geminiAsk = resolveAgentLaunch(
      get('gemini'),
      { agentCommand: null, model: null, autonomy: 'ask' },
      'local',
      vars,
    );
    expect(geminiAsk.env['GEMINI_CLI_TRUST_WORKSPACE']).toBeUndefined();
    const opencode = resolveAgentLaunch(
      get('opencode'),
      { agentCommand: null, model: null, autonomy: 'auto-edit' },
      'container',
      vars,
    );
    expect(JSON.parse(opencode.env['OPENCODE_PERMISSION'] ?? '{}')).toMatchObject({
      edit: 'allow',
      bash: 'ask',
    });
    expect(opencode.sessionMode).toBeNull();
    const codex = resolveAgentLaunch(
      get('codex'),
      { agentCommand: null, model: null, autonomy: 'full' },
      'container',
      vars,
    );
    expect(codex.sessionMode).toBe('agent-full-access');
  });

  it('deliver the brief where each agent reads it', () => {
    expect(instructionsFor(get('claude'), 'container')).toEqual({ kind: 'system-prompt' });
    expect(instructionsFor(get('opencode'), 'container')).toEqual({
      kind: 'home-file',
      path: '.config/opencode/AGENTS.md',
    });
    expect(instructionsFor(get('opencode'), 'local')).toEqual({
      kind: 'file',
      fileName: 'AGENTS.md',
    });
    expect(instructionsFor(get('pi'), 'container')).toEqual({
      kind: 'home-file',
      path: '.pi/agent/APPEND_SYSTEM.md',
    });
    expect(instructionsFor(get('gemini'), 'container')).toEqual({
      kind: 'home-file',
      path: '.gemini/GEMINI.md',
    });
  });

  it('choose the API key variable from the key itself where an agent takes several', () => {
    expect(apiKeyVariable(get('opencode'), 'sk-ant-api03-x')).toBe('ANTHROPIC_API_KEY');
    expect(apiKeyVariable(get('opencode'), 'sk-or-v1-x')).toBe('OPENROUTER_API_KEY');
    expect(apiKeyVariable(get('pi'), 'sk-proj-x')).toBe('OPENAI_API_KEY');
    expect(apiKeyVariable(get('pi'), 'AIzaSy')).toBe('GEMINI_API_KEY');
    expect(apiKeyVariable(get('codex'), 'anything')).toBe('OPENAI_API_KEY');
    expect(apiKeyVariable(get('custom'), 'x')).toBeNull();
  });

  it('describe connection methods and local installation for the interface', () => {
    const registry = new ProviderRegistry({
      includeDevelopment: false,
      findProgram: (name) => (name === 'opencode' ? '/usr/bin/opencode' : null),
    });
    expect(registry.list().map((m) => m.id)).not.toContain('fake');
    const codex = registry.info(get('codex'));
    expect(codex.autonomyLevels).toEqual({
      container: ['full'],
      local: ['ask', 'auto-edit', 'full'],
    });
    expect(codex.connectionMethods.map((m) => `${m.method}:${m.computerKinds.join('+')}`)).toEqual([
      'subscription:container',
      'api-key:container+local',
      'local-login:local',
    ]);
    expect(codex.local).toEqual({
      found: false,
      programs: ['codex-acp'],
      installHint: expect.stringContaining('npm install -g') as unknown as string,
    });
    expect(registry.info(get('opencode')).local).toMatchObject({ found: true, installHint: null });
    expect(registry.info(get('opencode')).worksWithoutSignIn).toBe(true);
    expect(registry.info(get('claude')).connectionMethods[0]).toMatchObject({
      method: 'subscription',
      computerKinds: ['container', 'local'],
      acceptsPastedToken: true,
    });
    // Only a token-based subscription can be pasted; credential files cannot.
    for (const id of ['codex', 'opencode', 'pi', 'gemini'])
      expect(registry.info(get(id)).connectionMethods.some((m) => m.acceptsPastedToken)).toBe(
        false,
      );
    expect(() => registry.assertInstalledLocally(get('codex'))).toThrow(
      /not installed on this machine/,
    );
  });
});

describe('agent failures', () => {
  const manifest = { name: 'Codex', notSignedInHint: 'Connect Codex in Connections.' };
  it('become plain errors that say what fixes them', () => {
    expect(
      explainAgentFailure(
        new acp.RequestError(-32000, 'Authentication required'),
        manifest,
        'AGENT_ERROR',
      ),
    ).toEqual({
      code: 'NOT_SIGNED_IN',
      message: 'Connect Codex in Connections.',
    });
    expect(
      explainAgentFailure(
        new acp.RequestError(
          -32603,
          'Internal error',
          '401 Unauthorized: Incorrect API key provided',
        ),
        manifest,
        'AGENT_ERROR',
      ).code,
    ).toBe('NOT_SIGNED_IN');
    expect(
      explainAgentFailure(
        new acp.RequestError(
          -32602,
          'Invalid params: Mode bypassPermissions is not available in this session',
        ),
        manifest,
        'AGENT_START_FAILED',
      ).message,
    ).toMatch(/refused full autonomy/);
    expect(
      explainAgentFailure(
        new acp.RequestError(
          -32603,
          'Cannot enable privileged approval modes in an untrusted folder.',
        ),
        manifest,
        'AGENT_START_FAILED',
      ).message,
    ).toMatch(/does not trust/);
    expect(
      explainAgentFailure(
        new KozmoError('AGENT_START_FAILED', undefined, {
          detail: 'Agent exited during initialize (127): sh: 1: codex-acp: not found',
        }),
        manifest,
        'AGENT_START_FAILED',
      ).message,
    ).toMatch(/not installed in this computer/);
    expect(
      explainAgentFailure(new KozmoError('ENGINE_MISSING'), manifest, 'AGENT_START_FAILED').code,
    ).toBe('ENGINE_MISSING');
    expect(
      explainAgentFailure(new acp.RequestError(-32700, 'Parse error'), manifest, 'AGENT_ERROR')
        .code,
    ).toBe('AGENT_PROTOCOL');
    expect(explainAgentFailure(new Error('x'), manifest, 'AGENT_START_FAILED').code).toBe(
      'AGENT_START_FAILED',
    );
  });

  it('read models from configOptions, or from the models field when that is all there is', () => {
    expect(
      modelsFromSessionResult({
        configOptions: [
          {
            id: 'model',
            category: 'model',
            type: 'select',
            currentValue: 'a',
            options: [
              { value: 'a', name: 'A' },
              { group: 'g', options: [{ value: 'b' }] },
            ],
          },
        ],
      }),
    ).toEqual([
      { id: 'a', label: 'A', description: null },
      { id: 'b', label: 'b', description: null },
    ]);
    expect(
      modelsFromSessionResult({
        models: {
          availableModels: [{ modelId: 'auto', name: 'Auto', description: 'Let it pick' }],
        },
      }),
    ).toEqual([{ id: 'auto', label: 'Auto', description: 'Let it pick' }]);
    expect(modelsFromSessionResult({ sessionId: 'x' })).toEqual([]);
    expect(modelsFromSessionResult('garbage')).toEqual([]);
  });
});
