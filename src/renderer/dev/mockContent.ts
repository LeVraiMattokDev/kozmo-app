/**
 * Scripted content for the in-browser mock: replies, tool calls, diffs and terminal output that
 * look like real work, so every part of the interface can be seen without the core.
 */
import type { Diff, PlanEntry, ProviderInfo, ToolCallItem } from '../../shared/model';

export const mockProviders: ProviderInfo[] = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    description: 'Anthropic’s coding agent. Works with a Claude subscription or an API key.',
    homepage: 'https://www.anthropic.com/claude-code',
    computerKinds: ['container', 'local'],
    signInMethods: ['subscription', 'api-key'],
    apiKeyLabel: 'Anthropic API key',
    apiKeyHelpUrl: 'https://console.anthropic.com/',
    models: [
      { id: 'opus', label: 'Opus', description: 'Most capable, for hard problems.' },
      { id: 'sonnet', label: 'Sonnet', description: 'Fast and capable.' },
      { id: 'haiku', label: 'Haiku', description: 'Quickest, for small tasks.' },
    ],
    defaultModel: 'sonnet',
    needsAgentCommand: false,
    available: true,
    unavailableReason: null,
  },
  {
    id: 'codex',
    name: 'Codex',
    description: 'OpenAI’s coding agent. Works with a ChatGPT plan or an API key.',
    homepage: 'https://openai.com/codex',
    computerKinds: ['container', 'local'],
    signInMethods: ['subscription', 'api-key'],
    apiKeyLabel: 'OpenAI API key',
    apiKeyHelpUrl: 'https://platform.openai.com/api-keys',
    models: [
      { id: 'gpt-5-codex', label: 'GPT-5 Codex', description: 'Tuned for agentic coding.' },
      { id: 'gpt-5', label: 'GPT-5', description: null },
    ],
    defaultModel: 'gpt-5-codex',
    needsAgentCommand: false,
    available: true,
    unavailableReason: null,
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    description: 'An open-source agent that works with many model providers.',
    homepage: 'https://opencode.ai',
    computerKinds: ['container'],
    signInMethods: ['subscription'],
    apiKeyLabel: null,
    apiKeyHelpUrl: null,
    models: [],
    defaultModel: null,
    needsAgentCommand: false,
    available: true,
    unavailableReason: null,
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    description: 'Google’s agent for the terminal.',
    homepage: 'https://github.com/google-gemini/gemini-cli',
    computerKinds: ['container', 'local'],
    signInMethods: ['subscription', 'api-key'],
    apiKeyLabel: 'Gemini API key',
    apiKeyHelpUrl: null,
    models: [],
    defaultModel: null,
    needsAgentCommand: false,
    available: false,
    unavailableReason: 'Kozmo cannot run Gemini CLI in this version yet.',
  },
  {
    id: 'pi',
    name: 'Pi',
    description: 'A small, fast coding agent. Works with an API key.',
    homepage: null,
    computerKinds: ['container'],
    signInMethods: ['api-key'],
    apiKeyLabel: 'Provider API key',
    apiKeyHelpUrl: null,
    models: [],
    defaultModel: null,
    needsAgentCommand: false,
    available: true,
    unavailableReason: null,
  },
  {
    id: 'custom',
    name: 'Custom agent',
    description: 'Any program that speaks the Agent Client Protocol.',
    homepage: 'https://agentclientprotocol.com',
    computerKinds: ['container', 'local'],
    signInMethods: ['local-login'],
    apiKeyLabel: null,
    apiKeyHelpUrl: null,
    models: [],
    defaultModel: null,
    needsAgentCommand: true,
    available: true,
    unavailableReason: null,
  },
];

