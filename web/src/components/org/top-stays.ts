/**
 * What is on show above a chat stays while he is on it (on-card.ts: his pointer, his caret, his words), until HE moves on
 * (2027-01-01, QA: the agent's second question took the place of the first, its options where the others were, and a press already on
 * its way was stored as the answer to a question he had never read). He moves on by his answer, his Acknowledge, his snooze, his ×,
 * the bar's arrows, its key to what waits, or by leaving the card or the chat. What comes meanwhile only adds to the count in the
 * bar, and comes forward by itself then; what he sees goes on, his words and his caret in its field. With nothing on show that waits
 * on him, or nobody on the card, what comes is drawn at once.
 *
 * The thread on show is drawn by the one model of it (news-later.ts, the lighter card's "1 new"): without the replies that came since,
 * and with what it asked before them. Its question ended meanwhile (the agent named the one that takes its place) stands as it stood
 * and says so, its options greyed (kept-question.ts `over`): the next one in its place would take the press all the same.
 * A task's asks that no thread holds: actions/ask-pages.ts, the same rule for the page on show.
 */
import { useLayoutEffect, useMemo, useReducer, useRef, type RefObject } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { isAnswerToAsk } from '../../../../src/core/org/same-question';
import { hisOwnAct } from '../../../../src/core/org/thread-requests';
import { summaryAsIn } from '../../../../src/core/org/which-message';
import { endedWord } from './decision-ended';
import { asAsked, asksHim, type AskedRow } from './kept-question';
import { ANY, drawnOf, knownOf, readOn, repliesOf, showWaits, waitingOf, type Known } from './news-later';
import { isOnCard, useLeftCard } from './on-card';
import type { OrgThreadsState } from './org-threads-state';
import { sameAsked } from './same-ask';
import { cardsWithWords } from './stay-writing';

const same = (a: OrgThread, b: OrgThread): boolean => a.id === b.id && a.owner?.task_id === b.owner?.task_id;

/** What waits on him on `t`, as one name: the same for as long as he did nothing to it. Empty: nothing. Pure. */
export const waitsAs = (t: OrgThread, now: number = Date.now()): string => [...waitingOf(t, now), ...(asksHim(t) ? [asAsked(t).askId ?? asAsked(t).ask ?? ''] : [])].join('\n');

/** His message `m`, new on the card he sees as `was`, is a doing of his on it: written on the card, or an answer to what it asks. What he wrote in the chat is filed on the card once a turn has read it, often with the next question: he may have sent it before he looked at the card at all. Pure. */
const onIt = (was: OrgThread, m: OrgThreadMessage): boolean => m.via !== 'chat' || !!m.took || isAnswerToAsk(m, asAsked(was).askId ?? '');

/** Between `was`, as he sees it, and `now` he acted on it, here or elsewhere: he wrote on the thread, or answered, read or put aside what waited on him. Pure. */
export function hisMove(was: OrgThread, now: OrgThread, at: number = Date.now()): boolean {
  const had = new Set(was.messages.map((m) => m.id)), his = waitingOf(was, at);
  return now.ackedAt !== was.ackedAt || now.messages.some((m) => !had.has(m.id) && onIt(was, m)) || [...repliesOf(now)].some(([k, r]) => his.has(k) && (hisOwnAct(r.acted?.how) || !!r.snoozed));
}


/** His caret is in a field of the card `root` that he opened: not one that stands ready for a next word, nor one his answer went from. */
const goesOnIn = (root: Element | null | undefined): boolean => { const at = document.activeElement; return !!at && !!root?.contains(at) && at.matches('textarea') && !at.closest('[data-ready], .thread-stay-field, [inert]'); };

