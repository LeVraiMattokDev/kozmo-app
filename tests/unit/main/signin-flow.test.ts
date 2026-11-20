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

describe('links and refusals as real programs print them', () => {
  const full =
    'https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=xqcCvYMKRIIgMWMYRhx_kOiwp1Lpxvi8MOrWVWZEe_8&code_challenge_method=S256&state=NR9Bs5V0C8mCPjc8ip94CjYAavSYw3M9-gRvtXZS1Lc';
  // Claude Code in a 70 column terminal: each line of the wrapped link is a hyperlink to all of it.
  const wrapped = [
    `\u001b]8;id=1wn467r;${full}\u0007${full.slice(0, 69)}\u001b]8;;\u0007\r\r\n`,
    `\u001b]8;id=1wn467r;${full}\u0007${full.slice(69, 138)}\u001b]8;;\u0007\r\r\n`,
    `\u001b]8;id=1wn467r;${full}\u0007${full.slice(138)}\u001b]8;;\u0007\r\r\n`,
    '\u001b[2GPaste\u001b[8Gcode\u001b[13Ghere\u001b[18Gif\u001b[21Gprompted\r\r\n',
  ].join('');

  it('takes the whole link from a hyperlink the program wrapped over several lines', () => {
    const flow = new SignInFlow('token-in-output', 'sk-ant-oat01-[A-Za-z0-9_-]{40,}');
    flow.started();
    expect(flow.output(wrapped)).toEqual([{ kind: 'link', url: full }]);
    expect(flow.link).toBe(full);
  });

  it('finds a hyperlink that arrives in pieces', () => {
    const flow = new SignInFlow('token-in-output', 'sk-ant-oat01-[A-Za-z0-9_-]{40,}');
    flow.started();
    const events = [...flow.output(wrapped.slice(0, 200)), ...flow.output(wrapped.slice(200))];
    expect(events.filter((e) => e.kind === 'link').pop()).toEqual({ kind: 'link', url: full });
  });

  it('keeps the link it knows when the program prints its beginning again', () => {
    const flow = new SignInFlow('exit-and-file', null);
    flow.started();
    const link = 'https://example.com/authorize?state=abcdefghijklmnopqrstuvwxyz';
    expect(flow.output(`Go to ${link}\r\n`)).toEqual([{ kind: 'link', url: link }]);
    // Redrawn in a narrower window: the same link, cut.
    expect(flow.output(`Go to ${link.slice(0, 40)}\r\n${link.slice(40)}\r\n`)).toEqual([]);
    expect(flow.link).toBe(link);
  });

  it('reads words a program placed with cursor moves', () => {
    expect(stripAnsi('\u001b[2GOAuth\u001b[8Gerror:\u001b[15GNo')).toBe(' OAuth error: No');
  });

  it('ends with the program’s own words when it refuses the code', () => {
    const flow = new SignInFlow(
      'token-in-output',
      'sk-ant-oat01-[A-Za-z0-9_-]{40,}',
      'OAuth error: ([^\\n]{1,300})',
    );
    flow.started();
    const events = flow.output(
      "\u001b[2G✘\u001b[4GOAuth\u001b[10Gerror:\u001b[17GThat\u001b[22Gcode\u001b[27Gwasn't\u001b[34Gaccepted.\r\r\n\u001b[2GPress\u001b[8GEnter",
    );
    expect(events).toEqual([
      { kind: 'state', state: 'failed', reason: "That code wasn't accepted." },
    ]);
    expect(flow.finished).toBe(true);
  });

  it('reads a token printed on one line of a wide terminal', () => {
    const flow = new SignInFlow('token-in-output', 'sk-ant-oat01-[A-Za-z0-9_-]{40,}');
    flow.started();
    const events = flow.output(
      `\u001b[2GLong-lived\u001b[13Gauthentication\u001b[28Gtoken\u001b[34Gcreated\r\r\n\r\r\n\u001b[2G${claudeToken}\r\r\n\r\r\n\u001b[2GStore\u001b[8Gthis`,
    );
    expect(events).toEqual([
      { kind: 'token', token: claudeToken },
      { kind: 'state', state: 'succeeded', reason: null },
    ]);
  });
});