export const pricingReply = `## Competitor pricing, November

I compared the three closest competitors on their public pricing pages and in their changelogs. **Two of them raised prices this month**, both on their team plans.

| Product | Team plan | Change | Seats included |
| :-- | --: | :-- | --: |
| Northwind | $24 / seat | +20% on Nov 3 | 5 |
| Tailspin | $19 / seat | unchanged | 3 |
| Fabrikam | $29 / seat | +16% on Nov 12 | 10 |

What this means for us:

1. Our $18 plan is now the cheapest among the four, by a wider margin than last quarter.
2. Fabrikam bundles more seats, so it is cheaper for teams over 12 people.
3. Nobody discounts annual billing by more than 15%.

> Northwind’s announcement says the increase “funds the new collaboration features”; their changelog lists two small features since September.

I saved the raw numbers to \`reports/pricing.csv\` on my computer. To refresh it later:

\`\`\`bash
python3 scripts/pricing.py --since 2026-10-01 --out reports/pricing.csv
\`\`\`

Sources: [Northwind pricing](https://example.com/northwind/pricing), [Fabrikam changelog](https://example.com/fabrikam/changelog).`;

export const flakyFixReply = `Found it. \`StorageQueue.flush()\` resolved before the last write reached SQLite when two flushes overlapped, so the test read stale rows about one run in twenty.

- [x] Reproduce with \`--repeat 200\`
- [x] Serialise overlapping flushes
- [ ] Add a regression test for overlapping flushes

The fix keeps one in-flight promise and chains the next flush on it:

\`\`\`ts
export class StorageQueue {
  #inflight: Promise<void> = Promise.resolve();

  flush(): Promise<void> {
    // Chain on the previous flush so two callers never interleave writes.
    this.#inflight = this.#inflight.then(() => this.#write());
    return this.#inflight;
  }
}
\`\`\`

All 412 tests pass, 200 times in a row.`;

export function genericReply(prompt: string): string {
  const topic = prompt.trim().replace(/\s+/g, ' ').slice(0, 80);
  return `Sure. Here is how I would approach “${topic}”:

1. **Look at what is there.** I read the relevant files on my computer first, so I do not guess.
2. **Make the smallest change that works**, then run the checks.
3. **Tell you what changed** and anything I was unsure about.

For example, a quick look at the project:

\`\`\`bash
ls -la ~/projects/site && git -C ~/projects/site status --short
\`\`\`

Kozmo bots work on their own computers, so you can watch every command in the **Activity** tab and open a terminal on mine at any time.`;
}

export function longReply(): string {
  const parts = [
    '# A longer answer\n\nThis reply is long on purpose: it has headings, lists, tables and code, so scrolling and streaming can be checked.\n\n',
  ];
  for (let i = 1; i <= 10; i++) {
    parts.push(
      `## Part ${i}\n\nThe bot read the files, ran the tests and wrote a summary of what changed and why it matters for the next release. Each part repeats this so the message is long enough to scroll. `.repeat(
        1,
      ),
    );
    parts.push(
      'It keeps going with a second sentence that wraps across the line, to show how prose settles while text arrives.\n\n',
    );
    if (i % 3 === 1)
      parts.push(
        `\`\`\`ts\nexport function part${i}(input: string): string {\n  const words = input.split(/\\s+/).filter(Boolean);\n  return words.map((w) => w[0]?.toUpperCase() + w.slice(1)).join(' ');\n}\n\`\`\`\n\n`,
      );
    if (i % 3 === 2)
      parts.push(
        '- first point, short\n- second point, a little longer than the first one\n- third point\n\n',
      );
    if (i % 3 === 0)
      parts.push(
        '| Step | Time | Result |\n| --- | ---: | --- |\n| Build | 12 s | ok |\n| Test | 48 s | 412 passed |\n| Lint | 6 s | ok |\n\n',
      );
  }
  return parts.join('');
}

export const storageDiff: Diff = {
  path: '/home/you/Projects/kozmo/src/storage/queue.ts',
  oldText: `import { Database } from './database';

export class StorageQueue {
  #db: Database;
  #pending: Row[] = [];

  constructor(db: Database) {
    this.#db = db;
  }

  push(row: Row): void {
    this.#pending.push(row);
  }

  async flush(): Promise<void> {
    const rows = this.#pending.splice(0);
    await this.#db.insertMany(rows);
  }
}
`,
  newText: `import { Database } from './database';

export class StorageQueue {
  #db: Database;
  #pending: Row[] = [];
  #inflight: Promise<void> = Promise.resolve();

  constructor(db: Database) {
    this.#db = db;
  }

  push(row: Row): void {
    this.#pending.push(row);
  }

  flush(): Promise<void> {
    // Chain on the previous flush so two callers never interleave writes.
    this.#inflight = this.#inflight.then(() => this.#write());
    return this.#inflight;
  }

  async #write(): Promise<void> {
    const rows = this.#pending.splice(0);
    if (rows.length > 0) await this.#db.insertMany(rows);
  }
}
`,
  truncated: false,
};

