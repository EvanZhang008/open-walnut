/**
 * THE rule of what stands open in a Request, on a page just loaded and on one kept open all day: a message he has not read, a decision
 * that waits for him, and words of his that wait with no answer of their own under them, wherever in the Request they are (no word on them: the Request says WIP). A sentence of his
 * stands while what is stored under it waits for him, an answer he has not read or a decision (overIt), and over words of his that stand, the question they answer. Everything else, his own words too, is in one line, "Acknowledged" (request-folds.tsx
 * AckLine), where the first of it stands by time. With nothing open the Request is one line itself.
 *
 * What he was through with in front of him stays where it stands, greyed, while its minute runs: a list has to be readable while he
 * works in it. The minute is the list's (ack-stay-release.ts), and this file's own for what no press of his ended (the agent, his phone,
 * an answer that came after words of his). It goes in the line then, unless he reads or types in it: once he has scrolled on or left it.
 * Words of his drawn in the line as the card is drawn anew, that the server lists as unanswered again (his answer to a decision puts the card back to work),
 * stay in it for that minute, or till the next drawing (useLinedEnd): nothing over what he reads comes open under his eyes, and the Request says WIP meanwhile (waitsInLine).
 * Only the drawing is kept so (`Held.stood`, drawn-open.ts): what the thread owes him is the server's list, and nothing here writes it.
 */
import { useEffect, useReducer, useRef, type RefObject } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { answerMark } from '../../../../src/core/org/answer-mark';
import { askedUnder } from '../../../../src/core/org/kept-served';
import { onReleased } from './ack-stay-release';
import { boxGreyed, cardGreyed, DECISION_BOX } from './ack-stay';
import { useAckStaysList } from './ack-stay-store';
import type { Held, Stood } from './drawn-open';
import { holdsWords } from './fold-as-he-leaves';
import { questionNameOf } from './kept-question';
import { messageOf } from './long-answer';
import { readsHere, typesHere } from './reads-here';
import { answersIn, saidWith } from './decision-answer';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { asksIn } from './box-reply-ref';
import { askName, asksOf, pieceNames, piecesOf, type Greyed, type Piece } from './request-pieces';
import type { CardBox } from './thread-card-boxes-model';
import { MIC_AT_WORK } from './stay-writing';
import { filedAs, footIn, type SentInPlace } from './sent-in-place';
import { answeredUnder, waitsOn } from './waits-on';

type Box = CardBox<OrgThreadMessage>;
/**
 * Whether he reads in `part` or types there. The one card of the Card view (OneCardView.tsx) is always under the middle of its pane, so that says nothing of
 * what he reads: on one that is still his, the caret alone does. One he came back to with nothing left on it (no `data-his`) stays as it is till he steps on.
 */
const readsIn = (part: HTMLElement): boolean => { const one = part.closest('.one-card-body'); return one ? !one.hasAttribute('data-his') || typesHere(part) || !!part.querySelector(MIC_AT_WORK) : readsHere(part); };
/** How long what no press of his ended stands on after it asks nothing of him (ms). */
export const STANDS_MS = 60_000;

/** One thing of a Request, in the order it was said. */
export interface Thing {
  id: string;
  /** What else it is known by: its message once the thread has given it an id, its question once he answered it. */
  names?: readonly (string | undefined)[];
  /** A sentence of his. */
  his: boolean;
  /** A question, or a decision's own box. */
  asks?: boolean;
  /** It stands by the rule, by what the thread says now. */
  wants: boolean;
  /** He sent it here a moment ago. */
  sent?: boolean | undefined;
  /** He put it off until a time. Never in the line, which says that he is through with it: it is drawn while its Request is, and a Request with nothing else is a line that says until when. */
  aside?: boolean | undefined;
  /** Words he did not send are in a field of it, or in the Request's own, right under it: it stands while they are there (unsent-in.ts), and its minute starts as they go. */
  holds?: boolean | undefined;
  /** The names a press of his reads it by. */
  acks?: readonly { id: string; at: string }[];
  /** The decision whose picture this is (thread-decided.ts): over once it is in the line. */
  picture?: object | undefined;
  /** A question: the messages of his that answered it, by their ids (answeredIn). */
  answered?: readonly string[] | undefined;
  /** An answer or a question: the messages of his it is stored under, by their ids (keptUnder). */
  under?: readonly string[] | undefined;
}

