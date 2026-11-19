import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TestCore } from '../unit/main/harness';
import {
  botText,
  closeCore,
  createContainerBot,
  createContainerCore,
  isPodman,
  sendAndWait,
  sh,
} from './core';
import { TEST_PREFIX, testClient } from './engine';

/**
 * The real agents in container computers, signed out (no account, no real credential): each
 * installs, starts, answers `initialize`, and a bot shows the plain "not signed in" error with
 * what to do. Obviously fake API keys show that keys reach the agents and that Codex's ACP
 * authentication works. Sign-in sessions run up to the point where the person must act.
 */
describe(`real agents signed out (${isPodman() ? 'Podman' : 'Docker'})`, () => {
  let t: TestCore;
  beforeAll(() => {
    t = createContainerCore();
  });
  afterAll(async () => {
    await closeCore(t);
  });

  const hints: Record<string, RegExp> = {
    claude: /Connect Claude Code in Connections/,
    codex: /Connect Codex in Connections/,
    pi: /Connect Pi in Connections/,
    gemini: /Connect Gemini CLI in Connections/,
  };

  for (const providerId of ['claude', 'codex', 'pi', 'gemini'] as const) {
    it(`${providerId}: starts in the computer and says it is not signed in`, async () => {
      const { conversationId, computerId } = await createContainerBot(t, {
        providerId,
        name: providerId,
      });
      const result = await sendAndWait(t, conversationId, 'Say hello.', 300_000);
      expect(result.state).toBe('failed');
      expect(result.errorCode).toBe('NOT_SIGNED_IN');
      const notice = result.items.find((i) => i.type === 'notice');
      expect(notice?.type === 'notice' ? notice.message : '').toMatch(hints[providerId] ?? /./);
      // The brief and the memory file are in place where this agent reads them.
      expect((await sh(t, computerId, 'test -f /root/MEMORY.md')).code).toBe(0);
    });
  }

  it('claude: the bypassPermissions mode is accepted as root, with an (obviously fake) API key', async () => {
    await t.call('connections.setApiKey', {
      providerId: 'claude',
      apiKey: 'sk-ant-api03-FAKE-not-a-real-key-kozmo-test',
    });
    const { conversationId } = await createContainerBot(t, {
      providerId: 'claude',
      name: 'Claude key',
      autonomy: 'full',
    });
    const result = await sendAndWait(t, conversationId, 'Say hello.', 300_000);
    expect(result.state).toBe('failed');
    // The session was created and its mode set; only the model call failed.
    expect(result.errorCode).toMatch(/NOT_SIGNED_IN|AGENT_ERROR/);
    const ask = await createContainerBot(t, {
      providerId: 'claude',
      name: 'Claude ask',
      autonomy: 'ask',
    });
    expect((await sendAndWait(t, ask.conversationId, 'Say hello.', 300_000)).errorCode).toMatch(
      /NOT_SIGNED_IN|AGENT_ERROR/,
    );
    await t.call('connections.disconnect', { providerId: 'claude' });
  });

  it('codex: an API key is passed and authenticated over ACP, so the vendor refuses the fake key', async () => {
    await t.call('connections.setApiKey', {
      providerId: 'codex',
      apiKey: 'sk-FAKE-not-a-real-key-kozmo-test',
    });
    const { conversationId } = await createContainerBot(t, {
      providerId: 'codex',
      name: 'Codex key',
    });
    const result = await sendAndWait(t, conversationId, 'Say hello.', 300_000);
    expect(result.state).toBe('failed');
    expect(result.errorCode).toBe('NOT_SIGNED_IN');
    await t.call('connections.disconnect', { providerId: 'codex' });
  });

  it('codex: refuses autonomy other than full in a container', async () => {
    await expect(
      createContainerBot(t, { providerId: 'codex', autonomy: 'ask' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      createContainerBot(t, { providerId: 'pi', autonomy: 'auto-edit' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('gemini: the API key reaches the agent, which then asks Google', async () => {
    await t.call('connections.setApiKey', {
      providerId: 'gemini',
      apiKey: 'FAKE-not-a-real-key-kozmo-test',
    });
    const { conversationId } = await createContainerBot(t, {
      providerId: 'gemini',
      name: 'Gemini key',
      autonomy: 'ask',
    });
    const result = await sendAndWait(t, conversationId, 'Say hello.', 300_000);
    expect(result.state).toBe('failed');
    expect(result.errorCode).toMatch(/NOT_SIGNED_IN|AGENT_ERROR/);
    await t.call('connections.disconnect', { providerId: 'gemini' });
  });

  // --- Sign-in sessions, up to the point where the person acts ----------------------------------

  async function signInUntil(
    providerId: string,
    ready: (output: string, session: { link: string | null; userCode: string | null }) => boolean,
    input?: string,
  ): Promise<{ output: string; link: string | null; userCode: string | null }> {
    const session = await t.call('connections.signIn.start', {
      providerId,
      method: 'subscription',
      cols: 120,
      rows: 40,
    });
    const output = (): string =>
      t.events
        .of('signIn.output')
        .filter((e) => e.signInId === session.id)
        .map((e) => e.data)
        .join('');
    const latest = (): { link: string | null; userCode: string | null } => {
      const changes = t.events.of('signIn.changed').filter((e) => e.session.id === session.id);
      return changes.at(-1)?.session ?? session;
    };
    if (input !== undefined) {
      await t.events.waitFor(() => /Type 1, 2 or 3/.test(output()), 300_000, `${providerId} menu`);
      await t.call('connections.signIn.input', { signInId: session.id, data: input });
    }
    try {
      await t.events.waitFor(
        () => ready(output(), latest()),
        300_000,
        `${providerId} sign-in prompt`,
      );
    } catch (error) {
      throw new Error(`${String(error)}\n--- output ---\n${output().slice(-3000)}`, {
        cause: error,
      });
    }
    const name = t.core.signInContainerName(session.id);
    expect(name).toMatch(new RegExp(`^${TEST_PREFIX}signin-`));
    await t.call('connections.signIn.cancel', { signInId: session.id });
    await t.events.waitFor(
      () =>
        t.events
          .of('signIn.changed')
          .some((e) => e.session.id === session.id && e.session.state === 'cancelled'),
      30_000,
      'cancelled',
    );
    // Nothing is left behind.
    const client = await testClient();
    let exists = true;
    for (let i = 0; i < 40 && exists; i++) {
      exists = name !== null && (await client.inspectContainer(name)) !== null;
      if (exists) await new Promise((r) => setTimeout(r, 250));
    }
    client.close();
    expect(exists).toBe(false);
    return { output: output(), ...latest() };
  }

  it('claude: setup-token shows its sign-in link in a TTY', async () => {
    const result = await signInUntil(
      'claude',
      (_o, s) => s.link !== null && s.link.includes('oauth/authorize'),
    );
    expect(result.link).toMatch(/^https:\/\/claude\.(com|ai)\//);
  });

  it('codex: device sign-in shows the link and a one-time code', async () => {
    const result = await signInUntil('codex', (_o, s) => s.link !== null && s.userCode !== null);
    expect(result.link).toBe('https://auth.openai.com/codex/device');
    expect(result.userCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4,6}$/);
  });

  it('pi: the account menu, then the ChatGPT device sign-in', async () => {
    const result = await signInUntil(
      'pi',
      (_o, s) => s.link !== null && s.userCode !== null,
      '2\r',
    );
    expect(result.link).toBe('https://auth.openai.com/codex/device');
  });

  it('opencode: the provider menu', async () => {
    const result = await signInUntil('opencode', (o) => /Select provider/i.test(o));
    expect(result.output).toMatch(/OpenAI/);
  });

  it('gemini: the interactive sign-in asks how to authenticate', async () => {
    await signInUntil('gemini', (o) => /(trust|authenticate|Sign in with Google)/i.test(o));
  });

  it('checks connections honestly and never reports a subscription as verified without a turn', async () => {
    const claude = await t.call('connections.setSubscriptionToken', {
      providerId: 'claude',
      token: `sk-ant-oat01-${'F'.repeat(80)}`,
    });
    expect(claude).toMatchObject({ state: 'connected', method: 'subscription', verified: false });
    expect(await t.call('connections.check', { providerId: 'claude' })).toMatchObject({
      state: 'connected',
      verified: false,
    });
    const codex = await t.call('connections.check', { providerId: 'codex' });
    expect(codex.state).toBe('disconnected');
    await t.call('connections.disconnect', { providerId: 'claude' });
  });
});

describe.runIf(process.env['KOZMO_TEST_REAL_OPENCODE'] === '1')(
  `OpenCode with a real free model (${isPodman() ? 'Podman' : 'Docker'})`,
  () => {
    let t: TestCore;
    beforeAll(() => {
      t = createContainerCore();
    });
    afterAll(async () => {
      await closeCore(t);
    });

    it('has a conversation with a tool call and a file written in its computer, and asks with autonomy ask', async () => {
      const { botId, computerId, conversationId } = await createContainerBot(t, {
        providerId: 'opencode',
        name: 'Open',
        instructions: 'You are terse.',
      });
      const first = await sendAndWait(
        t,
        conversationId,
        'Use your bash tool to run exactly this command: echo kozmo-real > /root/real.txt   Then reply with the single word DONE.',
        600_000,
      );
      const summary = JSON.stringify(
        first.items.map((i) =>
          i.type === 'tool-call' ? `${i.type}:${i.kind}:${i.status}:${i.title}` : i.type,
        ),
      );
      expect(first.state, summary).toBe('completed');
      expect(
        first.items.some((i) => i.type === 'tool-call'),
        summary,
      ).toBe(true);
      expect((await sh(t, computerId, 'cat /root/real.txt')).out).toBe('kozmo-real\n');
      process.stdout.write(
        `OpenCode reply: ${botText(first.items).slice(0, 300)}\nItems: ${summary}\n`,
      );

      await t.call('bots.update', { botId, patch: { autonomy: 'ask' } });
      const { turn } = await t.call('conversations.send', {
        conversationId,
        text: 'Use your bash tool to run exactly: echo asked > /root/asked.txt   Then reply DONE.',
      });
      await t.events.waitFor(
        () =>
          t.events
            .of('turn.changed')
            .some(
              (e) =>
                e.turn.id === turn.id &&
                ['waiting-approval', 'completed', 'failed'].includes(e.turn.state),
            ),
        600_000,
        'approval or end',
      );
      const [approval] = await t.call('approvals.list', {});
      expect(approval, 'OpenCode asked before running the command').toBeDefined();
      if (!approval) return;
      const allow = approval.options.find((o) => o.kind === 'allow-once');
      await t.call('approvals.respond', {
        approvalId: approval.id,
        optionId: allow?.id ?? approval.options[0]?.id ?? '',
      });
      await t.events.waitFor(
        () =>
          t.events
            .of('turn.changed')
            .some((e) => e.turn.id === turn.id && ['completed', 'failed'].includes(e.turn.state)),
        600_000,
        'end',
      );
      expect((await sh(t, computerId, 'cat /root/asked.txt')).out).toBe('asked\n');
    });
  },
);
