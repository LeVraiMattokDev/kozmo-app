import { CalendarClock, Pause, Pencil, Play, Plus, Trash2, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { UserError } from '../../../shared/errors';
import type { Bot, Routine, RoutineSchedule } from '../../../shared/model';
import { asUserError } from '../../lib/errors';
import { cx, formatRelative } from '../../lib/format';
import { useApi, useKozmo, useKozmoStore } from '../../store/store';
import { useUi } from '../../store/ui';
import { Button, IconButton } from '../primitives/Button';
import { Field, Input, Segmented, Textarea } from '../primitives/Form';
import { Confirm } from '../primitives/Overlay';
import { Callout, EmptyState, Pill } from '../primitives/States';

const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
/** Monday first, as most calendars are read. */
const dayOrder = [1, 2, 3, 4, 5, 6, 0] as const;

/** A schedule in words (the same wording as the core's). */
export function scheduleLabel(schedule: RoutineSchedule): string {
  if (schedule.kind === 'interval') {
    const { minutes } = schedule;
    if (minutes % 1440 === 0)
      return minutes === 1440 ? 'Every 24 hours' : `Every ${minutes / 1440} days`;
    if (minutes % 60 === 0) return minutes === 60 ? 'Every hour' : `Every ${minutes / 60} hours`;
    return `Every ${minutes} minutes`;
  }
  const days = [...new Set(schedule.days)].sort((a, b) => a - b);
  if (days.length === 0 || days.length === 7) return `Every day at ${schedule.time}`;
  if (days.join() === '1,2,3,4,5') return `Weekdays at ${schedule.time}`;
  if (days.join() === '0,6') return `Weekends at ${schedule.time}`;
  const names = days.map((d) => dayLabels[d] ?? '');
  const list =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${list} at ${schedule.time}`;
}

const statusTone = {
  running: 'accent',
  completed: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  skipped: 'neutral',
} as const;

const statusLabel = {
  running: 'Running',
  completed: 'Went well',
  failed: 'Failed',
  cancelled: 'Stopped',
  skipped: 'Skipped',
} as const;

/** A bot's routines: what it does by itself, and when. */
export function RoutinesTab({
  bot,
  onOpenConversation,
}: {
  bot: Bot;
  onOpenConversation: () => void;
}) {
  const api = useApi();
  const store = useKozmoStore();
  const toastError = useUi((s) => s.toastError);
  const all = useKozmo((s) => s.routines);
  const routines = useMemo(
    () =>
      Object.values(all)
        .filter((r) => r.botId === bot.id)
        .sort((a, b) => a.createdAt - b.createdAt),
    [all, bot.id],
  );
  const [editing, setEditing] = useState<Routine | 'new' | null>(null);
  const [removing, setRemoving] = useState<Routine | null>(null);
  const fail = (e: unknown): void => toastError(asUserError(e));

  if (editing !== null)
    return (
      <RoutineForm
        bot={bot}
        routine={editing === 'new' ? null : editing}
        onDone={() => setEditing(null)}
      />
    );

  return (
    <div className="flex flex-col gap-4" data-testid="routines">
      <div className="flex items-start justify-between gap-4">
        <p className="max-w-[520px] text-sm text-fg-2">
          Work {bot.name} does by itself on a schedule. Each routine has its own conversation.
          Routines run while Kozmo is open; one whose time passed while it was closed runs when you
          open it again. You can also ask {bot.name} to set one up.
        </p>
        <Button
          variant="primary"
          icon={<Plus size={14} aria-hidden />}
          onClick={() => setEditing('new')}
        >
          New routine
        </Button>
      </div>
      {routines.length === 0 ? (
        <EmptyState
          size="sm"
          icon={<CalendarClock size={22} aria-hidden />}
          title="No routines yet"
          className="rounded-xl border border-line"
        >
          For example: every morning at nine, read the overnight alerts and summarise them.
        </EmptyState>
      ) : (
        <ul className="flex flex-col gap-2" aria-label={`Routines of ${bot.name}`}>
          {routines.map((routine) => (
            <li
              key={routine.id}
              className="flex items-start gap-3 rounded-xl border border-line bg-surface p-3.5"
              data-testid="routine"
            >
              <span
                className={cx(
                  'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg',
                  routine.enabled ? 'bg-accent-soft text-accent-text' : 'bg-sunken text-fg-3',
                )}
              >
                <CalendarClock size={16} aria-hidden />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-semibold text-fg">{routine.name}</span>
                  {routine.enabled ? null : <Pill>Paused</Pill>}
                  {routine.lastStatus ? (
                    <Pill tone={statusTone[routine.lastStatus]}>
                      {statusLabel[routine.lastStatus]}
                    </Pill>
                  ) : null}
                </div>
                <span className="text-xs text-fg-2">
                  {scheduleLabel(routine.schedule)}
                  {routine.enabled && routine.nextRunAt
                    ? ` · next ${formatRelative(routine.nextRunAt)}`
                    : ''}
                  {routine.lastRunAt ? ` · last ran ${formatRelative(routine.lastRunAt)}` : ''}
                  {routine.createdByBotId ? ' · set up by a bot' : ''}
                </span>
                <p className="line-clamp-2 text-sm text-fg-2">{routine.prompt}</p>
                {routine.conversationId ? (
                  <button
                    type="button"
                    className="self-start text-xs text-accent-text underline underline-offset-2"
                    onClick={() => {
                      const conversationId = routine.conversationId;
                      if (!conversationId) return;
                      onOpenConversation();
                      useUi.getState().setView('chat');
                      void store
                        .getState()
                        .selectBot(bot.id)
                        .then(() => store.getState().selectConversation(conversationId));
                    }}
                  >
                    Open its conversation
                  </button>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                <IconButton
                  label="Run now"
                  size="sm"
                  disabled={routine.lastStatus === 'running'}
                  onClick={() =>
                    void api.invoke('routines.run', { routineId: routine.id }).catch(fail)
                  }
                >
                  <Zap size={14} aria-hidden />
                </IconButton>
                <IconButton
                  label={routine.enabled ? 'Pause' : 'Resume'}
                  size="sm"
                  onClick={() =>
                    void api
                      .invoke('routines.update', {
                        routineId: routine.id,
                        patch: { enabled: !routine.enabled },
                      })
                      .catch(fail)
                  }
                >
                  {routine.enabled ? (
                    <Pause size={14} aria-hidden />
                  ) : (
                    <Play size={14} aria-hidden />
                  )}
                </IconButton>
                <IconButton label="Edit" size="sm" onClick={() => setEditing(routine)}>
                  <Pencil size={14} aria-hidden />
                </IconButton>
                <IconButton label="Delete" size="sm" onClick={() => setRemoving(routine)}>
                  <Trash2 size={14} aria-hidden />
                </IconButton>
              </div>
            </li>
          ))}
        </ul>
      )}
      <Confirm
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={`Delete the routine “${removing?.name ?? ''}”?`}
        description="It stops running. The conversation of its past runs is kept."
        confirmLabel="Delete routine"
        onConfirm={() =>
          removing
            ? api.invoke('routines.delete', { routineId: removing.id }).catch(fail)
            : undefined
        }
      />
    </div>
  );
}

type Rhythm = 'daily' | 'interval';

function RoutineForm({
  bot,
  routine,
  onDone,
}: {
  bot: Bot;
  routine: Routine | null;
  onDone: () => void;
}) {
  const api = useApi();
  const initial = routine?.schedule ?? { kind: 'daily' as const, time: '09:00', days: [] };
  const [name, setName] = useState(routine?.name ?? '');
  const [prompt, setPrompt] = useState(routine?.prompt ?? '');
  const [rhythm, setRhythm] = useState<Rhythm>(initial.kind);
  const [time, setTime] = useState(initial.kind === 'daily' ? initial.time : '09:00');
  const [days, setDays] = useState<number[]>(initial.kind === 'daily' ? initial.days : []);
  const [every, setEvery] = useState(
    initial.kind === 'interval'
      ? initial.minutes % 60 === 0
        ? String(initial.minutes / 60)
        : String(initial.minutes)
      : '1',
  );
  const [unit, setUnit] = useState<'minutes' | 'hours'>(
    initial.kind === 'interval' && initial.minutes % 60 !== 0 ? 'minutes' : 'hours',
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [failure, setFailure] = useState<UserError | null>(null);
  const [pending, setPending] = useState(false);

  const schedule = (): RoutineSchedule | string => {
    if (rhythm === 'daily') {
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))
        return 'Give a time of day, for example 09:00.';
      return { kind: 'daily', time, days: [...days].sort((a, b) => a - b) };
    }
    const amount = Number(every);
    if (!Number.isInteger(amount) || amount < 1) return 'Give a whole number.';
    const minutes = amount * (unit === 'hours' ? 60 : 1);
    if (minutes < 5) return 'A routine cannot run more often than every 5 minutes.';
    if (minutes > 10_080) return 'A routine runs at least once a week.';
    return { kind: 'interval', minutes };
  };

  const submit = (): void => {
    if (!name.trim()) {
      setProblem('Give the routine a name.');
      return;
    }
    if (!prompt.trim()) {
      setProblem(`Say what ${bot.name} should do each time.`);
      return;
    }
    const next = schedule();
    if (typeof next === 'string') {
      setProblem(next);
      return;
    }
    setProblem(null);
    setFailure(null);
    setPending(true);
    const call = routine
      ? api.invoke('routines.update', {
          routineId: routine.id,
          patch: { name: name.trim(), prompt: prompt.trim(), schedule: next },
        })
      : api.invoke('routines.create', {
          botId: bot.id,
          name: name.trim(),
          prompt: prompt.trim(),
          schedule: next,
          enabled: true,
        });
    call
      .then(onDone)
      .catch((e: unknown) => setFailure(asUserError(e)))
      .finally(() => setPending(false));
  };

  const preview = schedule();
  return (
    <form
      className="flex flex-col gap-5"
      data-testid="routine-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {failure ? (
        <Callout tone="danger" title="The routine was not saved">
          {failure.message}
        </Callout>
      ) : null}
      <Field label="Name">
        {(props) => (
          <Input
            {...props}
            value={name}
            maxLength={80}
            autoFocus
            placeholder="Morning report"
            onChange={(e) => setName(e.target.value)}
          />
        )}
      </Field>
      <Field label={`What ${bot.name} does each time`}>
        {(props) => (
          <Textarea
            {...props}
            rows={4}
            value={prompt}
            maxLength={20_000}
            placeholder="Read the overnight alerts, summarise what needs attention, and write it to reports/today.md."
            onChange={(e) => setPrompt(e.target.value)}
          />
        )}
      </Field>
      <div className="flex flex-col gap-3">
        <span className="text-sm font-medium text-fg">When</span>
        <div>
          <Segmented<Rhythm>
            label="When it runs"
            value={rhythm}
            onChange={setRhythm}
            options={[
              { value: 'daily', label: 'At a time of day' },
              { value: 'interval', label: 'Every so often' },
            ]}
          />
        </div>
        {rhythm === 'daily' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Input
              type="time"
              aria-label="Time of day"
              style={{ width: 132 }}
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
            <div className="flex flex-wrap gap-1" role="group" aria-label="Days">
              {dayOrder.map((day) => {
                const on = days.length === 0 || days.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      setDays((current) => {
                        // No day chosen means every day: the first click picks out one day.
                        const chosen = current.length === 0 ? [...dayOrder] : current;
                        const next = chosen.includes(day)
                          ? chosen.filter((d) => d !== day)
                          : [...chosen, day];
                        return next.length === 7 || next.length === 0 ? [] : next;
                      })
                    }
                    className={cx(
                      'h-ctl-sm w-11 rounded-md border text-xs font-medium transition-colors duration-(--dur-fast)',
                      on
                        ? 'border-accent bg-accent-soft text-fg'
                        : 'border-line bg-surface text-fg-3 hover:text-fg',
                    )}
                  >
                    {dayLabels[day]}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-sm text-fg-2">
            Every
            <Input
              aria-label="How many"
              inputMode="numeric"
              className="w-[72px]"
              value={every}
              onChange={(e) => setEvery(e.target.value)}
            />
            <Segmented<'minutes' | 'hours'>
              label="Unit"
              value={unit}
              onChange={setUnit}
              options={[
                { value: 'minutes', label: 'minutes' },
                { value: 'hours', label: 'hours' },
              ]}
            />
          </div>
        )}
        <p className="text-xs text-fg-2">
          {typeof preview === 'string'
            ? preview
            : `${scheduleLabel(preview)}, while Kozmo is open.`}
        </p>
      </div>
      {problem ? <p className="text-sm text-danger">{problem}</p> : null}
      <div className="sticky bottom-0 -mx-6 -mb-5 flex items-center justify-end gap-2 border-t border-line bg-raised px-6 py-3">
        <Button variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" pending={pending}>
          {routine ? 'Save routine' : 'Create routine'}
        </Button>
      </div>
    </form>
  );
}