/** Of thread `t`: the messages of his that answered the question known by one of `names`, by their ids (decision-answer.ts answersIn). Pure. */
export function answeredIn(t: OrgThread): (names: readonly (string | undefined)[]) => string[] {
  const by = new Map([...answersIn(t)].map(([r, ms]) => [askName(questionNameOf(r)), ms.map((m) => m.id)] as const));
  return (names) => names.flatMap((n) => (n ? by.get(n) ?? [] : []));
}

/** The question of thread `t` known by one of `names`, by the id of the message that asked it. Pure. */
export const askIdOf = (t: OrgThread, names: readonly (string | undefined)[]): string | undefined => asksIn(t).find((r) => names.includes(askName(questionNameOf(r))))?.id;

/**
 * Of thread `t`: the messages of his that what is known by one of `names`, an answer or a question, is stored under, by their ids. One text that answers
 * several of his messages is a reply of one of them; the others say it by the mark of the answer they were given (`answerFiled`, answer-mark.ts). An
 * option he picked is no sentence that waits over it: its question says what he chose, in the line of what he handled. Pure.
 */
export function keptUnder(t: OrgThread): (names: readonly (string | undefined)[]) => string[] {
  const by = new Map<string, string[]>(), all = t.messages as ReadonlyArray<{ id: string; replies?: readonly ThreadReply[]; answerFiled?: string }>;
  const put = (m: { id: string }, r: ThreadReply): void => { for (const n of [r.id, r.kind === 'ask' ? askName(questionNameOf(r)) : undefined]) if (n) by.set(n, [...(by.get(n) ?? []), m.id]); };
  for (const m of all) for (const r of m.replies ?? []) put(m, r);
  const picks = new Set([...answersIn(t)].flatMap(([r, ms]) => (r.acted?.how === 'choice' && ms[0] ? [ms[0].id] : [])));
  const marked = all.filter((m) => m.answerFiled && !picks.has(m.id)), replies = marked.length ? all.flatMap((m) => m.replies ?? []) : [];
  for (const m of marked) for (const r of replies) if (m.answerFiled!.startsWith(`${r.at}#`) && m.answerFiled === answerMark(r)) put(m, r);
  return (names) => [...new Set(names.flatMap((n) => (n ? by.get(n) ?? [] : [])))];
}
/** What `x` is stored by: its own names, and those of the other replies one press on it reads (Each.holds), which are drawn nowhere else. One text said to two sentences of his is one message on the card, and answers both. */
export const storedNames = (x: Piece): (string | undefined)[] => [...pieceNames(x), messageOf(x.each), ...(x.each.holds ?? [])];

/**
 * Whether a sentence of his stands for itself, wherever in its Request it is: it waits (waits-on.ts), and no answer of its own stands under it. What
 * was said since, there or elsewhere, is about other words of his: his last ones alone stood so, and one asked before them that nobody answered was
 * in the line of what is handled on a page loaded anew.
 */
export function standsAlone(t: OrgThread): (m: OrgThreadMessage) => boolean {
  const waits = waitsOn(t);
  return (m) => waits(m) && !answeredUnder(m);
}

const namesOf = (x: Pick<Thing, 'id' | 'names'>): string[] => [x.id, ...(x.names ?? []).flatMap((n) => (n ? [n] : []))];
const recordOf = (held: Held, names: readonly string[]): Stood | undefined => { for (const n of names) { const s = held.stood.get(n); if (s) return s; } return undefined; };
const still = (s: Stood | undefined): boolean => !!s && !s.freed;

