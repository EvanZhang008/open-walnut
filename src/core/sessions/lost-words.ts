/**
 * What a message's own row says of who sent it, and its words, so a message voided unsent goes back to
 * its sender with them (sessions/undelivered-tell.ts). Read from the row and never from the ledger
 * alone: 2026-12-27 a message was dropped on its third day, after restarts, and the teller, which read
 * two days of the ledger back, no longer knew who had sent it.
 */
import { parseWalnutMessages } from '../peers/walnut-message-tag.js';
import { QUIET_NOTES_OUTCOME, quotedNotes } from './quiet-note-words.js';

/** One sender's words in a row: a message's own (`from`, a session), or a held note that rode it (`note`: `from` is the start of its sender's id). */
export interface LostWords { from?: string; fromTask?: string; title?: string; requestId?: string; note?: true; text: string }

/** The most of a message a notice gives back; the rest is in its sender's own conversation. */
export const LOST_TEXT_MAX = 4_000;
const LOST_MAX = 20;

/** `text` cut to what a notice gives back, saying what was left out. */
export function clipLostText(text: string): string {
  const t = text.trim();
  // With room for the line that says what was cut, so words cut on their host are not cut again here.
  return t.length <= LOST_TEXT_MAX + 200 ? t : `${t.slice(0, LOST_TEXT_MAX)}\n[${t.length - LOST_TEXT_MAX} more characters: they are in your own conversation, where you sent it]`;
}

/** The words other sessions sent in an agent's row (never asked of a person's: he may have pasted an envelope). */
export function lostWordsOf(message: string): LostWords[] {
  if (!message.includes('<walnut-message')) return [];
  return parseWalnutMessages(message).envelopes.flatMap((e): LostWords[] => {
    const a = e.attrs;
    if (a.outcome === QUIET_NOTES_OUTCOME) return quotedNotes(e.body).map((n) => ({ note: true, ...(n.by ? { from: n.by } : {}), title: n.title, text: clipLostText(n.text) }));
    if (!a['from-session']) return [];
    return [{
      from: a['from-session'], text: clipLostText(e.body),
      ...(a['from-task'] ? { fromTask: a['from-task'] } : {}), ...(a.title ? { title: a.title } : {}),
      // A reply's request is its receiver's own: the reply lost says nothing of it.
      ...(a.request && e.kind === 'peer-note' ? { requestId: a.request } : {}),
    }];
  }).slice(0, LOST_MAX);
}

const sameTitle = (a: string | undefined, b: string | undefined) => !!a && !!b && a.replace(/\s+/g, ' ').trim().slice(0, 100) === b.replace(/\s+/g, ' ').trim().slice(0, 100);

/** The words of `from`'s message among `lost` (the one titled `title` when it sent several), or of a note of its that rode it. Never another's. */
export function wordsOf(lost: readonly LostWords[], from: string, title?: string, rode = false): string | undefined {
  if (rode) {
    // Two notes it cannot tell apart: none, never a guess.
    const notes = lost.filter((l) => l.note && l.from && from.startsWith(l.from) && sameTitle(l.title, title));
    return notes.length === 1 ? notes[0].text : undefined;
  }
  const own = lost.filter((l) => !l.note && l.from === from);
  return (own.length > 1 ? own.find((l) => sameTitle(l.title, title)) : own[0])?.text;
}

/** What a host's fact names of the words that left (event data from another process): only what reads as such. */
export function readLostWords(v: unknown): LostWords[] {
  if (!Array.isArray(v)) return [];
  const str = (x: unknown): string | undefined => (typeof x === 'string' && x ? x : undefined);
  return v.slice(0, LOST_MAX).flatMap((x: Partial<LostWords> | null): LostWords[] => {
    const text = str(x?.text);
    if (!text) return [];
    const [from, fromTask, title, requestId] = [str(x?.from), str(x?.fromTask), str(x?.title), str(x?.requestId)];
    return [{ text: clipLostText(text), ...(from ? { from } : {}), ...(fromTask ? { fromTask } : {}), ...(title ? { title } : {}), ...(requestId ? { requestId } : {}), ...(x?.note === true ? { note: true as const } : {}) }];
  });
}
