/**
 * One card at a time above a chat: his answer to its decision brings the next thread that waits, at once
 * (2026-12-23, the user's own walk: the answered card stood greyed at "1 / 21" and he pressed on by hand,
 * every time). The bar says what he chose, and a press on that goes back, until he pages. A card with
 * something left for him to read stays (useAckStay greys only its decision). In a list, where the other
 * cards are in sight, the answered one stays where it is.
 *
 * An answer the server refused brings its card back, whichever of his answers it was, and says so; while
 * he writes on the card on show, that card stays and the bar says it. Held by the top's own component
 * (SessionActionStrip SessionTop), so opening and closing the Threads view forgets none of it.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { AckStays } from './ack-stay';
import { cardsWriting } from './stay-writing';
import { REPLIED_WORD } from './stay-words';
import type { TopCursor } from './TopThread';
import { nextToAnswer } from './top-thread-model';

/** What the bar says of an answer of his: the thread it is on, and the words. */
export interface OnwardNote { id: string; word: string; refused?: true; /** It counts several of his answers: no one card's name says which. */ several?: true }
export const NOT_SENT_NOTE = 'Your answer was not sent';

/** `refused`: his answers the server did not take, in order (useAckStay). */
export function useOnwardOnceAnswered(list: readonly OrgThread[], cursor: TopCursor, greyed: AckStays, refused: readonly string[]): { note: OnwardNote | null; clear: () => void } {
  const [note, setNote] = useState<OnwardNote | null>(null);
  // The decisions the top moved on from, each by the record he answered: going back to one never runs off again; a new decision on the same thread is a new record.
  const went = useRef(new Map<string, string>());
  const heard = useRef(refused.length);
  const { i, t } = cursor;
  const stay = t ? greyed.stays.get(t.id) : undefined;
  const answered = stay?.whole && stay.said ? stay : undefined;
  const on = answered?.row.updatedAt;
  // A refusal he has not gone back to stays said over a later answer or a page, while its thread is listed.
  const unread = (n: OnwardNote | null): n is OnwardNote => !!n?.refused && n.id !== t?.id && list.some((x) => x.id === n.id);
  useEffect(() => {
    if (!t || !answered || on === undefined || went.current.get(t.id) === on) return;
    // Answered again: that it was not sent the time before is over.
    setNote((n) => (n?.refused && n.id === t.id ? null : n));
    const to = nextToAnswer(list, i, (id) => !!greyed.stays.get(id)?.whole);
    if (to < 0) return;
    went.current.set(t.id, on);
    setNote((n) => (unread(n) ? n : { id: t.id, word: answered.word ?? REPLIED_WORD }));
    cursor.step(to);
  }, [t?.id, on]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each answer, on the list as it stood then
  useEffect(() => {
    // Only one he was moved on from: on the card itself its own line says it.
    const back = refused.slice(heard.current).filter((id) => went.current.delete(id));
    heard.current = refused.length;
    const id = back[0];
    if (id === undefined) return;
    setNote({ id, word: back.length > 1 ? `${back.length} of your answers were not sent` : NOT_SENT_NOTE, refused: true, ...(back.length > 1 ? { several: true } : {}) });
    if (!t || !cardsWriting([t.id]).size) cursor.show(id);
  }, [refused]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each refusal, on the card on show then
  return { note, clear: () => setNote((n) => (unread(n) ? n : null)) };
}

/**
 * An answer that did not reach the agent brings its card back, once: Walnut's own next tries that fail again do
 * not, only one he pressed Retry on. Never from under a card he has open or writes on: there the row says it, and
 * a press on that goes to it. Answers the same answers, each Retry of his heard.
 */
export function useShowUndelivered<U extends { queueId: string; threadId: string; retry?: () => void; sending?: true }>(undelivered: readonly U[], cursor: TopCursor, cardOpen: boolean): readonly U[] {
  const told = useRef(new Set<string>());
  useEffect(() => {
    const fresh = undelivered.find((u) => !u.sending && !told.current.has(u.queueId));
    for (const u of undelivered) if (!u.sending) told.current.add(u.queueId);
    if (fresh && !cardOpen && (!cursor.t || !cardsWriting([cursor.t.id]).size)) cursor.show(fresh.threadId);
  }, [undelivered]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each, on the card on show then
  return useMemo(() => undelivered.map((u) => (u.retry ? { ...u, retry: () => { told.current.delete(u.queueId); u.retry!(); } } : u)), [undelivered]);
}

/** The note on one line of the bar: a key back to its card, or plain words on that card itself. None once its thread left the list. */
export function OnwardNoteKey({ note, list, shown, onGo }: { note: OnwardNote | null | undefined; list: readonly OrgThread[]; shown: string; onGo: (at: number) => void }) {
  const at = note ? list.findIndex((x) => x.id === note.id) : -1;
  if (!note || at < 0) return null;
  if (note.id === shown) return note.refused ? <span className="top-thread-answered top-row-refused" role="alert" data-testid="top-thread-answered"><span className="top-answered-words">{note.word}</span></span> : null;
  // Said over another card: which one it is about, or it reads as said of the card he sees.
  const word = note.refused && !note.several ? `${note.word}: ${list[at]!.title}` : note.word;
  return <button type="button" className={`btn btn-link btn-link-inline top-thread-answered${note.refused ? ' btn-danger' : ''}`} data-testid="top-thread-answered" title="Go back to it" onClick={() => onGo(at)}><span className="top-answered-words">{word}</span></button>;
}
