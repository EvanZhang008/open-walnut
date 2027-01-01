/**
 * The card above a chat draws one question, and stays on the one he answers. Another question the agent puts meanwhile, on
 * the same thread, took its place: the options and the field he was writing in went from under him (2026-12-31). While that
 * question still waits on him, and its field has his caret, words he has not sent or a dictation, the thread's row stays as it
 * was drawn; the bar says that another one waits (TopThread.tsx). It lets go once he answered, once he emptied the field and
 * left it, or as he steps on with the bar's keys. A question over on a thread that asks another one by now holds nothing: his
 * words stand under the new one, his caret with them (thread-box-reply.tsx WordsAtEnd).
 * The Threads page needs none of that: its cards draw every question that waits, each with its own field.
 *
 * Wherever it is drawn, two writes of others leave him the card he writes on (useWrittenHeld): one that takes the thread from him
 * altogether, its question over with it (a task's report asks something else), and one after which the same question is answered in
 * another field (the report's question is the thread's own since), for that question alone.
 */
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import type { ActionItem } from '@open-walnut/user-status';
import type { Task } from '@open-walnut/core';
import type { OrgThread } from '@/api/org-threads';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { draftHolds } from '@/utils/drafts';
import { snoozedNow } from '@open-walnut/thread-view';
import { isAnswerToAsk } from '../../../../src/core/org/same-question';
import { decisionOf } from './card-field-target';
import { goneBetween } from './gone-stay';
import { asAsked, asksHim, besideBox } from './kept-question';
import { cardsWithWords, cardsWriting } from './stay-writing';
import { askedDrafts, repliesToAsk, unsentOn } from './thread-box-draft';
import type { OrgThreadsState } from './org-threads-state';

/** How often a held row is asked whether he still answers it. */
export const LOOK_MS = 500;

const sameRow = (a: OrgThread, b: OrgThread): boolean => a.id === b.id && a.owner?.task_id === b.owner?.task_id;

/** `now` asks another question first, and the one `was` asks still waits beside it. Pure. */
export function asksOther(was: OrgThread, now: OrgThread): boolean {
  const his = asAsked(was);
  return !!his.askId && asAsked(now).askId !== his.askId && besideBox(now, true).some(({ r }) => r.askId === his.askId);
}

/** `rows`, each one he answers (`answers`, asked of the row as last drawn) as it was drawn while its question waits beside another, or in another field (askedByOther). `rows` itself with none. Pure. */
export function answerRows(rows: OrgThread[] | null, drawn: readonly OrgThread[] | null, answers: (was: OrgThread) => boolean): OrgThread[] | null {
  if (!rows || !drawn) return rows;
  let held = false;
  const out = rows.map((t) => {
    const was = drawn.find((d) => sameRow(d, t));
    if (!was || was === t || !(asksOther(was, t) || askedByOther(was, t)) || !answers(was)) return t;
    held = true;
    return was;
  });
  return held ? out : rows;
}

/** Words of his stand in the field `f`, or his caret or a dictation is in it. */
export const writesIn = (f: HTMLTextAreaElement): boolean => f === document.activeElement || holdsWords(f);
/** The same without his caret alone. */
const holdsWords = (f: HTMLTextAreaElement): boolean => !!f.value.trim() || !!f.closest('.wn-input, .chat-input-box')?.querySelector('[data-at-work]');

/** The fields on the page that answer what `t` asks, however its card is drawn: a card of the List, a request of Time, the one on show in Card. */
export const answerFields = (t: OrgThread): HTMLTextAreaElement[] => {
  if (typeof document === 'undefined') return [];
  const keys = askedDrafts(t.id, [decisionOf(asAsked(t))]), id = t.heldAsk?.id;
  // Its task's ask has a key of its own kind, found by the records beside the words only once those are kept, a moment after he typed.
  return [...document.querySelectorAll<HTMLTextAreaElement>('textarea[data-draft-key]')].filter((f) => keys.has(f.dataset.draftKey!) || (!!id && repliesToAsk(f.dataset.draftKey!, id)));
};

