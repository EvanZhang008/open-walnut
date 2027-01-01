/**
 * Where a card draws each question that waits, kept for as long as it waits. A card draws one question in its decision's box and any
 * other in the Request it was put in, each with a field of its own (kept-question.ts besideBox), and the box went by what the thread
 * asks first: another question took it, and the one the user was answering moved to a seat of the other kind. No element can go along,
 * so its field was made anew under his hands: his recording was cut, and a word he was still composing broke. So a question keeps the
 * seat it was drawn in: one that comes beside the box's stands in its Request, and once the box's own is over the ones beside it stay
 * where they are, with no question in the box (`noBox`), till another is put. Only where every question has a seat (a card drawn as
 * Requests): the card above a chat draws one alone, and holds that by his writing in it (answer-held.ts).
 */
import { useLayoutEffect, useMemo, useRef } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useExperimental } from '@/hooks/useExperimental';
import { askedUnder } from '../../../../src/core/org/kept-served';
import { asAsked, asksAt, asksHim, besideBox, inRequestsAlone, isBoxless, keptQuestionOf, questionNameOf } from './kept-question';
import { useKeysBelow } from './keys-below';
import type { OrgThreadsState } from './org-threads-state';

/** The stored question the decision's box of `t` draws, by its name; none: it draws none, or one no message of the thread holds (its task's). */
function boxed(t: OrgThread): string | undefined {
  if (t.closed || t.askedIn || t.heldAsk || isBoxless(t) || !asksHim(t)) return undefined;
  const kept = keptQuestionOf(t);
  if (kept) return kept.name;
  const own = askedUnder(asAsked(t));
  return own && questionNameOf(own.r);
}

/** Where each question of a thread was last drawn, by its name: in the decision's box, or in its Request. */
export type Seats = ReadonlyMap<string, 'box' | 'request'>;
/** `was` with the seats `drawn` has now. One that waits no more keeps its own: a row can say for a moment that nothing waits, as his answer to another is on its way. Pure. */
export function seatsIn(drawn: OrgThread, was: Seats = new Map()): Seats {
  const own = boxed(drawn), beside = besideBox(drawn, asksHim(drawn)).map(({ r }) => questionNameOf(r)).filter((of) => of !== own);
  return new Map([...was, ...beside.map((of) => [of, 'request'] as const), ...(own === undefined ? [] : [[own, 'box'] as const])]);
}

/** `now` with each question in the seat it was drawn in (`was`). `now` itself where that is where it goes. Pure. */
export function seated(was: Seats, now: OrgThread): OrgThread {
  const next = boxed(now);
  if (next === undefined || was.get(next) === 'box') return now;
  const its = besideBox(now, true).find(({ r }) => was.get(questionNameOf(r)) === 'box');
  return its ? asksAt(now, its.r, its.under) : was.has(next) ? inRequestsAlone(now) : now;
}

/** A thread as the server has it, as the list draws it, and the seats of its questions there. */
export interface Seated { row: OrgThread; drawn: OrgThread; seats: Seats }
/** `rows` so, by those last drawn; a row that stays the same object is seated once. `rows` itself where nothing moves. Pure. */
export function seatRows(rows: OrgThread[] | null, last: ReadonlyMap<string, Seated>): OrgThread[] | null {
  if (!rows || !last.size) return rows;
  const out = rows.map((t) => { const was = last.get(rowKey(t)); return !was ? t : was.row === t ? was.drawn : seated(was.seats, t); });
  return out.some((t, i) => t !== rows[i]) ? out : rows;
}
const rowKey = (t: OrgThread): string => `${t.owner?.task_id ?? ''}/${t.id}`;

/** `state` as a list draws it: each question in the seat it has there, while the list stands. */
export function useQuestionSeats(state: OrgThreadsState): OrgThreadsState {
  const requests = useExperimental('threads_request_response'), on = useKeysBelow() && requests, rows = state.threads;
  const last = useRef<ReadonlyMap<string, Seated>>(new Map());
  const out = useMemo(() => (on ? seatRows(rows, last.current) : rows), [rows, on]);
  useLayoutEffect(() => {
    if (!on || !rows || !out) return;
    const was = last.current;
    last.current = new Map(rows.map((row, i) => { const had = was.get(rowKey(row)), drawn = out[i]!; return [rowKey(row), had?.row === row && had.drawn === drawn ? had : { row, drawn, seats: seatsIn(drawn, had?.seats) }]; }));
  }, [rows, out, on]);
  return useMemo(() => (out === rows ? state : { ...state, threads: out }), [state, out, rows]);
}
