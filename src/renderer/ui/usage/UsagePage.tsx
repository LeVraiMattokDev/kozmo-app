import { BarChart3, Pencil, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { UserError } from '../../../shared/errors';
import type { ModelPrice, Price, TokenTotals, UsageSummary } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { cx, formatCost, formatCount, plural } from '../../lib/format';
import { useApi, useKozmo } from '../../store/store';
import { useUi } from '../../store/ui';
import { Avatar } from '../bots/Avatar';
import { Button, IconButton } from '../primitives/Button';
import { Input, Segmented } from '../primitives/Form';
import { Modal } from '../primitives/Overlay';
import { EmptyState, ErrorState, Skeleton } from '../primitives/States';
import { PageHeader } from '../settings/PageHeader';

type Period = '7' | '30' | '90' | 'all';

const periods: readonly { value: Period; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All time' },
];

function tokensOf(t: TokenTotals): number {
  return t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens;
}

const dayLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return dayLabel.format(new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

function cost(amount: number): string {
  return formatCost(amount, 'USD');
}

/**
 * What the bots spent: tokens per day, per bot and per model, and what those tokens would have
 * cost at each provider's API prices. With a subscription nothing here is billed; the estimate
 * says what the same work would cost through the API.
 */
export default function UsagePage() {
  const api = useApi();
  const [period, setPeriod] = useState<Period>('30');
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [prices, setPrices] = useState<ModelPrice[]>([]);
  const [error, setError] = useState<UserError | null>(null);
  const [editing, setEditing] = useState<ModelPrice | null>(null);
  // Turns end while the page is open: the numbers follow.
  const turnsEnded = useKozmo((s) =>
    Object.values(s.latestTurn).reduce((n, t) => n + (t.endedAt ?? 0), 0),
  );

  const load = useCallback(async () => {
    try {
      const [nextSummary, nextPrices] = await Promise.all([
        api.invoke('usage.summary', { days: period === 'all' ? null : Number(period) }),
        api.invoke('usage.prices', {}),
      ]);
      setSummary(nextSummary);
      setPrices(nextPrices);
      setError(null);
    } catch (e) {
      setError(asUserError(e));
    }
  }, [api, period]);

  useEffect(() => {
    // Loads when the period changes or a turn ends; state is set once the answer arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load, turnsEnded]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader
        title="Usage"
        aside={
          <Segmented<Period>
            label="Period"
            size="sm"
            value={period}
            onChange={setPeriod}
            options={periods}
          />
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-[880px] flex-col gap-8 px-6 pt-8 pb-16">
          {error ? (
            <ErrorState error={error} title="The usage did not load" onRetry={load} />
          ) : summary === null ? (
            <div className="flex flex-col gap-3" role="status" aria-label="Loading usage">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-48 w-full" />
            </div>
          ) : summary.total.turns === 0 ? (
            <EmptyState icon={<BarChart3 size={22} aria-hidden />} title="Nothing spent yet">
              Once your bots have answered, their tokens and what they would have cost through the
              API show here.
            </EmptyState>
          ) : (
            <>
              <Headline summary={summary} />
              <Daily summary={summary} period={period} />
              <ByBot summary={summary} />
              <ByModel summary={summary} prices={prices} onEdit={setEditing} />
              <Prices prices={prices} onEdit={setEditing} />
            </>
          )}
        </div>
      </div>
      {editing ? (
        <PriceDialog
          entry={editing}
          onClose={() => setEditing(null)}
          onSaved={(next) => {
            setPrices(next);
            setEditing(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-line bg-surface px-4 py-3.5">
      <span className="text-xs font-medium text-fg-2">{label}</span>
      <span className="truncate text-2xl font-semibold tracking-[-0.02em] text-fg tabular-nums">
        {value}
      </span>
      {note ? <span className="truncate text-xs text-fg-3">{note}</span> : null}
    </div>
  );
}

function Headline({ summary }: { summary: UsageSummary }) {
  const { total } = summary;
  const reported = total.turns - total.unreportedTurns;
  return (
    <section className="flex flex-col gap-3" aria-label="Totals" data-testid="usage-totals">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile
          label="Estimated API cost"
          value={cost(total.estimatedCost)}
          note={
            total.unpricedTokens > 0
              ? `${formatCount(total.unpricedTokens)} tokens have no price`
              : 'at public API prices'
          }
        />
        <Tile
          label="Tokens"
          value={formatCount(tokensOf(total))}
          note={`${formatCount(total.cacheReadTokens)} read from cache`}
        />
        <Tile
          label="Input and output"
          value={`${formatCount(total.inputTokens + total.cacheWriteTokens)} / ${formatCount(total.outputTokens)}`}
          note="sent / written by the bots"
        />
        <Tile
          label="Replies"
          value={String(total.turns)}
          note={
            total.unreportedTurns > 0 ? `${reported} with token counts` : 'all with token counts'
          }
        />
      </div>
      <p className="max-w-[640px] text-xs text-fg-2">
        The cost is an estimate: the tokens each reply used, at the public API price of its model.
        With a subscription you are not billed this; it is what the same work would cost through the
        API.
        {total.unreportedTurns > 0
          ? ` ${plural(total.unreportedTurns, 'reply', 'replies')} came from an agent that does not report its tokens and ${total.unreportedTurns === 1 ? 'is' : 'are'} not counted.`
          : ''}
      </p>
    </section>
  );
}

/** One bar per day, tokens of the day. */
function Daily({ summary, period }: { summary: UsageSummary; period: Period }) {
  const days = useMemo(() => {
    const known = new Map(summary.byDay.map((d) => [d.day, d]));
    const first = summary.byDay[0]?.day;
    if (!first) return [];
    const span = period === 'all' ? null : Number(period);
    const end = new Date();
    end.setHours(0, 0, 0, 0);
    const start = new Date(end);
    if (span !== null) start.setDate(end.getDate() - (span - 1));
    else {
      const [y, m, d] = first.split('-').map(Number);
      start.setFullYear(y ?? 1970, (m ?? 1) - 1, d ?? 1);
    }
    const list: { day: string; totals: TokenTotals | null }[] = [];
    for (const at = new Date(start); at <= end && list.length < 400; at.setDate(at.getDate() + 1)) {
      const key = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
      list.push({ day: key, totals: known.get(key) ?? null });
    }
    return list;
  }, [summary, period]);
  const [hovered, setHovered] = useState<number | null>(null);
  const max = Math.max(1, ...days.map((d) => (d.totals ? tokensOf(d.totals) : 0)));
  const shown = hovered === null ? null : (days[hovered] ?? null);
  if (days.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-label="Tokens per day">
      <div className="flex items-baseline justify-between gap-4">
        <h2 className="text-sm font-semibold text-fg">Tokens per day</h2>
        <span className="text-xs text-fg-2 tabular-nums" aria-live="polite">
          {shown
            ? `${formatDay(shown.day)} · ${formatCount(shown.totals ? tokensOf(shown.totals) : 0)} tokens · ${cost(shown.totals?.estimatedCost ?? 0)}`
            : `Busiest day: ${formatCount(max)} tokens`}
        </span>
      </div>
      <div className="rounded-xl border border-line bg-surface px-4 pt-4 pb-2">
        <div
          className="flex h-36 items-end gap-[2px] border-b border-line"
          role="img"
          aria-label={`Tokens per day over ${plural(days.length, 'day')}`}
          onPointerLeave={() => setHovered(null)}
        >
          {days.map((d, index) => {
            const value = d.totals ? tokensOf(d.totals) : 0;
            return (
              <div
                key={d.day}
                className="group flex h-full min-w-0 flex-1 items-end"
                onPointerEnter={() => setHovered(index)}
                title={`${formatDay(d.day)}: ${formatCount(value)} tokens, ${cost(d.totals?.estimatedCost ?? 0)}`}
              >
                <div
                  className={cx(
                    'w-full rounded-t-[4px] transition-opacity duration-(--dur-fast)',
                    value === 0 ? 'bg-line' : 'bg-accent',
                    hovered !== null && hovered !== index ? 'opacity-45' : '',
                  )}
                  style={{ height: value === 0 ? 1 : `${Math.max(3, (value / max) * 100)}%` }}
                />
              </div>
            );
          })}
        </div>
        <div className="flex justify-between pt-1.5 text-2xs text-fg-3 tabular-nums">
          <span>{formatDay(days[0]?.day ?? '')}</span>
          {days.length > 2 ? (
            <span>{formatDay(days[Math.floor(days.length / 2)]?.day ?? '')}</span>
          ) : null}
          <span>{formatDay(days[days.length - 1]?.day ?? '')}</span>
        </div>
      </div>
    </section>
  );
}

function Bar({ share }: { share: number }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-sunken" aria-hidden>
      <div
        className="h-full rounded-full bg-accent"
        style={{ width: `${Math.max(share > 0 ? 2 : 0, Math.round(share * 100))}%` }}
      />
    </div>
  );
}

const cell = 'px-3 py-2.5 text-right text-sm tabular-nums text-fg whitespace-nowrap';
const headBase = 'px-3 py-2 text-xs font-medium text-fg-2 whitespace-nowrap';
const head = `${headBase} text-right`;
const headLeft = `${headBase} text-left`;

function ByBot({ summary }: { summary: UsageSummary }) {
  const bots = useKozmo((s) => s.bots);
  const max = Math.max(1, ...summary.byBot.map(tokensOf));
  return (
    <section className="flex flex-col gap-3" aria-label="By bot">
      <h2 className="text-sm font-semibold text-fg">By bot</h2>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full border-collapse" data-testid="usage-by-bot">
          <thead>
            <tr className="border-b border-line">
              <th className={headLeft}>Bot</th>
              <th className={`${headLeft} w-[30%]`}>Share</th>
              <th className={head}>Tokens</th>
              <th className={head}>Replies</th>
              <th className={head}>API cost</th>
            </tr>
          </thead>
          <tbody>
            {summary.byBot.map((row) => {
              const bot = bots[row.botId];
              return (
                <tr key={row.botId} className="border-b border-line last:border-b-0">
                  <td className="px-3 py-2.5">
                    <span className="flex min-w-0 items-center gap-2.5">
                      {bot ? <Avatar avatar={bot.avatar} size={22} animated={false} /> : null}
                      <span className="truncate text-sm font-medium text-fg">
                        {bot?.name ?? 'A deleted bot'}
                      </span>
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <Bar share={tokensOf(row) / max} />
                  </td>
                  <td className={cell}>{formatCount(tokensOf(row))}</td>
                  <td className={cell}>{row.turns}</td>
                  <td className={cell}>{cost(row.estimatedCost)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ByModel({
  summary,
  prices,
  onEdit,
}: {
  summary: UsageSummary;
  prices: readonly ModelPrice[];
  onEdit: (entry: ModelPrice) => void;
}) {
  const providers = useKozmo((s) => s.providers);
  const rows = summary.byModel.filter((row) => row.turns > row.unreportedTurns);
  if (rows.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-label="By model">
      <h2 className="text-sm font-semibold text-fg">By model</h2>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface">
        <table className="w-full border-collapse" data-testid="usage-by-model">
          <thead>
            <tr className="border-b border-line">
              <th className={headLeft}>Model</th>
              <th className={head}>Input</th>
              <th className={head}>Cache read</th>
              <th className={head}>Cache write</th>
              <th className={head}>Output</th>
              <th className={head}>API cost</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const entry = prices.find((p) => p.model === row.model);
              return (
                <tr
                  key={`${row.providerId}/${row.model}`}
                  className="border-b border-line last:border-b-0"
                >
                  <td className="px-3 py-2.5">
                    <span className="flex flex-col">
                      <span className="font-mono text-xs text-fg">
                        {row.model ?? 'Unknown model'}
                      </span>
                      <span className="text-2xs text-fg-3">
                        {providers.find((p) => p.id === row.providerId)?.name ?? row.providerId}
                      </span>
                    </span>
                  </td>
                  <td className={cell}>{formatCount(row.inputTokens)}</td>
                  <td className={cell}>{formatCount(row.cacheReadTokens)}</td>
                  <td className={cell}>{formatCount(row.cacheWriteTokens)}</td>
                  <td className={cell}>{formatCount(row.outputTokens)}</td>
                  <td className={cell}>
                    {row.priced ? (
                      cost(row.estimatedCost)
                    ) : entry ? (
                      <Button size="xs" onClick={() => onEdit(entry)}>
                        Set a price
                      </Button>
                    ) : (
                      <span className="text-fg-3">No price</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function perMillion(value: number): string {
  return `$${value < 1 ? value.toFixed(2).replace(/0$/, '') : String(Number(value.toFixed(2)))}`;
}

function Prices({
  prices,
  onEdit,
}: {
  prices: readonly ModelPrice[];
  onEdit: (entry: ModelPrice) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="flex flex-col gap-3" aria-label="API prices">
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-sm font-semibold text-fg">API prices</h2>
          <p className="text-xs text-fg-2">
            US dollars per million tokens. Providers change them: correct any that is out of date.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setOpen((shown) => !shown)}>
          {open ? 'Hide the prices' : `Show ${plural(prices.length, 'price')}`}
        </Button>
      </div>
      {open ? (
        <div className="overflow-x-auto rounded-xl border border-line bg-surface">
          <table className="w-full border-collapse" data-testid="usage-prices">
            <thead>
              <tr className="border-b border-line">
                <th className={headLeft}>Model</th>
                <th className={head}>Input</th>
                <th className={head}>Cache read</th>
                <th className={head}>Cache write</th>
                <th className={head}>Output</th>
                <th className={head} />
              </tr>
            </thead>
            <tbody>
              {prices.map((entry) => (
                <tr key={entry.model} className="border-b border-line last:border-b-0">
                  <td className="px-3 py-2">
                    <span className="flex flex-col">
                      <span className="font-mono text-xs text-fg">{entry.model}</span>
                      <span className="text-2xs text-fg-3">
                        {entry.origin === 'custom'
                          ? 'Your price'
                          : entry.origin === 'unknown'
                            ? 'No price known'
                            : entry.source}
                      </span>
                    </span>
                  </td>
                  {(['input', 'cacheRead', 'cacheWrite', 'output'] as const).map((key) => (
                    <td key={key} className={cell}>
                      {entry.price ? perMillion(entry.price[key]) : '—'}
                    </td>
                  ))}
                  <td className="px-2 py-2 text-right">
                    <IconButton
                      label={`Edit the price of ${entry.model}`}
                      size="xs"
                      onClick={() => onEdit(entry)}
                    >
                      <Pencil size={13} aria-hidden />
                    </IconButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

const priceFields: readonly { key: keyof Price; label: string }[] = [
  { key: 'input', label: 'Input' },
  { key: 'output', label: 'Output' },
  { key: 'cacheRead', label: 'Cache read' },
  { key: 'cacheWrite', label: 'Cache write' },
];

function PriceDialog({
  entry,
  onClose,
  onSaved,
}: {
  entry: ModelPrice;
  onClose: () => void;
  onSaved: (prices: ModelPrice[]) => void;
}) {
  const api = useApi();
  const toastError = useUi((s) => s.toastError);
  const [values, setValues] = useState<Record<keyof Price, string>>({
    input: entry.price ? String(entry.price.input) : '',
    output: entry.price ? String(entry.price.output) : '',
    cacheRead: entry.price ? String(entry.price.cacheRead) : '',
    cacheWrite: entry.price ? String(entry.price.cacheWrite) : '',
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const save = (price: Price | null): void => {
    setPending(true);
    api
      .invoke('usage.setPrice', { model: entry.model, price })
      .then(onSaved)
      .catch((e: unknown) => toastError(asUserError(e)))
      .finally(() => setPending(false));
  };
  const submit = (): void => {
    const parse = (text: string): number => Number(text.trim().replace(',', '.'));
    const input = parse(values.input);
    const output = parse(values.output);
    if (!values.input.trim() || !values.output.trim() || !(input >= 0) || !(output >= 0)) {
      setProblem('Give at least the input and output prices, as numbers.');
      return;
    }
    // Cache prices default to how most providers set them from the input price.
    const cacheRead = values.cacheRead.trim() ? parse(values.cacheRead) : input * 0.1;
    const cacheWrite = values.cacheWrite.trim() ? parse(values.cacheWrite) : input * 1.25;
    if (!(cacheRead >= 0) || !(cacheWrite >= 0)) {
      setProblem('Prices are numbers, for example 2.5.');
      return;
    }
    setProblem(null);
    save({ input, output, cacheRead, cacheWrite });
  };
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="API price"
      description={
        <>
          <span className="font-mono text-xs text-fg">{entry.model}</span>, in US dollars per
          million tokens.
        </>
      }
      size="sm"
      footer={
        <>
          {entry.origin === 'custom' ? (
            <Button
              variant="ghost"
              className="mr-auto"
              icon={<RotateCcw size={14} aria-hidden />}
              disabled={pending}
              onClick={() => save(null)}
            >
              Reset
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" pending={pending} onClick={submit}>
            Save price
          </Button>
        </>
      }
    >
      <form
        className="grid grid-cols-2 gap-3 pt-1"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {priceFields.map((field) => (
          <label key={field.key} className="flex flex-col gap-1.5 text-sm font-medium text-fg">
            {field.label}
            <Input
              inputMode="decimal"
              value={values[field.key]}
              placeholder={field.key.startsWith('cache') ? 'From the input price' : '0.00'}
              onChange={(e) => setValues((v) => ({ ...v, [field.key]: e.target.value }))}
            />
          </label>
        ))}
        {problem ? <p className="col-span-2 text-xs text-danger">{problem}</p> : null}
      </form>
    </Modal>
  );
}