export const testDiff: Diff = {
  path: '/home/you/Projects/kozmo/tests/queue.test.ts',
  oldText: null,
  newText: `import { expect, it } from 'vitest';
import { StorageQueue } from '../src/storage/queue';

it('never interleaves two flushes', async () => {
  const queue = new StorageQueue(fakeDatabase());
  queue.push(row(1));
  const first = queue.flush();
  queue.push(row(2));
  await Promise.all([first, queue.flush()]);
  expect(written()).toEqual([[row(1)], [row(2)]]);
});
`,
  truncated: false,
};

export const testRunOutput =
  '\u001b[1m> kozmo@0.1.0 test\u001b[0m\n\u001b[1m> vitest run --repeat 200\u001b[0m\n\n' +
  ' \u001b[32m✓\u001b[0m tests/queue.test.ts \u001b[2m(1 test)\u001b[0m 4ms\n' +
  ' \u001b[32m✓\u001b[0m tests/storage.test.ts \u001b[2m(38 tests)\u001b[0m 212ms\n' +
  ' \u001b[32m✓\u001b[0m tests/agent.test.ts \u001b[2m(41 tests)\u001b[0m 1.8s\n\n' +
  ' \u001b[1mTest Files\u001b[0m  \u001b[32m24 passed\u001b[0m (24)\n' +
  '      \u001b[1mTests\u001b[0m  \u001b[32m412 passed\u001b[0m (412)\n' +
  '   \u001b[2mDuration\u001b[0m  9.42s\n';

export const failingRunOutput =
  '\u001b[1m> kozmo@0.1.0 test\u001b[0m\n\n' +
  ' \u001b[31m✗\u001b[0m tests/storage.test.ts > reads back rows written in one flush\n' +
  '   \u001b[31mAssertionError: expected 3 rows, got 2\u001b[0m\n' +
  '     at tests/storage.test.ts:88:21\n\n' +
  ' \u001b[1mTests\u001b[0m  \u001b[31m1 failed\u001b[0m | \u001b[32m411 passed\u001b[0m (412)\n';

export const planEntries: PlanEntry[] = [
  { content: 'Reproduce the flaky test', priority: 'high', status: 'completed' },
  { content: 'Find what reads before the write lands', priority: 'high', status: 'completed' },
  { content: 'Serialise overlapping flushes', priority: 'medium', status: 'completed' },
  { content: 'Add a regression test', priority: 'medium', status: 'in-progress' },
  { content: 'Run the suite 200 times', priority: 'low', status: 'pending' },
];

export type ToolSpec = Omit<
  ToolCallItem,
  'id' | 'conversationId' | 'turnId' | 'seq' | 'createdAt' | 'type' | 'toolCallId'
>;

export function tool(spec: Partial<ToolSpec> & Pick<ToolSpec, 'kind' | 'title'>): ToolSpec {
  return {
    status: 'completed',
    input: null,
    output: null,
    diffs: [],
    terminalOutput: null,
    locations: [],
    truncated: false,
    ...spec,
  };
}

export const memoryText = `# Memory

## About the team
- The person I work for prefers short summaries with a table when numbers are involved.
- Weekly notes go in \`~/notes/weekly/\`, one file per week.

## Things I learned
- Northwind publishes price changes on the first Monday of the month.
- \`scripts/pricing.py\` needs \`requests\`; it is installed on my computer.
`;

export const shellHelp = [
  'Commands in this simulated shell: ls, cd, pwd, cat, echo, whoami, uname, date, node -v, npm test, clear, help, exit',
];
