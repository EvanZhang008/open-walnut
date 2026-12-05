/**
 * The pure half of the live card (card-stream.ts, experiment threads_card_stream): which thread's
 * words a turn's messages hold so far, whether the stored card holds them already, and which
 * threads being written a list must lift into sight. No React, no socket: tests/web reads it.
 */
import { cardStreamParts } from '../../../../src/lib/card-stream';
import { replyIsCardIn, descriptionOf, type Described } from '../../../../src/core/org/thread-reply-view';
import { experimentalEnabled } from '@open-walnut/core';
import type { StreamState } from '@/cache/session-cache';
import type { OrgThread } from '@/api/org-threads';

/** One thread's words of the session's reply: `writing` while its end line has not come. */
export interface LiveCard { thread: string; words: string; writing: boolean }
export type LiveCards = ReadonlyMap<string, LiveCard>;

export const NONE: LiveCards = new Map();
/** How soon a delta is read (the chat's own text flush is 150 ms). */
export const STREAM_READ_MS = 150;
/** How long the words of a turn that ended stay with no stored card holding them. */
export const GRACE_MS = 20_000;

/** Main-lane text blocks from `from` on, each one message of the turn, oldest first. Pure. */
export function turnTexts(state: Pick<StreamState, 'blocks'>, from: number): string[] {
  const out: string[] = [];
  for (let i = Math.max(0, from); i < state.blocks.length; i++) {
    const b = state.blocks[i];
    if (b.type === 'text' && !b.parentToolUseId) out.push(b.content);
  }
  return out;
}

/** Each thread's words in these messages (a pair is one message's), the newest message winning. `ended`: no pair is still being written. Pure. */
export function liveCardsOf(texts: readonly string[], ended: boolean): LiveCards {
  const out = new Map<string, LiveCard>();
  for (const text of texts) {
    for (const p of cardStreamParts(text)) if (p.words) out.set(p.thread, { thread: p.thread, words: p.words, writing: !p.closed && !ended });
  }
  return out;
}

const flat = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
/** How long a stored text must be to count as the live words cut at the store's cap. */
const CUT_MIN = 200;

/** The stored card holds these words already: its description, or an answer under his message (cut at the cap counts). Pure. */
export function storedHolds(t: Pick<OrgThread, 'messages'> & Described, words: string): boolean {
  const live = flat(words);
  if (!live) return true;
  const same = (stored: string | undefined) => { const s = flat(stored); return !!s && (s === live || (s.length >= CUT_MIN && live.startsWith(s))); };
  return same(descriptionOf(t)) || t.messages.some((m) => same(m.answer?.text));
}

/** Whether the experiment is in force as the server reads it: the reply as the card too. */
export function cardStreamIn(flags: Parameters<typeof replyIsCardIn>[0]): boolean {
  return replyIsCardIn(flags) && experimentalEnabled(flags, 'threads_card_stream');
}


/**
 * The threads being written that the list keeps out of sight now (in progress, waiting to be
 * placed, a fold he has not opened): drawn at the top of the list while their words are written
 * (OrgThreads.tsx). `inSight`: the list shows it where it is. It stays lifted while its words are
 * live (GRACE_MS after the turn), its stored card taking their place there, so the words he watched
 * never drop into a fold the moment they are stored. A closed one is not lifted. Pure.
 */
export function liftedLive<T extends OrgThread>(threads: readonly T[], live: LiveCards, inSight: (t: T) => boolean): T[] {
  if (!live.size) return [];
  return threads.filter((t) => { const l = live.get(t.id); return !!l && !t.closed && !inSight(t); });
}

/** His message the words answer: the newest of his on the thread with no answer, or only holding words. Pure. */
export function answeredByLive(t: Pick<OrgThread, 'messages'>): { m: OrgThread['messages'][number]; n: number } | null {
  for (let i = t.messages.length - 1; i >= 0; i--) {
    const m = t.messages[i];
    if (m.via === 'letter') continue;
    if (!m.answer || m.answer.interim) return { m, n: i + 1 };
    return null;
  }
  return null;
}
