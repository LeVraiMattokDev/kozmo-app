import { describe, expect, it } from 'vitest';
import { keepTail } from '../../../src/main/agents/terminals';
import { titleFromMessage } from '../../../src/main/agents/manager';
import {
  contentBlockToText,
  mapToolKind,
  summarizeInput,
} from '../../../src/main/agents/transcript';
import { needsApproval } from '../../../src/main/agents/permissions';
import { quoteForCmd } from '../../../src/main/computers/process';
import {
  contentSecurityPolicy,
  isAllowedRendererRequest,
  isSafeExternalUrl,
} from '../../../src/main/security';
import { isVisibleOnSomeDisplay } from '../../../src/main/window-state';

describe('external links', () => {
  it.each([
    ['https://example.com/a', true],
    ['http://example.com', true],
    ['mailto:someone@example.com', true],
    ['file:///etc/passwd', false],
    ['javascript:alert(1)', false],
    ['kozmo://anything', false],
    ['https://', false],
    ['not a url', false],
  ])('%s is safe: %s', (url, safe) => {
    expect(isSafeExternalUrl(url)).toBe(safe);
  });

  it('builds a strict production policy and a looser development one', () => {
    const production = contentSecurityPolicy(null);
    expect(production).toContain("default-src 'none'");
    expect(production).toContain("script-src 'self';");
    expect(production).not.toContain('unsafe');
    expect(contentSecurityPolicy('http://localhost:5173')).toContain('ws://localhost:5173');
  });
});

describe('what the interface may load', () => {
  const rendererDir = '/opt/Kozmo/resources/app.asar/out/renderer';
  it.each([
    ['file:///opt/Kozmo/resources/app.asar/out/renderer/index.html', null, true],
    ['file:///opt/Kozmo/resources/app.asar/out/renderer/assets/index-1.js', null, true],
    ['file:///etc/hostname', null, false],
    ['file:///home/ada/.config/Kozmo/computers/x/evil.js', null, false],
    ['file:///opt/Kozmo/resources/app.asar/out/renderer/../../../secret', null, false],
    ['file:///opt/Kozmo/resources/app.asar/out/renderer-evil/x.js', null, false],
    ['data:image/png;base64,AAAA', null, true],
    ['blob:file:///abc', null, true],
    ['https://example.com/', null, false],
    ['http://localhost:5173/src/main.tsx', 'http://localhost:5173', true],
    ['ws://localhost:5173/', 'http://localhost:5173', true],
    ['http://localhost:51730/', 'http://localhost:5173', false],
  ])('%s', (url, devOrigin, allowed) => {
    expect(isAllowedRendererRequest(url, rendererDir, devOrigin)).toBe(allowed);
  });
});

describe('window placement', () => {
  const display = { x: 0, y: 0, width: 1920, height: 1080 };
  it('keeps a window that is on screen and drops one that is not', () => {
    expect(isVisibleOnSomeDisplay({ x: 100, y: 100, width: 800, height: 600 }, [display])).toBe(
      true,
    );
    expect(isVisibleOnSomeDisplay({ x: 5000, y: 100, width: 800, height: 600 }, [display])).toBe(
      false,
    );
    expect(isVisibleOnSomeDisplay({ x: 1880, y: 100, width: 800, height: 600 }, [display])).toBe(
      false,
    );
  });
});

describe('permissions by autonomy', () => {
  it.each([
    ['ask', 'read', false],
    ['ask', 'edit', true],
    ['ask', 'execute', true],
    ['ask', 'other', true],
    ['auto-edit', 'edit', false],
    ['auto-edit', 'delete', false],
    ['auto-edit', 'execute', true],
    ['auto-edit', 'fetch', true],
    ['full', 'execute', false],
  ] as const)('%s asks for %s: %s', (autonomy, kind, asks) => {
    expect(needsApproval(autonomy, kind)).toBe(asks);
  });
});

describe('transcript helpers', () => {
  it('renders content blocks as text', () => {
    expect(contentBlockToText({ type: 'text', text: 'hi' })).toBe('hi');
    expect(
      contentBlockToText({ type: 'resource_link', name: 'spec', uri: 'https://x.dev/spec' }),
    ).toBe('[spec](https://x.dev/spec)');
    expect(contentBlockToText({ type: 'image', data: '', mimeType: 'image/png' })).toBe('[image]');
  });
  it('summarises tool input', () => {
    expect(summarizeInput({ command: ['ls', '-la'] })).toBe('ls -la');
    expect(summarizeInput({ path: '/a/b' })).toBe('/a/b');
    expect(summarizeInput({ other: 1 })).toBe('{"other":1}');
    expect(summarizeInput(undefined)).toBeNull();
  });
  it('maps tool kinds', () => {
    expect(mapToolKind('switch_mode')).toBe('switch-mode');
    expect(mapToolKind(undefined)).toBe('other');
  });
  it('names conversations from the first line of the first message', () => {
    expect(titleFromMessage('Plan the launch\nwith details')).toBe('Plan the launch');
    expect(titleFromMessage('x'.repeat(100)).length).toBeLessThanOrEqual(60);
  });
});

describe('terminal output', () => {
  it('keeps the tail within the byte limit without splitting characters', () => {
    expect(keepTail('hello', 10)).toEqual({ text: 'hello', truncated: false });
    const result = keepTail('ééééé', 5);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(5);
    expect(result.text).toBe('éé');
  });
});

describe('cmd.exe quoting', () => {
  it('escapes metacharacters and quotes', () => {
    expect(quoteForCmd('a b')).toBe('^"a^ b^"');
    expect(quoteForCmd('x&y')).toBe('^"x^&y^"');
    expect(quoteForCmd('say "hi"')).toBe('^"say^ \\^"hi\\^"^"');
  });
});