const FIELDS = new WeakMap<OrgThread, OrgThread>();
/** `drawn`, answered in the field `was` had: the same object for the same one. */
function inField(drawn: OrgThread, was: OrgThread): OrgThread {
  let out = FIELDS.get(drawn);
  if (!out) FIELDS.set(drawn, out = summaryAsIn({ ...drawn, heldAsk: was.heldAsk, stands: true } as AskedRow, was));
  return out;
}

const STANDS = new WeakMap<OrgThread, OrgThread>();
/** The thread as its card above the chat draws it. `was`, its last drawing: the ask of its task it held then, which a new question of that task may have taken from it. */
function standsAs(had: Known, was: OrgThread): OrgThread {
  const drawn = drawnOf(had), at = asAsked(drawn).needsAt;
  if (!had.waits.size) return drawn;
  let out = STANDS.get(drawn);
  if (!out) {
    const over = asksHim(drawn) && (had.over.has(ANY) || (!!at && had.over.has(at)));
    STANDS.set(drawn, out = summaryAsIn({ ...drawn, heldAsk: was.heldAsk, stands: true, ...(over ? { over: endedWord({ how: 'history', ...([...had.waits.values()].some((w) => w.decides) ? { newer: true } : {}) }) } : {}) } as AskedRow, had.said, was.heldAsk ? was : had.said));
  }
  return out;
}

const LESS = new WeakMap<OrgThread, OrgThread>();
/** `drawn` without what he wrote in the chat and that was filed on the card since `was`: one box more moves the options under his mouse. The same object for the same one. */
function lessChat(drawn: OrgThread, was: OrgThread): OrgThread {
  const had = new Set(was.messages.map((m) => m.id)), messages = drawn.messages.filter((m) => had.has(m.id) || onIt(was, m));
  if (messages.length === drawn.messages.length) return drawn;
  let out = LESS.get(drawn);
  if (!out) LESS.set(drawn, out = { ...drawn, messages });
  return out;
}

/**
 * The next reading `now` of the thread on show, drawn as `was` and known as `had`: what came waits, until his own move, while he is on
 * the card (`on`) and something of it waits on him, or words of his, or his caret in a field he goes on in, stand on it (`writes`). Changes `had`.
 */
export function readShown(had: Known, was: OrgThread, now: OrgThread, { moves = false, on = true, writes = false } = {}): OrgThread {
  const waited = writes || had.waits.size > 0 || (on && !!waitsAs(was));
  readOn(had, now, () => waited, undefined, true);
  // The question on show in new words, with the same choices, is no other one: it is read where it stands.
  const at = asAsked(was);
  showWaits(had, ({ decides, reply }) => (decides || reply.kind === 'ask') && sameAsked(at, reply) && (!reply.ask || reply.ask === at.ask) && (!reply.options || reply.options.join('\n') === (at.options ?? []).map((o) => o.label).join('\n')));
  // What he sends from a field he goes on in is no moving on: his next letter is for that field too.
  const goes = moves || (!writes && hisMove(was, now));
  if (had.waits.size && goes) showWaits(had);
  const all = standsAs(had, was), drawn = waited && !goes ? lessChat(all, was) : all;
  // Its task's question, asked by the thread itself since: the same one, in another field. His is the one he is in.
  return (on || writes) && was.heldAsk && !drawn.heldAsk && !had.waits.size && asksHim(drawn) && sameAsked(at, asAsked(drawn)) && !goes ? inField(drawn, was) : drawn;
}

/**
 * `state` with the thread on show (`shown`; none while the top is folded, or `on` is false) as it stands before him on the card `root`. `later`: how many
 * of the things that came on it since wait on him. `stepOn`: he goes on to them. `gave`: he answered the question `t` asks, by a press on this
 * page. The thread itself may not say so yet (his answer on its way, its session's machine away), and what its node writes meanwhile was held
 * back for a question he was through with, with no word of it, for as long as his pointer rested where he had pressed.
 * `asIs`: threads as they are now, with the question one of them holds already.
 */