/** Notes that words of his, known by `names`, are drawn in a line of this drawing, or not in one. Only as it begins: words that come in later are judged by the rule as they come. */
const noteLined = (held: Held, names: readonly string[], on: boolean): void => { for (const n of names) if (!on) held.lined.delete(n); else if (!held.linedShut) held.lined.add(n); };
/** Words of his that wait stand in a line of this drawing, known by one of `names`: they come out of it as the card is drawn anew, which `held.open` asks for, or as their minute ends (useLinedEnd). */
export function waitsInLine(held: Held, names: readonly string[]): boolean {
  const is = names.some((n) => held.lined.has(n));
  if (is) { held.open = true; held.waits ??= { since: Date.now() }; }
  return is;
}
/**
 * Words of his this drawing never had as his, taken back while he looks: the option he picked, which its question said till he pressed Undo. They come in with
 * the next drawing, in the line of what is handled: a line over the question he just opened again moved it under his finger. Words drawn as his stay where they are.
 */
export function takenBackHere(held: Held, t: OrgThread): (m: OrgThreadMessage) => boolean {
  const met = held.met ??= new Set(t.messages.flatMap((m) => (m.delivery?.withdrawn ? [m.id] : [])));
  return (m) => { if (met.has(m.id)) return false; if (m.delivery?.withdrawn) return true; met.add(m.id); return false; };
}
/** A Request is drawn as its line: every word of his in `boxes` of it is. */
export const linedWhole = (held: Held, boxes: readonly Box[]): void => { for (const b of boxes) noteLined(held, saidWith(b).map((m) => m.id), true); };

/** One of `names` stands open in this drawing for more than the rule. */
export const standsHere = (held: Held, names: readonly string[]): boolean => still(recordOf(held, names));
/** When the minute of one of `names` is over, which stands for that alone; null: it has none. */
export const standsUntil = (held: Held, names: readonly string[]): number | null => { const s = recordOf(held, names); return s && s.since !== null && !s.freed ? s.since + STANDS_MS : null; };

/**
 * What of his stands over `x`, an answer or a decision, which is a message of its Request like any other: every sentence it is stored under, wherever in the Request, for as long as `x` stands (Stood.over: read, it
 * names its copies no more). Where one is his answer to a question that says it itself (the option he picked), that question. And his words right
 * before it, where nothing is stored under those: it may be theirs, for not every answer is stored under the words it is to. What is stored under none
 * of his here (a letter's question) stands under the last he said before it. Pure.
 */
function overIt(held: Held, things: readonly Thing[], x: Thing): Thing[] {
  if (x.his) return [];
  const said = [...new Set([...(x.under ?? []), ...(recordOf(held, namesOf(x))?.over ?? [])])]
    .flatMap((id) => things.find((y) => y.his && namesOf(y).includes(id)) ?? things.find((y) => !y.his && y !== x && y.answered?.includes(id)) ?? []);
  const earlier = things.slice(0, things.indexOf(x)), last = said.length ? earlier.at(-1) : earlier.filter((y) => y.his).at(-1);
  const has = (y: Thing) => things.some((z) => z.under?.some((id) => namesOf(y).includes(id)));
  return [...new Set([...said, ...(last?.his && !(said.length && has(last)) ? [last] : [])])];
}

/** Of `things`, top to bottom, the one right over their Request's own field where those `on` says stand: the last, or an answer before his own words. Pure. */
function rightOver(things: readonly Thing[], on: (x: Thing) => boolean): Thing | undefined {
  const last = things.at(-1), all = things.filter(on);
  return last && on(last) ? last : all.filter((x) => !x.his).at(-1) ?? all.at(-1);
}

/**
 * What words he begins now in their Request's own field are written on, by its names, where `shows` says what is drawn: kept beside them (words-begun.ts
 * `over`), for a card drawn anew has nothing else to know it by. A question goes by its own name: its place on the card is the next one's too. Pure.
 */
export function writtenOver(things: readonly Thing[], shows: (id: string) => boolean): string[] {
  const x = rightOver(things, (y) => shows(y.id)), names = x ? namesOf(x) : [];
  return [...new Set(x?.asks && names.length > 1 ? names.slice(1) : names)];
}

