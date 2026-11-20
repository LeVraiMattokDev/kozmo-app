import { describe, expect, it } from 'vitest';
import { UsageSchema, type Usage } from '../../../src/shared/model';
import {
  builtInPrices,
  listPrices,
  normaliseModel,
  priceOf,
  summarise,
} from '../../../src/main/usage';

function usage(patch: Partial<Usage>): Usage {
  return UsageSchema.parse({
    contextUsed: null,
    contextSize: null,
    costAmount: null,
    costCurrency: null,
    ...patch,
  });
}

const day = (y: number, m: number, d: number, h = 12): number => new Date(y, m - 1, d, h).getTime();

describe('usage', () => {
  it('reads usage stored before tokens were kept', () => {
    const old = UsageSchema.parse({
      contextUsed: 10,
      contextSize: 200,
      costAmount: null,
      costCurrency: null,
    });
    expect(old.inputTokens).toBeNull();
    expect(old.model).toBeNull();
  });

  it('knows a model by its id, whatever suffix an agent adds', () => {
    expect(normaliseModel('claude-opus-5-5[1m]')).toBe('claude-opus-5-5');
    expect(normaliseModel('Claude-Sonnet-5-5-20260901')).toBe('claude-sonnet-5-5');
    expect(normaliseModel('anthropic/claude-haiku-5-5')).toBe('claude-haiku-5-5');
    expect(priceOf('claude-opus-5-5[1m]', {})?.price).toEqual(
      builtInPrices['claude-opus-5-5']?.price,
    );
  });

  it('prices a turn from its tokens: input, output and both sides of the cache', () => {
    const summary = summarise(
      [
        {
          botId: 'a',
          startedAt: day(2026, 11, 19),
          usage: usage({
            inputTokens: 1_000_000,
            outputTokens: 100_000,
            cacheReadTokens: 2_000_000,
            cacheWriteTokens: 400_000,
            providerId: 'claude',
            model: 'claude-opus-5-5',
          }),
        },
      ],
      {},
      null,
    );
    // 1M × $4 + 0.1M × $20 + 2M × $0.20 + 0.4M × $5
    expect(summary.total.estimatedCost).toBeCloseTo(4 + 2 + 0.4 + 2, 6);
    expect(summary.total.unpricedTokens).toBe(0);
    expect(summary.byModel).toMatchObject([{ model: 'claude-opus-5-5', priced: true, turns: 1 }]);
  });

  it('never guesses: a model without a price is counted in tokens and left out of the cost', () => {
    const rows = [
      {
        botId: 'a',
        startedAt: day(2026, 11, 19),
        usage: usage({ inputTokens: 500, outputTokens: 100, providerId: 'x', model: 'mystery-1' }),
      },
    ];
    const summary = summarise(rows, {}, null);
    expect(summary.total.estimatedCost).toBe(0);
    expect(summary.total.unpricedTokens).toBe(600);
    expect(summary.byModel[0]?.priced).toBe(false);
    // The person's own price is used once set.
    const custom = { 'mystery-1': { input: 10, output: 20, cacheRead: 1, cacheWrite: 12.5 } };
    expect(summarise(rows, custom, null).total.estimatedCost).toBeCloseTo(
      (500 * 10 + 100 * 20) / 1e6,
      9,
    );
    expect(priceOf('mystery-1', custom)?.origin).toBe('custom');
  });

  it('counts replies whose agent reported no tokens apart', () => {
    const summary = summarise(
      [
        { botId: 'a', startedAt: day(2026, 11, 19), usage: null },
        { botId: 'a', startedAt: day(2026, 11, 19), usage: usage({ contextUsed: 9 }) },
        {
          botId: 'b',
          startedAt: day(2026, 11, 20),
          usage: usage({ inputTokens: 10, outputTokens: 5, model: 'claude-haiku-5-5' }),
        },
      ],
      {},
      null,
    );
    expect(summary.total).toMatchObject({ turns: 3, unreportedTurns: 2, inputTokens: 10 });
    expect(summary.byBot.map((b) => b.botId)).toEqual(['b', 'a']);
    expect(summary.byDay.map((d) => d.day)).toEqual(['2026-11-19', '2026-11-20']);
  });

  it('lists the models in use first, then every model with a price', () => {
    const prices = listPrices(['mystery-1'], {});
    expect(prices[0]).toMatchObject({ model: 'mystery-1', origin: 'unknown', price: null });
    expect(prices.some((p) => p.model === 'claude-opus-5-5' && p.origin === 'built-in')).toBe(true);
  });
});