export function useTopStays(state: OrgThreadsState, shown: RefObject<OrgThread | undefined>, on: boolean, root: () => Element | null | undefined, gave?: RefObject<(t: OrgThread) => boolean>): { state: OrgThreadsState; later: number; stepOn: () => void; asIs: (all: OrgThread[]) => OrgThread[] } {
  const rows = state.threads, had = useRef<Known | null>(null), last = useRef({ rows, out: rows }), moves = useRef(false), [turn, again] = useReducer((n: number) => n + 1, 0);
  const out = useMemo(() => {
    const at = on ? shown.current : undefined, t = at && rows?.find((x) => same(x, at));
    if (!t) { had.current = null; return rows; }
    const of = (all: typeof rows) => all?.find((x) => same(x, t)) ?? t;
    if (!had.current || !same(had.current.row, t)) had.current = knownOf(of(last.current.rows));
    // Words he writes on it since his answer, or his caret in a field he went on in (one that only stands ready after a pick is none): he is on it again, and has not moved on.
    const writes = cardsWithWords([t.id]).size > 0 || goesOnIn(root());
    const drawn = readShown(had.current, of(last.current.out), t, { moves: moves.current || (!writes && !!gave?.current(t)), on: isOnCard(root()), writes });
    return drawn === t ? rows : rows!.map((x) => (x === t ? drawn : x));
  }, [rows, on, shown, turn]); // eslint-disable-line react-hooks/exhaustive-deps -- `root`: where the card is, read then
  useLayoutEffect(() => { last.current = { rows, out }; moves.current = false; });
  // Another thread came on show: the one before it has nothing held back any more.
  useLayoutEffect(() => { if (out !== rows && had.current && !(shown.current && same(had.current.row, shown.current))) { had.current = null; again(); } });
  const stepOn = useLeanCallback(() => { moves.current = true; again(); }, []);
  useLeftCard(out !== rows, root, stepOn);
  const later = out === rows ? 0 : [...had.current?.waits.values() ?? []].filter((w) => w.his || w.decides).length;
  const asIs = (all: OrgThread[]): OrgThread[] => (out === rows ? all : all.map((t) => rows?.find((x) => same(x, t)) ?? t));
  return { state: useMemo(() => (out === rows ? state : { ...state, threads: out }), [state, out, rows]), later, stepOn, asIs };
}

/**
 * Two cards may stand above a chat: the thread, and what the task asks with no thread. One that comes while the other is on show
 * pushes it from under his hand, so it waits behind a key on that one (`late`) until he moved on from it or left it (`root`), or pressed the key (`letIn`).
 * `strip`, `card`: what each has on show, as one name; none: it has nothing. `ready` false: not read yet, so nothing came.
 */
export function useCameLater(strip: string | undefined, card: string | undefined, ready: boolean, root: () => Element | null | undefined): { late: 'strip' | 'card' | undefined; letIn: () => void } {
  const last = useRef<{ strip: string | undefined; card: string | undefined } | null>(null), [, again] = useReducer((n: number) => n + 1, 0), was = last.current;
  const held = useRef(false), came = cameLater(was, { strip, card }), late = came && (held.current || isOnCard(root())) ? came : undefined;
  useLayoutEffect(() => { held.current = !!late; if (ready) last.current = { strip: late === 'strip' ? undefined : strip, card: late === 'card' ? undefined : card }; });
  const letIn = useLeanCallback(() => { last.current = null; held.current = false; again(); }, []);
  useLeftCard(!!late, root, letIn);
  return { late, letIn };
}
/** Which of the two came while the other stood as it stands. Pure. */
export function cameLater(was: { strip: string | undefined; card: string | undefined } | null, now: { strip: string | undefined; card: string | undefined }): 'strip' | 'card' | undefined {
  if (!was || !now.strip || !now.card) return undefined;
  return !was.strip && was.card === now.card ? 'strip' : !was.card && was.strip === now.strip ? 'card' : undefined;
}