/**
 * Those of `things` that words in their Request's own field keep open, by their ids: what stood right over it as he began them (`over`: writtenOver), in
 * this drawing and in every later one, and what stands there now, for nothing goes from over the field as he types. What is in the line opens for neither.
 * `opened`: he opened the line, so what he reads in it is over the field already: taken out of it, the line would change under him as he types. Pure.
 */
export function overField(held: Held, things: readonly Thing[], over: ReadonlySet<string>, opened = false): ReadonlySet<string> {
  const stood = (x: Thing): boolean => x.wants || !!x.aside || standsHere(held, namesOf(x)) || namesOf(x).some((n) => held.wrote.has(n));
  const began = things.filter((x) => (!opened || stood(x)) && namesOf(x).some((n) => over.has(n))), now = rightOver(things, stood);
  return new Set([...began, ...(now ? [now] : [])].map((x) => x.id));
}

/** Which of `things` stand open now, by their ids; what the rule lets go of is kept for its minute. Edits `held.stood` itself. */
export function standing(held: Held, things: readonly Thing[], now = Date.now()): ReadonlySet<string> {
  const open = new Set<string>();
  for (const x of things) {
    const names = namesOf(x), was = recordOf(held, names);
    let s = was;
    if (x.wants) s = was && was.since === null ? was : { since: null };
    else if (was?.since === null) s = { ...was, since: now };
    else if (x.sent && !was) s = { since: now };
    // Words he was writing on it are sent or gone: nothing moves for that, so it has a minute from then.
    if (x.holds) for (const n of names) held.wrote.add(n);
    else if (names.filter((n) => held.wrote.delete(n)).length && !x.wants) s = { ...was, since: now, due: false, freed: false, field: true };
    if (s && x.wants && x.under?.length) s.over = [...new Set([...(s.over ?? []), ...x.under])];
    if (s) for (const n of names) held.stood.set(n, s);
    if (still(s) || x.holds || x.aside) open.add(x.id);
  }
  // Over words of his that stand stands the question they answer, if it stood in this drawing: they read with it, after its own
  // minute too. Drawn anew, a question answered before is through, in the line.
  for (const x of things) if (recordOf(held, namesOf(x)) && x.answered?.some((id) => open.has(id))) open.add(x.id);
  // Over what he put off, and over a question that stands for his words under it alone, nothing: they ask nothing of him.
  const over = new Set(things.flatMap((x) => (open.has(x.id) && ((!x.aside && !x.asks) || standsHere(held, namesOf(x))) ? overIt(held, things, x).map((y) => y.id) : [])));
  things.forEach((x) => {
    const s = recordOf(held, namesOf(x));
    if (over.has(x.id)) open.add(x.id);
    // What stands for its minute alone is his to put away at once (Hide all).
    else if (s && s.since !== null && !s.freed) held.open = true;
    if (x.his) noteLined(held, namesOf(x), !open.has(x.id));
  });
  return open;
}

/**
 * Whether a decision's own field stands right over the row of its Request's: the only decision that waits in it (`fields`, by their ids) is the
 * last of what is drawn (`drawn`, top to bottom). That field is the Request's then, for two would stand one under the other. In every other
 * Request the last row has a field of its own, whichever question the card asks now: one sentence may be for all of it (one
 * whose decision was not the card's current one had none). Pure.
 */
export const fieldRightOver = (fields: ReadonlySet<string>, drawn: readonly string[]): boolean => fields.size === 1 && fields.has(drawn[drawn.length - 1] ?? '');