/** He answers what `t` asks: words he has not sent wait in its field, or his caret or a dictation is in it. */
export const answersNow = (t: OrgThread): boolean => [...askedDrafts(t.id, [decisionOf(asAsked(t))])].some(draftHolds) || answerFields(t).some(writesIn);

/** A row held while another question waits on its thread too: how many do, for the card that draws the one alone (thread-card-decision.tsx). */
export type HeldRow = OrgThread & { waitsToo?: number };

/**
 * The question of `was` waits on in `now` and is answered in another field there: its task's report asked it, and the thread asks it itself
 * since, alone or beside the one the report asks now. A question answered or over is none. Pure.
 */
function askedByOther(was: OrgThread, now: OrgThread): boolean {
  const his = asAsked(was).askId;
  return !!his && asksHim(was) && !was.closed && !now.closed && was.heldAsk?.id !== now.heldAsk?.id && ((asksHim(now) && asAsked(now).askId === his) || asksOther(was, now));
}
/** His words that came with `now` answer what `was` asks, by its id. Pure. */
const gaveAnswer = (was: OrgThread, now: OrgThread): boolean => {
  const id = asAsked(was).askId, by = (t: OrgThread) => (id ? t.messages.filter((m) => isAnswerToAsk(m, id)).map((m) => m.id) : []), had = new Set(by(was));
  return by(now).some((m) => !had.has(m));
};
/** `was`, told how many other questions of `now` wait; itself with the same count as before. */
function withWaits(was: HeldRow, now: OrgThread): HeldRow {
  const n = asksOther(was, now) ? besideBox(now, true).length : 0;
  return (was.waitsToo ?? 0) === n ? was : { ...was, waitsToo: n };
}

/**
 * `rows`, each one `writes` holds for as it was drawn while another's write would take its card (gone-stay.ts goneBetween: closed, moved,
 * snoozed, waiting on him no more, or gone from the list). One merged into another is let go: that card draws his words (thread-box-draft.ts
 * messageOf). So is one whose question waits on in another field (askedByOther) while `answers` holds: he writes for that question. `rows` itself with none. Pure.
 */
export function writtenRows(rows: OrgThread[] | null, drawn: readonly OrgThread[] | null, writes: (was: OrgThread) => boolean, answers: (was: OrgThread) => boolean): OrgThread[] | null {
  const same = (drawn ?? []).flatMap((was) => { const now = rows?.find((t) => sameRow(t, was)); return now && now !== was && askedByOther(was, now) && answers(was) ? [[was, now] as const] : []; });
  // A thread still open is his to read on: it is held for what it asked alone, and not once he answered that, in the chat or on another device.
  const gone = goneBetween(drawn, rows, writes).filter(([was, now]) => !now.mergedInto && (now === was || !!now.closed || snoozedNow(now, Date.now()) || (answers(was) && !gaveAnswer(was, now))));
  const held = [...gone.map(([was, now]) => ({ was, now, row: was })), ...same.map(([was, now]) => ({ was, now, row: withWaits(was, now) }))];
  if (!rows || !held.length) return rows;
  const out = rows.map((t) => held.find((x) => x.now === t)?.row ?? t);
  for (const { was, row } of held) if (!out.includes(row)) out.splice(drawn!.indexOf(was), 0, row);
  return out;
}

/** What he wrote on `t` and has not sent is kept there, or stands in a field of its card (kept a moment after he typed it), or a dictation is on its way into one. */
export const holdsHis = (t: OrgThread): boolean => unsentOn(t.id).length > 0 || cardsWithWords([t.id]).size > 0 || answerFields(t).some(holdsWords);
/** The same of a card held already (`held`): his caret in a field he emptied holds it on, for he may write it anew. */
export const stillHis = (t: OrgThread, held: boolean): boolean => holdsHis(t) || (held && (cardsWriting([t.id]).size > 0 || answerFields(t).some(writesIn)));

/** The item of `owner` that asks the question `id`; none while it is put aside. Pure. */
export const askItemOf = (id: string | undefined, owner: Pick<Task, 'user_status'> | undefined): ActionItem | undefined =>
  (id ? owner?.user_status?.actions?.find((i) => i.id === id && !i.snoozedUntil) : undefined);

