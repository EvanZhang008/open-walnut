/**
 * The replies as written that a chat's own open brings (its first screen and its whole read, asked
 * with `raw=1&written=1`: api/sessions.ts), on their way to the chat's reader of them
 * (components/sessions/written-replies.tsx).
 *
 * Why (2026-12-24): the reader asked for the same rows again after the open had them. A long
 * transcript's own read adds a window of older turns that the reader's tail read does not, so the
 * reader went on to an older page, and an open waited for a page nobody had scrolled to.
 *
 * The one way out of such an answer: its rows go on as every other read's (no assistant `rawText`,
 * no `asides`: a note written for the model alone is in no history cache, in memory or on disk), and
 * the answer as it came is held here for a chat's reader only, HOLD_MS at most, for the
 * HELD_SESSIONS newest sessions. Nothing here is stored.
 */
import { withoutAssistantRawText } from '@open-walnut/raw-reply';
import { experimentalOn } from '@/hooks/useExperimental';
import type { SessionHistoryMessage } from '@/types/session';

/** How long an answer is held for a chat that has not drawn its rows yet (a click's read comes before its chat). */
export const HOLD_MS = 30_000;
/** Sessions whose answers are held at once. */
export const HELD_SESSIONS = 4;

/**
 * One answer of an open, with its rows' raw fields. `asked`: its place in the order of what this page
 * asked (askOrder): lines written since are not in it. 0: a first screen, which may have been saved
 * any time before.
 */
export interface WrittenAnswer { rows: readonly SessionHistoryMessage[]; asked: number }
let order = 0;
/** The next number: a later ask has a higher one (a clock may stand still or go back). */
export const askOrder = (): number => ++order;
/** What a chat's reader sees: the answers held, the one asked last at the end, and whether one is on its way. */
export interface WrittenAnswers { list: readonly WrittenAnswer[]; waiting: boolean }

interface Entry { seen: WrittenAnswers; sent: number; timer?: ReturnType<typeof setTimeout> }
const NONE: WrittenAnswers = { list: [], waiting: false };
const entries = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
const tell = (sessionId: string) => { for (const listener of [...(listeners.get(sessionId) ?? [])]) listener(); };

function put(sessionId: string, entry: Entry, list: readonly WrittenAnswer[]): void {
  entry.seen = { list, waiting: entry.sent > 0 };
  if (list.length === 0 && entry.sent === 0) { clearTimeout(entry.timer); if (entries.get(sessionId) === entry) entries.delete(sessionId); }
  tell(sessionId);
}

/** Sessions whose chat drew its replies as thread cards when it was last on this page. */
const cardChats = new Set<string>();
const CARD_CHATS_MAX = 200;
/** A chat of the session reads its replies as written now, or does not (its reader says so as it draws). */
export function noteChatReadsWritten(sessionId: string, reads: boolean): void {
  cardChats.delete(sessionId);
  if (!reads) return;
  cardChats.add(sessionId);
  if (cardChats.size > CARD_CHATS_MAX) cardChats.delete(cardChats.values().next().value!);
}

/**
 * Whether the session's chat reads its replies as written, so that its open brings them. Hidden parts
 * in place are every chat's. Thread cards are a chat's own choice, plain until picked
 * (chat-cards-mode.ts), so only a chat that has said it draws them: a click on one not on this page
 * yet asks its first screen without, and its whole read, asked once the chat is there, brings them.
 */
export function chatReadsWritten(sessionId: string): boolean {
  return experimentalOn('chat_hidden_parts') || (experimentalOn('threads_chat_cards') && cardChats.has(sessionId));
}

/**
 * An open's read that asks for the written text was sent. Call what it returns once: with the
 * answer's rows, which gives them back as every other reader gets them, or with none (it failed).
 * `what`: `current`, the transcript's rows as they are now; `screen`, a first screen, which may be a
 * saved copy made while hidden parts were off (it then holds no aside at all: with them on it is held
 * only when some row has one); `stopgap`, rows shown while the host is asked or away, never held. The
 * reader reads the rows of an answer not held as it always did.
 */
export function writtenReadSent(sessionId: string): (rows: readonly SessionHistoryMessage[], what: 'current' | 'screen' | 'stopgap') => SessionHistoryMessage[] {
  const entry: Entry = entries.get(sessionId) ?? { seen: NONE, sent: 0 };
  entries.delete(sessionId);
  entries.set(sessionId, entry);
  entry.sent++;
  const asked = askOrder();
  put(sessionId, entry, entry.seen.list);
  return (rows, what) => {
    entry.sent--;
    const usable = rows.length > 0 && (what === 'current' || (what === 'screen' && (!experimentalOn('chat_hidden_parts') || rows.some((m) => m.asides?.length))));
    // Dropped meanwhile (forgetWrittenAnswers): the transcript was rewritten since it was asked.
    if (entries.get(sessionId) === entry) {
      if (usable) {
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => put(sessionId, entry, []), HOLD_MS);
      }
      put(sessionId, entry, usable ? [...entry.seen.list, { rows, asked: what === 'screen' ? 0 : asked }].sort((a, b) => a.asked - b.asked).slice(-2) : entry.seen.list);
      for (const [sid, old] of entries) {
        if (entries.size <= HELD_SESSIONS) break;
        if (old !== entry && old.sent === 0) put(sid, old, []);
      }
    }
    return withoutAssistantRawText(rows);
  };
}

/** The session's answers as they stand now. */
export function writtenAnswersOf(sessionId: string): WrittenAnswers {
  return entries.get(sessionId)?.seen ?? NONE;
}

/**
 * Told when the session's answers change: one went out, came in, or its time was up. A listener, not a
 * store its chat draws from: most of these change nothing the chat shows, and each would draw it whole.
 */
export function onWrittenAnswers(sessionId: string, listener: () => void): () => void {
  const mine = listeners.get(sessionId) ?? new Set();
  listeners.set(sessionId, mine);
  mine.add(listener);
  return () => { mine.delete(listener); if (mine.size === 0 && listeners.get(sessionId) === mine) listeners.delete(sessionId); };
}

/** The session's transcript was rewritten in place: what it holds goes, and what is on its way is not held. Every session's with none named. */
export function forgetWrittenAnswers(sessionId?: string): void {
  for (const sid of sessionId === undefined ? [...entries.keys()] : [sessionId]) {
    const entry = entries.get(sid);
    if (!entry) continue;
    clearTimeout(entry.timer);
    entries.delete(sid);
    tell(sid);
  }
}