/** What `x` is drawn as in Request `li`. */
function elementsOf(li: HTMLElement, x: Thing): HTMLElement[] {
  const all = [...li.querySelectorAll<HTMLElement>('[data-reply], [data-message], [data-decision-box]')], names = namesOf(x);
  return all.filter((el) => [el.dataset.reply, el.dataset.message].some((n) => !!n && names.includes(n)) || (!!x.picture && el.matches('[data-decision-box]')));
}
/** What goes from under his eyes with `x`: itself, and what stands over it (overIt), which stands by it alone. */
function goesWith(li: HTMLElement, held: Held, things: readonly Thing[], x: Thing): HTMLElement[] {
  const own = elementsOf(li, x);
  // His caret may be in the Request's field still, right under it.
  const field = recordOf(held, namesOf(x))?.field ? [...li.querySelectorAll<HTMLElement>(':scope > .org-thread-box-reply')] : [];
  return [...(own.length ? own : [li]), ...field, ...overIt(held, things, x).flatMap((y) => elementsOf(li, y))];
}

const folds = new Set<(threadId: string, names: readonly string[]) => void>();
/** His press on "Acknowledged" of what `names` know on thread `threadId`: it goes in its line now, though he looks at it. */
export const foldStood = (threadId: string, names: readonly string[]): void => { for (const f of [...folds]) f(threadId, names); };

/**
 * Ends the minute of each of `things` drawn in Request `li`: at the list's word for what he pressed, by the clock for the rest. One he
 * reads or types in waits till he has gone on. This Request draws again by itself; `freed` tells its card, with the pictures that are over.
 */
export function useStandsEnd(threadId: string, held: Held, things: readonly Thing[], li: RefObject<HTMLElement | null>, freed?: (pictures: readonly object[]) => void): void {
  const list = useAckStaysList(), [, again] = useReducer((n: number) => n + 1, 0);
  const at = useRef({ held, things, freed });
  at.current = { held, things, freed };
  const waiting = things.flatMap((x) => { const s = recordOf(held, namesOf(x)); return s && s.since !== null && !s.freed && !x.holds ? [`${x.id} ${s.since}`] : []; }).join('\n');
  useEffect(() => {
    if (!waiting) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined, hears = false;
    const kept = () => at.current.things.flatMap((x) => { const s = recordOf(at.current.held, namesOf(x)); return s && s.since !== null && !s.freed && !x.holds ? [{ x, s }] : []; });
    const pressed = (x: Thing): boolean => { const m = list.get(); return cardGreyed(m, threadId) || [...namesOf(x), ...(x.picture ? [DECISION_BOX] : []), ...(x.acks ?? []).map((a) => a.id)].some((n) => boxGreyed(m, threadId, n)); };
    const listen = (on: boolean): void => {
      if (hears === on) return;
      hears = on;
      for (const kind of ['scroll', 'focusout'] as const) document[on ? 'addEventListener' : 'removeEventListener'](kind, moved, { capture: true, passive: true });
    };
    // Where he is now is read a frame later: the focus is nowhere yet as it leaves a field.
    let frame = 0;
    const moved = (): void => { frame ||= requestAnimationFrame(() => { frame = 0; end(); }); };
    function end(asked?: ReadonlySet<Stood>): void {
      const el = li.current, now = Date.now(), all = kept();
      const due = all.filter(({ x, s }) => s.due || (now - s.since! >= STANDS_MS && !pressed(x)));
      // With nothing else open in it, all of the Request goes with them.
      const stays = at.current.things.some((x) => x.wants || x.holds) || due.length < all.length;
      const go = !el ? due : due.filter(({ x, s }) => asked?.has(s) || !(stays ? goesWith(el, at.current.held, at.current.things, x) : [el]).some((part) => readsIn(part) || holdsWords(part)));
      for (const { s } of due) s.due = true;
      listen(go.length < due.length);
      if (go.length) {
        for (const { s } of go) s.freed = true;
        again();
        at.current.freed?.(go.flatMap(({ x }) => x.picture ?? []));
      }
      clearTimeout(timer);
      const next = all.filter((x) => !due.includes(x)).map(({ s }) => { const ms = s.since! + STANDS_MS - now; return ms > 0 ? ms : STANDS_MS; });
      if (next.length) timer = setTimeout(end, Math.min(...next));
    }
    const unheard = onReleased((ids, boxes) => {
      const named = new Set(boxes.flatMap(([id, ack]) => (id === threadId ? [ack] : []))), whole = ids.includes(threadId);
      if (!whole && !named.size) return;
      for (const { x, s } of kept()) if (whole || namesOf(x).some((n) => named.has(n)) || x.acks?.some((a) => named.has(a.id)) || (x.picture && named.has(DECISION_BOX))) s.due = true;
      end();
    });
    const fold = (id: string, names: readonly string[]): void => {
      if (id !== threadId) return;
      const its = kept().filter(({ x }) => namesOf(x).some((n) => names.includes(n)) || (x.picture && names.includes(DECISION_BOX)));
      for (const { s } of its) s.due = true;
      if (its.length) end(new Set(its.map(({ s }) => s)));
    };
    folds.add(fold);
    end();
    return () => { folds.delete(fold); unheard(); clearTimeout(timer); listen(false); if (frame) cancelAnimationFrame(frame); };
  }, [waiting, threadId, list, li]);
}

