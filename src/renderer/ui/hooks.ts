import { useEffect, useState, useSyncExternalStore } from 'react';
import { isTurnFinished } from '../../shared/model';
import { possessive } from '../lib/format';
import { useKozmo } from '../store/store';
import type { AvatarMood } from './bots/Avatar';
import type { Tone } from './primitives/States';

export interface BotStatus {
  mood: AvatarMood;
  /** Short state, `null` when there is nothing to say (idle and ready). */
  label: string | null;
  tone: Tone;
  attention: boolean;
}

/**
 * What a bot is doing, in one word or two, from its activity, its computer and its
 * connection. The selector returns a string key so components re-render only on change.
 */
export function useBotStatus(botId: string): BotStatus {
  const key = useKozmo((s) => {
    const activity = s.activity[botId]?.state ?? 'idle';
    if (activity === 'waiting') return 'waiting';
    if (activity === 'working') return 'working';
    const bot = s.bots[botId];
    const computer = bot ? s.computers[bot.computerId] : undefined;
    if (computer?.state === 'error') return 'computer-error';
    if (computer?.state === 'creating') return 'creating';
    if (computer?.state === 'starting') return 'starting';
    const connection = bot ? s.connections[bot.providerId] : undefined;
    if (connection && connection.state !== 'connected' && connection.state !== 'checking')
      return 'disconnected';
    return 'idle';
  });
  return statusFor(key);
}

function statusFor(key: string): BotStatus {
  switch (key) {
    case 'waiting':
      return { mood: 'waiting', label: 'Waiting for you', tone: 'warning', attention: true };
    case 'working':
      return { mood: 'working', label: 'Working', tone: 'accent', attention: false };
    case 'computer-error':
      return { mood: 'error', label: 'Computer problem', tone: 'danger', attention: true };
    case 'creating':
      return { mood: 'idle', label: 'Preparing computer', tone: 'neutral', attention: false };
    case 'starting':
      return { mood: 'idle', label: 'Starting computer', tone: 'neutral', attention: false };
    case 'disconnected':
      return { mood: 'idle', label: 'Not connected', tone: 'neutral', attention: false };
    default:
      return { mood: 'idle', label: null, tone: 'neutral', attention: false };
  }
}

/** True when any conversation of the bot has a reply the person has not seen. */
export function useBotUnread(botId: string): boolean {
  return useKozmo((s) => {
    const list = s.conversationsByBot[botId];
    if (!list) return false;
    for (const id of list) if (s.unread[id] && id !== s.selectedConversationId) return true;
    return false;
  });
}

export function useTurnBusy(conversationId: string | null): boolean {
  return useKozmo((s) => {
    if (!conversationId) return false;
    const turn = s.latestTurn[conversationId];
    return turn !== undefined && !isTurnFinished(turn.state);
  });
}

export function useBotName(botId: string | null | undefined): string {
  return useKozmo((s) => (botId ? (s.bots[botId]?.name ?? 'Bot') : 'Bot'));
}

export function computerTitle(name: string): string {
  return `${possessive(name)} computer`;
}

const queries = new Map<string, MediaQueryList>();
function getQuery(query: string): MediaQueryList | null {
  if (typeof matchMedia !== 'function') return null;
  let list = queries.get(query);
  if (!list) {
    list = matchMedia(query);
    queries.set(query, list);
  }
  return list;
}

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = getQuery(query);
      list?.addEventListener('change', onChange);
      return () => list?.removeEventListener('change', onChange);
    },
    () => getQuery(query)?.matches ?? false,
    () => false,
  );
}

/** Re-renders every `ms` while `active`, for relative times and elapsed counters. */
export function useNow(ms: number, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms, active]);
  return now;
}
