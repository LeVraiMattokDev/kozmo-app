import { describe, expect, it } from 'vitest';
import {
  SignInFlow,
  TOKEN_MASK,
  TokenRedactor,
  stripAnsi,
} from '../../../src/main/connections/flow';

const claudeToken = `sk-ant-oat01-${'Ab1_-'.repeat(20)}`;

describe('the sign-in state machine', () => {
  it('strips terminal control sequences', () => {
    expect(
      stripAnsi('\u001b[1mBold\u001b[0m \u001b]8;;https://x\u0007link\u001b]8;;\u0007\r\n'),
    ).toBe('Bold link\r\n');
  });

  it('finds the link and the device code, and succeeds when the credential file is there', () => {
    const flow = new SignInFlow('exit-and-file', null);
    expect(flow.state).toBe('preparing');
    expect(flow.started()).toEqual([{ kind: 'state', state: 'waiting', reason: null }]);
    const events = flow.output(
      '\u001b[2m1. Open this link https://auth.openai.com/codex/device\r\n2. Enter this one-time code \u001b[1mAB12-CD34Z\u001b[0m\r\n',
    );
    expect(events).toEqual([
      { kind: 'link', url: 'https://auth.openai.com/codex/device' },
      { kind: 'code', code: 'AB12-CD34Z' },
    ]);
    expect(flow.output('still waiting\r\n')).toEqual([]);
    expect(flow.exited(0)).toEqual([
      { kind: 'state', state: 'verifying', reason: null },
      { kind: 'verify-file' },
    ]);
    expect(flow.fileChecked(true)).toEqual([{ kind: 'state', state: 'succeeded', reason: null }]);
    expect(flow.finished).toBe(true);
    expect(flow.cancel()).toEqual([]);
  });

  it('fails when the program exits without a credential', () => {
    const flow = new SignInFlow('exit-and-file', null);
    flow.started();
    expect(flow.exited(1)).toMatchObject([{ kind: 'state', state: 'failed' }]);
    const other = new SignInFlow('exit-and-file', null);
    other.started();
    other.exited(0);
    expect(other.fileChecked(false)).toMatchObject([{ kind: 'state', state: 'failed' }]);
  });

  it('captures a printed token only once it is complete', () => {
    const flow = new SignInFlow('token-in-output', 'sk-ant-oat01-[A-Za-z0-9_-]{40,}');
    flow.started();
    expect(flow.output('Your token: ' + claudeToken.slice(0, 60))).toEqual([]);
    const events = flow.output(claudeToken.slice(60) + '\r\nStore it safely.');
    expect(events).toEqual([
      { kind: 'token', token: claudeToken },
      { kind: 'state', state: 'succeeded', reason: null },
    ]);
  });

  it('asks for the token to be pasted when it could not be read', () => {
    const flow = new SignInFlow('token-in-output', 'sk-ant-oat01-[A-Za-z0-9_-]{40,}');
    flow.started();
    flow.output('sk-ant-oat01-short\r\n');
    const [event] = flow.exited(0);
    expect(event).toMatchObject({ kind: 'state', state: 'failed' });
    expect(flow.reason).toMatch(/paste it/);
  });

  it('succeeds as soon as a credential file appears, and can be cancelled before', () => {
    const flow = new SignInFlow('file-appears', null);
    flow.started();
    expect(flow.fileChecked(false)).toEqual([]);
    expect(flow.fileChecked(true)).toEqual([{ kind: 'state', state: 'succeeded', reason: null }]);
    const cancelled = new SignInFlow('file-appears', null);
    expect(cancelled.cancel()).toEqual([{ kind: 'state', state: 'cancelled', reason: null }]);
    expect(cancelled.output('https://example.com')).toEqual([]);
    expect(cancelled.fileChecked(true)).toEqual([]);
  });

  it('keeps the latest sign-in link, never documentation, terms or privacy pages', () => {
    const flow = new SignInFlow('exit-and-file', null);
    flow.started();
    flow.output('see https://docs.example.com/help.\r\n');
    expect(flow.link).toBeNull();
    // Gemini CLI shows its terms before the sign-in link.
    flow.output('│ Terms of Services: https://geminicli.com/docs/resources/tos-privacy/ │\r\n');
    flow.output('https://example.com/privacy and https://example.com/legal/terms\r\n');
    expect(flow.link).toBeNull();
    flow.output('Open https://claude.com/cai/oauth/authorize?code=true&scope=user%3Ainference\r\n');
    expect(flow.link).toBe(
      'https://claude.com/cai/oauth/authorize?code=true&scope=user%3Ainference',
    );
  });
});

describe('hiding a printed token', () => {
  it('never shows a token, whatever the pieces it arrives in', () => {
    const output = `Your token:\r\n${claudeToken}\r\nStore it safely.`;
    for (let size = 1; size <= output.length; size += 3) {
      const redactor = new TokenRedactor('sk-ant-oat01-');
      let shown = '';
      for (let i = 0; i < output.length; i += size)
        shown += redactor.push(output.slice(i, i + size));
      shown += redactor.flush();
      expect(shown).toBe(`Your token:\r\n${TOKEN_MASK}\r\nStore it safely.`);
      expect(shown).not.toContain('Ab1_-');
    }
  });

  it('holds back only what may be a token, and hides it if output stops there', () => {
    const redactor = new TokenRedactor('sk-ant-oat01-');
    expect(redactor.push('ask me')).toBe('ask me');
    expect(redactor.push(' sk')).toBe(' ');
    expect(redactor.holding).toBe(true);
    expect(redactor.push('y blue')).toBe('sky blue');
    expect(redactor.push('sk-ant-oat01-abc')).toBe('');
    expect(redactor.flush()).toBe(TOKEN_MASK);
    expect(redactor.push('Yes')).toBe('Ye');
    expect(redactor.flush()).toBe('s');
  });
});
