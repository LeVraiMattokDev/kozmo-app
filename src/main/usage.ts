/**
 * Token use and what it would have cost at API prices.
 *
 * Agents report the tokens of each turn (when they do); Kozmo keeps them with the turn. A cost
 * is an estimate: tokens multiplied by the model's public API price, whatever the bot is
 * actually billed through (a subscription costs the same however much it is used).
 */
import type { ModelPrice, Price, TokenTotals, Usage, UsageSummary } from '../shared/model';

/** Where a built-in price was read, and when. */
const ANTHROPIC = 'Anthropic API price list, read 2026-11-03';
const OPENAI = 'OpenAI API price as published by several price trackers, read 2026-11-20';
const GOOGLE =
  'Gemini API price (prompts up to 200K tokens) as published by price trackers, read 2026-11-20';

/**
 * Built-in prices in US dollars per million tokens, by model id. Only models whose price could
 * be sourced are listed: a model without a price is shown as such, never guessed. Where a
 * provider does not publish a cache price, reads count a tenth of the input price and writes
 * a quarter more than it, which is how Anthropic prices them.
 */
function price(input: number, output: number, cacheRead?: number): Price {
  return { input, output, cacheRead: cacheRead ?? input * 0.1, cacheWrite: input * 1.25 };
}

export const builtInPrices: Readonly<Record<string, { price: Price; source: string }>> = {
  'claude-fable-5-2': { price: price(8, 40, 0.2), source: ANTHROPIC },
  'claude-mythos-5-2': { price: price(8, 40, 0.2), source: ANTHROPIC },
  'claude-fable-5-1': { price: price(10, 50), source: ANTHROPIC },
  'claude-fable-5': { price: price(10, 50), source: ANTHROPIC },
  'claude-opus-5-5': { price: price(4, 20, 0.2), source: ANTHROPIC },
  'claude-opus-5': { price: price(5, 25), source: ANTHROPIC },
  'claude-opus-4-8': { price: price(5, 25), source: ANTHROPIC },
  'claude-opus-4-7': { price: price(5, 25), source: ANTHROPIC },
  'claude-opus-4-6': { price: price(5, 25), source: ANTHROPIC },
  'claude-sonnet-5-5': { price: price(2, 10, 0.1), source: ANTHROPIC },
  'claude-sonnet-5': { price: price(2, 10), source: ANTHROPIC },
  'claude-sonnet-4-6': { price: price(3, 15), source: ANTHROPIC },
  'claude-haiku-5-5': { price: price(0.1, 0.5), source: ANTHROPIC },
  'claude-haiku-4-5': { price: price(1, 5), source: ANTHROPIC },
  'gpt-5.5': { price: { input: 5, output: 30, cacheRead: 0.5, cacheWrite: 5 }, source: OPENAI },
  'gemini-3.1-pro-preview': {
    price: { input: 2, output: 12, cacheRead: 0.2, cacheWrite: 2 },
    source: GOOGLE,
  },
  'gemini-2.5-pro': {
    price: { input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 1.25 },
    source: GOOGLE,
  },
};

/** A model id as prices know it: lower case, without a context-size or date suffix. */
export function normaliseModel(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, '')
    .replace(/^(?:anthropic|openai|google)[./]/, '')
    .replace(/-\d{8}$/, '');
}

/**
 * Claude Code's short model names, when the agent did not name the exact model it used: each
 * is the current model of its family.
 */
const claudeAliases: Readonly<Record<string, string>> = {
  fable: 'claude-fable-5-2',
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
};

/** The model to price a turn with, from what was recorded with it. */
export function modelOf(usage: Pick<Usage, 'providerId' | 'model'> | null): string | null {
  if (!usage?.model) return null;
  const id = normaliseModel(usage.model);
  return usage.providerId === 'claude' ? (claudeAliases[id] ?? id) : id;
}