/** How long a drawing that took the place of another still settles (ms). */
const SETTLES_MS = 2_000;
/**
 * A sentence of his that waits is in no line for longer than a minute, in every view: once what he handled on the thread is let go, wherever on it,
 * or by the clock, it comes out of the line of this drawing (waitsInLine), but never over what he reads in the card `ground`. At once where the drawing
 * only just took the place of another (SETTLES_MS): the server says that it waits a moment after his Hide all, and the line it went in then had no minute to end.
 */
export function useLinedEnd(threadId: string, held: Held, ground: RefObject<HTMLElement | null>, again: () => void): void {
  // Asked after each drawing of the card: a Request in it finds out as it is drawn itself.
  useEffect(() => {
    const { waits } = held;
    if (!waits) return undefined;
    let frame = 0;
    const end = (at?: HTMLElement | null): void => { if (held.waits !== waits || !waits.due || (at && readsHere(at))) return; held.lined.clear(); held.waits = undefined; again(); };
    const over = (): void => { waits.due = true; end(ground.current); };
    if (held.again !== undefined && waits.since - held.again < SETTLES_MS) { waits.due = true; end(); return undefined; }
    const moved = (): void => { if (waits.due) frame ||= requestAnimationFrame(() => { frame = 0; end(ground.current); }); };
    const timer = setTimeout(over, Math.max(0, waits.since + STANDS_MS - Date.now()));
    const unheard = onReleased((ids, boxes) => { if (ids.includes(threadId) || boxes.some(([id]) => id === threadId)) over(); });
    for (const kind of ['scroll', 'focusout'] as const) document.addEventListener(kind, moved, { capture: true, passive: true });
    return () => { clearTimeout(timer); unheard(); if (frame) cancelAnimationFrame(frame); for (const kind of ['scroll', 'focusout'] as const) document.removeEventListener(kind, moved, { capture: true }); };
  });
}

/** Whether something in box `b` stands open by the rule in this drawing, for the card that folds its Request: the judge inside the Request. */
export const boxWants = (held: Held, t: OrgThread, b: Box, greyed: Greyed | null): boolean => saidWith(b).filter(standsAlone(t)).some((m) => !waitsInLine(held, [m.id])) || piecesOf(t, b).some((x) => asksOf(x, greyed));
/** Something of box `b` stands for its minute. */
export const boxStands = (held: Held, t: OrgThread, b: Box): boolean => standsHere(held, [...b.messages.map((m) => m.id), ...piecesOf(t, b).flatMap(pieceNames)]);
/** The last sentence he sent from the card's own field that is a message of `run` stands in it: just filed there, or its minute runs. */
export function sentStands(held: Held, run: ReadonlyArray<{ b: Box }>, sent: readonly SentInPlace[]): boolean {
  const last = footIn(run, sent);
  return !!last && run.some(({ b }) => b.messages.some((m) => filedAs(last, m) && (!held.stood.has(m.id) || standsHere(held, [m.id]))));
}
/** The question thread `t` asks now, by the reply that asks it: its Request says it by that once he answered. */
export const asksNamed = (t: OrgThread): string[] => { const asked = askedUnder(t); return asked ? [askName(questionNameOf(asked.r))] : []; };