/**
 * The item `t` is answered by (askItemOf), and the one it was drawn with while its task asks something else and he still writes on it: the
 * answer form is that item's, so without it another form took its place, a new field in which letters an input method composes and a
 * recording were cut short.
 */
export function useAskItem(t: OrgThread, owner: Task | undefined): ActionItem | undefined {
  const last = useRef<ActionItem | undefined>(undefined), id = t.heldAsk?.id, now = askItemOf(id, owner);
  const over = !now && !!last.current && last.current.id === id && !owner?.user_status?.actions?.some((i) => i.id === id);
  const item = over && answersNow(t) ? last.current : now;
  useLayoutEffect(() => { last.current = item; }, [item]);
  return item;
}

/** `rows` as `hold` gives them, told what was drawn last, asked again while it holds any: what he writes changes with no new row. `place`: whose rows they are. */
function useRowsHeld(rows: OrgThread[] | null, place: string, hold: (rows: OrgThread[] | null, drawn: readonly OrgThread[] | null) => OrgThread[] | null): { out: OrgThread[] | null; looks: number; look: () => void } {
  const last = useRef<{ place: string; rows: OrgThread[] | null }>({ place, rows: null });
  const [looks, look] = useReducer((n: number) => n + 1, 0);
  const out = useMemo(() => {
    const drawn = last.current.place === place ? last.current.rows : null, next = hold(rows, drawn);
    // The same rows as drawn are the same list: asked twice a second, a new one each time would draw every card again.
    return next !== rows && next && drawn && next.length === drawn.length && next.every((t, i) => t === drawn[i]) ? drawn : next;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `looks`: he may be through with it, with no new row
  }, [rows, place, looks]);
  useLayoutEffect(() => { last.current = { place, rows: out }; }, [place, out]);
  const holds = out !== rows;
  useEffect(() => {
    if (!holds) return;
    const id = setInterval(look, LOOK_MS);
    return () => clearInterval(id);
  }, [holds]);
  return { out, looks, look };
}

/**
 * `state` with each card he writes on kept as it is drawn when another's write would take it from his list (writtenRows): the question of a
 * task's report, over as the report asks another one, went grey with his caret in its field, and the next keys went nowhere. It is let go once
 * his words went, or he emptied the field and left it, and then leaves as any card does (gone-stay.ts). One rule for every list that greys
 * (useAckStay.tsx), as Card has it for the one on show (OneCardView.tsx `held`). `seen`: the card is drawn for him to read.
 * `answers` false: what it is given holds the question he answers itself, and lets it go as he steps on (useAnswerHeld).
 */
export function useWrittenHeld(state: OrgThreadsState, place: string, seen: (t: OrgThread) => boolean, answers = true): OrgThreadsState {
  const held = useRef<ReadonlySet<OrgThread>>(new Set());
  const { out } = useRowsHeld(state.threads, place, (rows, drawn) => writtenRows(rows, drawn, (was) => seen(was) && stillHis(was, held.current.has(was)), (was) => answers && seen(was) && answersNow(was)));
  useLayoutEffect(() => { held.current = new Set(out === state.threads ? [] : out?.filter((t) => !state.threads?.includes(t))); }, [out, state.threads]);
  return useMemo(() => (out === state.threads ? state : { ...state, threads: out }), [state, out]);
}

/** `state` with the row he answers held (above). `live`: such a row as the server has it now, by its thread. `stepOn`: he goes on to what waits. */
export function useAnswerHeld(state: OrgThreadsState): { state: OrgThreadsState; live: (id: string) => OrgThread | undefined; stepOn: () => void } {
  const rows = state.threads, on = useRef(false);
  const { out, looks, look } = useRowsHeld(rows, '', (now, drawn) => answerRows(now, drawn, (was) => !on.current && answersNow(was)));
  useLayoutEffect(() => { on.current = false; }, [out, looks]);
  const stepOn = useLeanCallback(() => { on.current = true; look(); }, []);
  const live = useLeanCallback((id: string) => (out === rows ? undefined : rows?.find((t) => t.id === id && !out?.includes(t))), [out, rows]);
  return { state: useMemo(() => (out === rows ? state : { ...state, threads: out }), [state, out, rows]), live, stepOn };
}
