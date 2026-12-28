/**
 * Which of the session's words were read aloud, for the chat: they stay on screen.
 *
 * The chat folds short words written between steps ("I will look at the build log first") into the
 * turn's row of steps (fold-rows.ts isNarration). Read aloud, that line was heard and then nowhere
 * to be seen (2026-12-28, the user: "I cannot see the sentence you said"). Two ways to know it:
 *  · the message they answer was spoken: its row carries the `voice-reply` hint, so a reload and
 *    another device show the same;
 *  · this page read them aloud (`noteReadAloud`): a turn the session began by itself while voice
 *    mode was open, or the answer to a typed message.
 */
import { useSyncExternalStore } from 'react';

type VoiceRow = { hints?: ReadonlyArray<{ kind: string }>; requestedHints?: Record<string, unknown> };

/** The person said this message in voice mode: what the session writes to answer it is read aloud. */
export const saidByVoice = (m: VoiceRow): boolean => !!m.hints?.some((h) => h.kind === 'voice-reply') || !!m.requestedHints?.['voice-reply'];

/** The messages of each session this page read aloud. Replaced, never changed: a reader compares by identity. */
const read = new Map<string, ReadonlySet<string>>();
const NONE: ReadonlySet<string> = new Set();
/** The newest of a session: an older one's turn is far up the chat. */
const KEPT = 200;
const readers = new Set<() => void>();

export function noteReadAloud(sessionId: string, msgId: string): void {
  const before = read.get(sessionId) ?? NONE;
  if (before.has(msgId)) return;
  read.set(sessionId, new Set([...before, msgId].slice(-KEPT)));
  for (const told of readers) told();
}

const subscribe = (told: () => void) => { readers.add(told); return () => { readers.delete(told); }; };

export function useReadAloud(sessionId: string): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => read.get(sessionId) ?? NONE);
}
