/**
 * When routines run. Times of day are local time: "every day at 09:00" means nine on the
 * person's clock, also across a change of daylight saving time.
 */
import type { RoutineSchedule } from '../../shared/model';

const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** The first run strictly after `after`. */
export function nextRun(schedule: RoutineSchedule, after: number): number {
  if (schedule.kind === 'interval') return after + schedule.minutes * 60_000;
  const [hours, minutes] = schedule.time.split(':').map(Number);
  const candidate = new Date(after);
  candidate.setHours(hours ?? 0, minutes ?? 0, 0, 0);
  // At most a week ahead: one of the next eight days is an allowed day after `after`.
  for (let i = 0; i < 8; i++) {
    const allowed = schedule.days.length === 0 || schedule.days.includes(candidate.getDay());
    if (allowed && candidate.getTime() > after) return candidate.getTime();
    candidate.setDate(candidate.getDate() + 1);
    candidate.setHours(hours ?? 0, minutes ?? 0, 0, 0);
  }
  return after + 86_400_000;
}

/** "Every day at 09:00", "Mon, Wed and Fri at 18:30", "Every 30 minutes". */
export function describeSchedule(schedule: RoutineSchedule): string {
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

function parseTime(text: string): string | null {
  const match = /^(\d{1,2})(?::|h)?(\d{2})?\s*(am|pm)?$/i.exec(text.trim());
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = Number(match[2] ?? '0');
  const half = match[3]?.toLowerCase();
  if (half === 'pm' && hours < 12) hours += 12;
  if (half === 'am' && hours === 12) hours = 0;
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

function parseDays(text: string): number[] | null {
  const days: number[] = [];
  for (const word of text
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean)) {
    const index = dayNames.findIndex((d) => word.startsWith(d));
    if (index === -1) return null;
    if (!days.includes(index)) days.push(index);
  }
  return days.length > 0 ? days.sort((a, b) => a - b) : null;
}

/**
 * A schedule from the words of the `kozmo routine add` command: `every` is `hourly`, `daily`,
 * `weekdays`, `weekly` or "N minutes|hours|days"; `at` a time of day; `on` week days.
 * Returns a sentence saying what is wrong when it cannot be understood.
 */
export function parseSchedule(
  words: { every?: string | undefined; at?: string | undefined; on?: string | undefined },
  now: number,
): RoutineSchedule | string {
  const every = (words.every ?? (words.at || words.on ? 'daily' : '')).trim().toLowerCase();
  if (!every)
    return 'Say when it runs, for example --every daily --at 09:00 or --every "30 minutes".';
  const time = words.at === undefined ? '09:00' : parseTime(words.at);
  if (time === null) return `"${words.at ?? ''}" is not a time of day. Use for example --at 09:00.`;
  const on = words.on === undefined ? undefined : parseDays(words.on);
  if (on === null)
    return `"${words.on ?? ''}" is not a list of days. Use for example --on mon,thu.`;
  const amount = /^(\d+)\s*(m|min|mins|minute|minutes|h|hour|hours|d|day|days)$/.exec(every);
  if (amount) {
    const unit = amount[2] ?? 'm';
    const minutes =
      Number(amount[1]) * (unit.startsWith('h') ? 60 : unit.startsWith('d') ? 1440 : 1);
    if (minutes < 5) return 'A routine cannot run more often than every 5 minutes.';
    if (minutes > 10_080) return 'A routine runs at least once a week.';
    return { kind: 'interval', minutes };
  }
  switch (every) {
    case 'hourly':
    case 'hour':
      return { kind: 'interval', minutes: 60 };
    case 'daily':
    case 'day':
      return { kind: 'daily', time, days: on ?? [] };
    case 'weekdays':
    case 'weekday':
      return { kind: 'daily', time, days: [1, 2, 3, 4, 5] };
    case 'weekly':
    case 'week':
      return { kind: 'daily', time, days: on ?? [new Date(now).getDay()] };
    default:
      return `"${every}" is not a schedule. Use hourly, daily, weekdays, weekly, or for example "30 minutes".`;
  }
}
