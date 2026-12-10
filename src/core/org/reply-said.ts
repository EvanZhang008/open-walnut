/**
 * What a card line says of its reply (experiment threads_reply_said, reply-said-switch.ts): the kind
 * the agent gave it and the requests it names, so the requests layer (thread-requests-replies.ts
 * fileReplies) takes the agent's word in place of its guess (answerKind: interim words over 120
 * characters are news, under it holding words).
 *
 * Built once per line when a turn's lines are read (reply-card.ts, reply-card-decision.ts) and passed
 * with every write the line makes, through each door's own options (threads-store.ts WriteOpts.said:
 * setThreadAnswers, writeOwnThreads, patchThread), so a door that does not pass it files by today's
 * rule, never by a stale word (tests/core/org/reply-said-doors-guard.test.ts). The store reads it only
 * with the switch on; a write that carries none (a status question's line, a thread_update op, the
 * switch off) files exactly as before.
 *
 * A line's state="update" (news for him, the work goes on) is read as working by the parser itself
 * (lib/card-tag.ts, CardTag `update`), so every older consumer of a line (the status lines, the held
 * cards of the Stop check, the interim parts) treats it as holding words; only its kind here, and the
 * part's description (reply-part.ts partWords: never bare), read the word.
 *
 * The places (`reqs` from continues, `replaces`) are checked by the server at each write against the
 * thread as it is (thread-requests-said.ts validateSaid) and applied there. A place it refuses is
 * noted on the line's word (noteSaidRefused, by the store), and the turn's end takes those notes once
 * (takeSaidRefused) and tells them to the session (reply-card.ts, reply-card-told.ts). A line's word
 * is one object per line, whichever door builds it (saidOfLine keeps it per line), so the note a
 * close's or a decision's own write leaves is the turn's end's too.
 */
import type { CardTag } from '../../lib/card-tag.js';
import type { ReplyKind } from './thread-requests.js';
import type { SaidRefusal } from './thread-requests-said.js';
import { replySaidNow } from './reply-said-switch.js';
export { replySaidNow } from './reply-said-switch.js';

/** One line's word on its reply. */
export interface SaidLine {
  thread: string;
  kind: ReplyKind;
  /** The requests it continues (continues="#56 #57"), as written. */
  reqs?: number[];
  /** The request whose answer it corrects, and the reply named there (replaces="#57 A2"). */
  replaces?: { req: number; name?: string };
}

/** The kind each state says: holding words (no card), the result, a decision; a working line marked `update` is news. */
const KIND_OF_STATE: Readonly<Record<string, ReplyKind>> = { working: 'working', waiting: 'working', answered: 'answer', done: 'answer', needs: 'ask' };

/** Each line's word, built once (the same line read by two doors is one word, which its refusals are noted on). */
const wordOf = new WeakMap<CardTag, SaidLine | null>();

/** A line's word on its reply, or null for a line that says no state (a merge alone). Pure (kept per line). */
export function saidOfLine(c: CardTag): SaidLine | null {
  if (wordOf.has(c)) return wordOf.get(c)!;
  const kind = c.update ? 'update' : c.state ? KIND_OF_STATE[c.state] : undefined;
  const word: SaidLine | null = !kind || c.merge ? null : { thread: c.thread, kind, ...(c.continues?.length ? { reqs: [...c.continues] } : {}), ...(c.replaces ? { replaces: { ...c.replaces } } : {}) };
  wordOf.set(c, word);
  return word;
}

/** The lines' words, one per thread (the last line naming one wins). Pure. */
export function saidOfLines(cards: readonly CardTag[]): SaidLine[] {
  const by = new Map<string, SaidLine>();
  for (const c of cards) { const s = saidOfLine(c); if (s) by.set(s.thread, s); }
  return [...by.values()];
}

/** The lines' words with the switch on, else none: what a door is handed. */
export function saidLinesNow(cards: readonly CardTag[]): SaidLine[] | undefined {
  return replySaidNow() ? saidOfLines(cards) : undefined;
}

/** The word one thread's line gave, of the words a write carries. Pure. */
export function saidFor(said: readonly SaidLine[] | null | undefined, thread: string): SaidLine | null {
  return said?.find((s) => s.thread === thread) ?? null;
}

/** The places refused on each line's word, by refusal (one write after another refuses the same place once). */
const refusedOn = new WeakMap<SaidLine, Map<string, SaidRefusal>>();

/** The store's write refused these places of the lines' words it carried (threads-store.ts mutateThreads, once its write is down). */
export function noteSaidRefused(said: readonly SaidLine[], refused: readonly SaidRefusal[]): void {
  for (const r of refused) {
    const word = said.find((s) => s.thread === r.thread);
    if (!word) continue;
    const kept = refusedOn.get(word) ?? new Map<string, SaidRefusal>();
    kept.set(`${r.what}:${r.code}`, r);
    refusedOn.set(word, kept);
  }
}

/** The places refused on these words, taken once (the turn's end tells them). */
export function takeSaidRefused(said: readonly SaidLine[] | null | undefined): SaidRefusal[] {
  const out: SaidRefusal[] = [];
  for (const word of said ?? []) {
    const kept = refusedOn.get(word);
    if (!kept) continue;
    refusedOn.delete(word);
    out.push(...kept.values());
  }
  return out;
}
