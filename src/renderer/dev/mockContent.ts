/**
 * Scripted content for the in-browser mock: replies, tool calls, diffs and terminal output that
 * look like real work, so every part of the interface can be seen without the core.
 */
import type { Diff, PlanEntry, ProviderInfo, ToolCallItem } from '../../shared/model';

/**
 * The providers as the core describes them (`providers.list`), mirrored from the manifests:
 * Claude Code and OpenCode are installed on this machine, the others are not, so both local
 * states show.
 */
export const mockProviders: ProviderInfo[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    description:
      'Anthropic’s coding agent. Works with a Claude subscription or an Anthropic API key.',
    homepage: 'https://www.anthropic.com/claude-code',
    computerKinds: ['container', 'local'],
    signInMethods: ['subscription', 'api-key', 'local-login'],
    apiKeyLabel: 'Anthropic API key',
    apiKeyHelpUrl: 'https://console.anthropic.com/settings/keys',
    models: [
      {
        id: 'default',
        label: 'Default',
        description: 'Claude Code’s recommended model.',
      },
      {
        id: 'opus',
        label: 'Opus',
        description: null,
      },
      {
        id: 'fable',
        label: 'Fable',
        description: null,
      },
      {
        id: 'sonnet',
        label: 'Sonnet',
        description: null,
      },
      {
        id: 'haiku',
        label: 'Haiku',
        description: null,
      },
    ],
    defaultModel: null,
    needsAgentCommand: false,
    available: true,
    unavailableReason: null,
    autonomyLevels: {
      container: ['ask', 'auto-edit', 'full'],
      local: ['ask', 'auto-edit', 'full'],
    },
    connectionMethods: [
      {
        method: 'subscription',
        label: 'Claude subscription',
        instructions:
          'Open the link, sign in to Claude and approve, then paste the code shown into the terminal. Claude Code then prints a token valid for one year, which Kozmo keeps in your system keychain.',
        unlocks: 'Claude Pro, Max, Team and Enterprise',
        computerKinds: ['container', 'local'],
        acceptsPastedToken: true,
        guide: 'paste-code',
      },
      {
        method: 'api-key',
        label: 'Anthropic API key',
        instructions:
          'Create a key at https://console.anthropic.com/settings/keys and paste it here.',
        unlocks: null,
        computerKinds: ['container', 'local'],
        acceptsPastedToken: false,
        guide: null,
      },
      {
        method: 'local-login',
        label: 'Already signed in on this machine',
        instructions:
          'Kozmo uses the sign-in of Claude Code on this machine, for bots with a local computer.',
        unlocks: null,
        computerKinds: ['local'],
        acceptsPastedToken: false,
        guide: null,
      },
    ],
    local: { found: true, programs: ['claude-agent-acp'], installHint: null },
    worksWithoutSignIn: false,
    verifiedVersion: '0.109.0 (Claude Code 2.1.328)',
  },
  {
    id: 'codex',
    name: 'Codex',
    description: 'OpenAI’s coding agent. Works with a ChatGPT plan or an OpenAI API key.',
    homepage: 'https://developers.openai.com/codex',
    computerKinds: ['container', 'local'],
    signInMethods: ['subscription', 'api-key', 'local-login'],
    apiKeyLabel: 'OpenAI API key',
    apiKeyHelpUrl: 'https://platform.openai.com/api-keys',
    models: [
      {
        id: 'gpt-6.2-sol',
        label: 'GPT-6.2 Sol',
        description: null,
      },
      {
        id: 'gpt-6.2-astra',
        label: 'GPT-6.2 Astra',
        description: null,
      },
      {
        id: 'gpt-6.1-terra',
        label: 'GPT-6.1 Terra',
        description: null,
      },
      {
        id: 'gpt-6-luna',
        label: 'GPT-6 Luna',
        description: null,
      },
      {
        id: 'gpt-5.5',
        label: 'GPT-5.5',
        description: null,
      },
    ],
    defaultModel: null,
    needsAgentCommand: false,
    available: true,
    unavailableReason: null,
    autonomyLevels: {
      container: ['full'],
      local: ['ask', 'auto-edit', 'full'],
    },
    connectionMethods: [
      {
        method: 'subscription',
        label: 'ChatGPT plan',
        instructions:
          'Open the link, sign in to ChatGPT and enter the code shown. Device sign-in must be allowed in your ChatGPT security settings (or by your workspace admin).',
        unlocks: 'ChatGPT Plus, Pro, Business, Edu and Enterprise',
        computerKinds: ['container'],
        acceptsPastedToken: false,
        guide: 'device-code',
      },
      {
        method: 'api-key',
        label: 'OpenAI API key',
        instructions: 'Create a key at https://platform.openai.com/api-keys and paste it here.',
        unlocks: null,
        computerKinds: ['container', 'local'],
        acceptsPastedToken: false,
        guide: null,
      },
      {
        method: 'local-login',
        label: 'Already signed in on this machine',
        instructions:
          'Kozmo uses the sign-in of Codex on this machine, for bots with a local computer.',
        unlocks: null,
        computerKinds: ['local'],
        acceptsPastedToken: false,
        guide: null,
      },
    ],
    local: {
      found: false,
      programs: ['codex-acp'],
      installHint: 'Install Codex’s ACP adapter: npm install -g @agentclientprotocol/codex-acp',
    },
    worksWithoutSignIn: false,
    verifiedVersion: '2.8.0 (Codex 0.170.0)',
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    description:
      'An open-source coding agent for many model providers. Free models work without an account.',
    homepage: 'https://opencode.ai',
    computerKinds: ['container', 'local'],
    signInMethods: ['subscription', 'api-key', 'local-login'],
    apiKeyLabel: 'Anthropic, OpenAI, OpenRouter or Gemini API key',
    apiKeyHelpUrl: null,
    models: [
      {
        id: 'opencode/big-pickle',
        label: 'Big Pickle (free)',
        description: 'OpenCode’s free model.',
      },
    ],
    defaultModel: null,
    needsAgentCommand: false,
    available: true,
    unavailableReason: null,
    autonomyLevels: {
      container: ['ask', 'auto-edit', 'full'],
      local: ['ask', 'auto-edit', 'full'],
    },
    connectionMethods: [
      {
        method: 'subscription',
        label: 'ChatGPT, GitHub Copilot or OpenCode Zen',
        instructions:
          'Pick a provider with the arrow keys, then follow the steps: for ChatGPT choose the headless option, open the link and enter the code.',
        unlocks: 'ChatGPT Plus and Pro, GitHub Copilot, OpenCode Zen (not a Claude subscription)',
        computerKinds: ['container'],
        acceptsPastedToken: false,
        guide: 'terminal',
      },
      {
        method: 'api-key',
        label: 'Anthropic, OpenAI, OpenRouter or Gemini API key',
        instructions: 'Paste the key here.',
        unlocks: null,
        computerKinds: ['container', 'local'],
        acceptsPastedToken: false,
        guide: null,
      },
      {
        method: 'local-login',
        label: 'Already signed in on this machine',
        instructions:
          'Kozmo uses the sign-in of OpenCode on this machine, for bots with a local computer.',
        unlocks: null,
        computerKinds: ['local'],
        acceptsPastedToken: false,
        guide: null,
      },
    ],
    local: {
      found: true,
      programs: ['opencode'],
      installHint: null,
    },
    worksWithoutSignIn: true,
    verifiedVersion: '1.19.6',
  },
  {
    id: 'pi',
    name: 'Pi',
    description:
      'A minimal coding agent for many model providers, including a Claude subscription. Always works with full autonomy.',
    homepage: 'https://github.com/earendil-works/pi',
    computerKinds: ['container', 'local'],
    signInMethods: ['subscription', 'api-key', 'local-login'],
    apiKeyLabel: 'Anthropic, OpenAI, OpenRouter or Gemini API key',
    apiKeyHelpUrl: null,
    models: [],
    defaultModel: null,
    needsAgentCommand: false,
    available: true,
    unavailableReason: null,
    autonomyLevels: {
      container: ['full'],
      local: ['full'],
    },
    connectionMethods: [
      {
        method: 'subscription',
        label: 'Claude subscription, ChatGPT plan or GitHub Copilot',
        instructions:
          'Choose an account, open the link it shows, sign in, then paste the code or enter it on the page.',
        unlocks: 'Claude Pro and Max, ChatGPT Plus and Pro, GitHub Copilot',
        computerKinds: ['container'],
        acceptsPastedToken: false,
        guide: 'terminal',
      },
      {
        method: 'api-key',
        label: 'Anthropic, OpenAI, OpenRouter or Gemini API key',
        instructions: 'Paste the key here.',
        unlocks: null,
        computerKinds: ['container', 'local'],
        acceptsPastedToken: false,
        guide: null,
      },
      {
        method: 'local-login',
        label: 'Already signed in on this machine',
        instructions:
          'Kozmo uses the sign-in of Pi on this machine, for bots with a local computer.',
        unlocks: null,
        computerKinds: ['local'],
        acceptsPastedToken: false,
        guide: null,
      },
    ],
    local: {
      found: false,
      programs: ['pi-acp', 'pi'],
      installHint:
        'Install Pi and its ACP adapter: npm install -g @earendil-works/pi-coding-agent pi-acp',
    },
    worksWithoutSignIn: false,
    verifiedVersion: '0.0.34 (Pi 1.5.2)',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    description:
      'Google’s coding agent. Works with a Google account (Google AI Pro or Ultra) or a Gemini API key.',
    homepage: 'https://github.com/google-gemini/gemini-cli',
    computerKinds: ['container', 'local'],
    signInMethods: ['subscription', 'api-key', 'local-login'],
    apiKeyLabel: 'Gemini API key',
    apiKeyHelpUrl: 'https://aistudio.google.com/apikey',
    models: [
      {
        id: 'auto',
        label: 'Auto',
        description: 'Gemini CLI picks the model for each task.',
      },
      {
        id: 'gemini-3.1-pro-preview',
        label: 'Gemini 3.1 Pro (preview)',
        description: null,
      },
      {
        id: 'gemini-3-flash-preview',
        label: 'Gemini 3 Flash (preview)',
        description: null,
      },
      {
        id: 'gemini-2.5-pro',
        label: 'Gemini 2.5 Pro',
        description: null,
      },
    ],
    defaultModel: null,
    needsAgentCommand: false,
    available: true,
    unavailableReason: null,
    autonomyLevels: {
      container: ['ask', 'auto-edit', 'full'],
      local: ['ask', 'auto-edit', 'full'],
    },
    connectionMethods: [
      {
        method: 'subscription',
        label: 'Google account',
        instructions:
          'Choose “Sign in with Google”, open the link, sign in and paste the authorization code into the terminal. Kozmo closes Gemini once you are signed in.',
        unlocks: 'Google AI Pro and Ultra, Gemini Code Assist',
        computerKinds: ['container'],
        acceptsPastedToken: false,
        guide: 'paste-code',
      },
      {
        method: 'api-key',
        label: 'Gemini API key',
        instructions: 'Create a key at https://aistudio.google.com/apikey and paste it here.',
        unlocks: null,
        computerKinds: ['container', 'local'],
        acceptsPastedToken: false,
        guide: null,
      },
      {
        method: 'local-login',
        label: 'Already signed in on this machine',
        instructions:
          'Kozmo uses the sign-in of Gemini CLI on this machine, for bots with a local computer.',
        unlocks: null,
        computerKinds: ['local'],
        acceptsPastedToken: false,
        guide: null,
      },
    ],
    local: {
      found: false,
      programs: ['gemini'],
      installHint: 'Install Gemini CLI: npm install -g @google/gemini-cli',
    },
    worksWithoutSignIn: false,
    verifiedVersion: '0.69.0',
  },
  {
    id: 'custom',
    name: 'Custom agent',
    description:
      'Any program that speaks the Agent Client Protocol. You give the command that starts it.',
    homepage: 'https://agentclientprotocol.com',
    computerKinds: ['local', 'container'],
    signInMethods: ['local-login'],
    apiKeyLabel: null,
    apiKeyHelpUrl: null,
    models: [],
    defaultModel: null,
    needsAgentCommand: true,
    available: true,
    unavailableReason: null,
    autonomyLevels: {
      container: ['ask', 'auto-edit', 'full'],
      local: ['ask', 'auto-edit', 'full'],
    },
    connectionMethods: [],
    local: null,
    worksWithoutSignIn: true,
    verifiedVersion: null,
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