export function priceOf(
  model: string | null,
  custom: Readonly<Record<string, Price>>,
): ModelPrice | null {
  if (!model) return null;
  const id = normaliseModel(model);
  const own = custom[id];
  if (own) return { model: id, price: own, origin: 'custom', source: null };
  const builtIn = builtInPrices[id];
  if (builtIn)
    return { model: id, price: builtIn.price, origin: 'built-in', source: builtIn.source };
  return { model: id, price: null, origin: 'unknown', source: null };
}

export interface UsageRow {
  botId: string;
  startedAt: number;
  usage: Usage | null;
}

function empty(): TokenTotals {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    turns: 0,
    unreportedTurns: 0,
    estimatedCost: 0,
    unpricedTokens: 0,
  };
}

function localDay(timestamp: number): string {
  const date = new Date(timestamp);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** Adds one turn to a tally. */
function add(totals: TokenTotals, usage: Usage | null, price: Price | null): void {
  totals.turns += 1;
  const input = usage?.inputTokens ?? null;
  const output = usage?.outputTokens ?? null;
  if (input === null && output === null) {
    totals.unreportedTurns += 1;
    return;
  }
  const cacheRead = usage?.cacheReadTokens ?? 0;
  const cacheWrite = usage?.cacheWriteTokens ?? 0;
  totals.inputTokens += input ?? 0;
  totals.outputTokens += output ?? 0;
  totals.cacheReadTokens += cacheRead;
  totals.cacheWriteTokens += cacheWrite;
  if (price) {
    totals.estimatedCost +=
      ((input ?? 0) * price.input +
        (output ?? 0) * price.output +
        cacheRead * price.cacheRead +
        cacheWrite * price.cacheWrite) /
      1_000_000;
  } else {
    totals.unpricedTokens += (input ?? 0) + (output ?? 0) + cacheRead + cacheWrite;
  }
}

export function summarise(
  rows: readonly UsageRow[],
  custom: Readonly<Record<string, Price>>,
  since: number | null,
): UsageSummary {
  const total = empty();
  const bots = new Map<string, TokenTotals>();
  const models = new Map<
    string,
    TokenTotals & { providerId: string | null; model: string | null; priced: boolean }
  >();
  const days = new Map<string, TokenTotals>();
  for (const row of rows) {
    const modelPrice = priceOf(modelOf(row.usage), custom);
    const price = modelPrice?.price ?? null;
    add(total, row.usage, price);
    let bot = bots.get(row.botId);
    if (!bot) bots.set(row.botId, (bot = empty()));
    add(bot, row.usage, price);
    const day = localDay(row.startedAt);
    let ofDay = days.get(day);
    if (!ofDay) days.set(day, (ofDay = empty()));
    add(ofDay, row.usage, price);
    const providerId = row.usage?.providerId ?? null;
    const model = modelPrice?.model ?? null;
    const key = `${providerId ?? ''}\n${model ?? ''}`;
    let ofModel = models.get(key);
    if (!ofModel)
      models.set(key, (ofModel = { ...empty(), providerId, model, priced: price !== null }));
    add(ofModel, row.usage, price);
  }
  const spent = (t: TokenTotals): number =>
    t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens;
  return {
    since,
    total,
    byBot: [...bots].map(([botId, t]) => ({ ...t, botId })).sort((a, b) => spent(b) - spent(a)),
    byModel: [...models.values()].sort((a, b) => spent(b) - spent(a)),
    byDay: [...days].map(([day, t]) => ({ ...t, day })).sort((a, b) => a.day.localeCompare(b.day)),
  };
}

/** Every model with a price, plus the models seen in the usage that have none. */
export function listPrices(
  seenModels: readonly string[],
  custom: Readonly<Record<string, Price>>,
): ModelPrice[] {
  const ids = new Set<string>([
    ...seenModels.map(normaliseModel),
    ...Object.keys(custom),
    ...Object.keys(builtInPrices),
  ]);
  const seen = new Set(seenModels.map(normaliseModel));
  return [...ids]
    .map((id) => priceOf(id, custom))
    .filter((p): p is ModelPrice => p !== null)
    .sort(
      (a, b) =>
        Number(seen.has(b.model)) - Number(seen.has(a.model)) || a.model.localeCompare(b.model),
    );
}
