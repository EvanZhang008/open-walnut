/** What became of a voice he sent on a thread, for every place that says so. */
import { useSyncExternalStore } from 'react';
import { keptWrites, onKeptChange, type KeptWrite } from '@/api/kept-writes';

const lastVoice = (thread: string): KeptWrite | undefined => keptWrites().filter((x) => x.thread === thread && x.voice).pop();

/** The threads a voice of his is on its way to, not words yet. */
export const voicesOnWay = (): string[] => [...new Set(keptWrites().flatMap((w) => (w.thread && w.voice && !w.unheard && !w.refused ? [w.thread] : [])))];

/** Still on its way to being words, or not heard; none: it went, or he typed. */
export function useVoiceSent(thread: string | undefined): 'way' | 'unheard' | '' {
  const now = () => { const w = thread ? lastVoice(thread) : undefined; return !w ? '' : w.unheard ? 'unheard' : 'way'; };
  return useSyncExternalStore(onKeptChange, now, now);
}
