/**
 * One card at a time above a chat, and whether the top goes on by itself once he answered the one on show
 * (top-thread-model.ts onwardOnceAnswered, the one rule of it).
 *
 * With the Clear all key (threads_ack_clear) it never does: the page stays as it is, so an answered card
 * greys where it stands, and nothing on show leaves or is replaced by itself. The answered card stays on
 * show, greyed, with its stay label, as a card of the Threads list does, and gives its place to the next
 * thread only at the user's own move: Clear all, or the bar's arrows. The bar's "1 / N" and "N more" still
 * say what waits.
 *
 * Without that key a greyed card could only wait out its minute, so
 * his answer to its decision brings the next thread that waits, at once: an answered card left standing
 * greyed would need a press of its own to pass, every time. The bar says what he chose, and a press on that goes
 * back, until he pages. A card with something left for him to read stays (useAckStay greys only its
 * decision). An answer the server refused brings its card back, whichever of his answers it was, and says
 * so; while he is on the card on show (on-card.ts), that card stays and the bar says it, till he left it.
 *
 * Held by the top's own component (SessionActionStrip SessionTop), so opening and closing the Threads view
 * forgets none of it.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { AckStays } from './ack-stay';
import { releasedAt } from './ack-stay-release';
import { isOnCard, useLeftCard } from './on-card';
import { REPLIED_WORD } from './stay-words';
import type { TopCursor } from './TopThread';
import { onwardOnceAnswered, withKeptOnShow, type KeptOnShow } from './top-thread-model';

/** What the bar says of an answer of his: the thread it is on, and the words. */
export interface OnwardNote { id: string; word: string; refused?: true; /** It counts several of his answers: no one card's name says which. */ several?: true }
export const NOT_SENT_NOTE = 'Your answer was not sent';

/** Brings the card of an answer that did not go: at once, or, while he is on the one on show (`root`), when he left that; not once he moved on by himself. */
export function useBring(cursor: TopCursor, root: () => Element | null | undefined): (id: string) => void {
  const [owed, setOwed] = useState<string | null>(null), shown = cursor.t?.id;
  useEffect(() => setOwed(null), [shown]);
  useLeftCard(!!owed, root, () => { setOwed(null); cursor.show(owed!); });
  return useLeanCallback((id: string) => { if (shown && shown !== id && isOnCard(root())) setOwed(id); else cursor.show(id); }, []);
}

/** `refused`: his answers the server did not take, in order (useAckStay). `bring`: useBring. */
export function useOnwardOnceAnswered(list: readonly OrgThread[], cursor: TopCursor, greyed: AckStays, refused: readonly string[], bring: (id: string) => void): { note: OnwardNote | null; clear: () => void } {
  const [note, setNote] = useState<OnwardNote | null>(null);
  // His Clear all is how a greyed card leaves (the switch useAckStay offers that key by): the answered card stays on show.
  const tillClear = useExperimental('threads_ack_clear');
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
    const to = onwardOnceAnswered(list, i, (id) => !!greyed.stays.get(id)?.whole, tillClear);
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
    bring(id);
  }, [refused]); // eslint-disable-line react-hooks/exhaustive-deps -- once for each refusal, on the card on show then
  return { note, clear: () => setNote((n) => (unread(n) ? n : null)) };
}

/**
 * The card he greyed on show keeps its place when news of its node ends its grey (top-thread-model.ts
 * withKeptOnShow), with his Clear all key only: without it the top goes on by itself as before. It gives
 * its place up at his own move: the bar's arrows (another thread on show), or his Clear all, which the
 * list's release says (ack-stay-release.ts releasedAt). `list`: what the top would step through; `all`:
 * the node's rows as drawn. Answers the list to step through, and `follow`, told the thread on show.
 */
export function useKeptOnShow(list: OrgThread[], all: readonly OrgThread[] | null, greyed: AckStays): { list: OrgThread[]; follow: (cursor: Pick<TopCursor, 'i' | 't'>) => void } {
  const tillClear = useExperimental('threads_ack_clear');
  const [kept, setKept] = useState<KeptOnShow | null>(null);
  // His Clear all let it go: it leaves with the rest, and is kept no more.
  const cleared = !!kept && !list.some((t) => t.id === kept.id) && releasedAt([kept.id]) !== null;
  if (cleared) setKept(null);
  const held = tillClear && !cleared ? kept : null;
  const out = useMemo(() => withKeptOnShow(list, all, held), [list, all, held]);
  const shown = useRef<Pick<TopCursor, 'i' | 't'>>({ i: -1, t: undefined });
  // Before the paint: paging off a kept card takes it out of the count in the same frame.
  useLayoutEffect(() => {
    const { i, t } = shown.current;
    if (t && greyed.stays.has(t.id)) { if (kept?.id !== t.id || kept.at !== i) setKept({ id: t.id, at: i }); } else if (kept && kept.id !== t?.id) setKept(null);
  });
  return { list: out, follow: (cursor) => { shown.current = cursor; } };
}

/**
 * An answer that did not reach the agent brings its card back, once: Walnut's own next tries that fail again do
 * not, only one he pressed Retry on. Never from under a card he has open or is on (useBring): there the row says it, and
 * a press on that goes to it. Answers the same answers, each Retry of his heard.
 */
export function useShowUndelivered<U extends { queueId: string; threadId: string; retry?: () => void; sending?: true }>(undelivered: readonly U[], cardOpen: boolean, bring: (id: string) => void): readonly U[] {
  const told = useRef(new Set<string>());
  useEffect(() => {
    const fresh = undelivered.find((u) => !u.sending && !told.current.has(u.queueId));
    for (const u of undelivered) if (!u.sending) told.current.add(u.queueId);
    if (fresh && !cardOpen) bring(fresh.threadId);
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
