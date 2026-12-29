/**
 * A decision inside the Request it was asked in (light-card.ts; 2026-12-27, the page the user picked): under his words and
 * what he was answered, by its time, in the list and By conversation. Only the drawing is joined. The decision stays a box
 * of its own to all that greys, counts, reads or keeps it, and what its Request is to him (done with, grey, a line) asks
 * every box of the run, that one among them: no second rule. One no message of his holds (a letter, a Board, a matter the
 * agent raised) is in the Request of the thread's first post; one that nothing says where it was asked (its task's, shown here) in the
 * newest before it. A decision is a message like any other (2026-12-29, the user, of one that stood last on its card in a box with no
 * time: "it should always sort by time"): it always stands in a Request, by its time alone, first where nothing was said before it. Pure.
 */
import type { ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { FIRST_POST, newestRequestAt } from '../../../../src/core/org/request-groups';
import { askingUnder } from '../../../../src/core/org/same-question';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { answersIn, saidWith } from './decision-answer';
import { headOfBox, type RequestHead } from './request-runs';
import type { CardBox } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Heads = ReadonlyMap<string, RequestHead> | null;
type Line = { b: Box; earlier: boolean };
/** A decision's box with its question alone. `saidOn`: the first of the words its box held. */
type Asks = Box & { saidOn?: string | undefined };

/** His message decision box `b` was asked under, on `t`, the thread as it asks it. */
const askedUnder = (t: OrgThread, b: Asks): string | undefined => b.under ?? askingUnder(t) ?? b.messages[0]?.id ?? b.saidOn;
const HELD = new WeakMap<OrgThread, ReadonlyMap<string, string>>();
/**
 * Where his message `id` is drawn: his answer to a question stands at that question, in its Request, whatever Request his words
 * opened (decision-answer.ts `card`, the same reading). 2026-12-28, the user's card: a decision asked under such an answer stood
 * beside its Request, which said "Needs you" and had nothing in it to press.
 */
function drawnAt(t: OrgThread, id: string): string {
  let held = HELD.get(t);
  if (!held) {
    const answers = answersIn(t), out = new Map<string, string>();
    for (const m of t.messages as ReadonlyArray<OrgThreadMessage & { replies?: ThreadReply[] }>) for (const r of m.replies ?? []) for (const his of answers.get(r) ?? []) out.set(his.id, m.id);
    HELD.set(t, held = out);
  }
  const seen = new Set<string>();
  while (!seen.has(id)) { seen.add(id); id = held.get(id) ?? id; }
  return id;
}
/** When message `id` was said: his, else the first post. */
const saidAt = (t: OrgThread, id: string): string => t.messages.find((m) => m.id === id)?.at ?? t.opener?.at ?? '';
/** When its task asked the decision `t` shows; none known: now, so it stands in the newest Request there is. */
const heldAt = (t: OrgThread): string => (t as { heldAsk?: { at?: string } }).heldAsk?.at ?? t.needsAt ?? '9999';
/** The first post holds the question `t` asks: kept under it, or it is that question itself (a letter's, a Board's). */
const underPost = (t: OrgThread): boolean => {
  const post = t.opener as { from?: string; replies?: ThreadReply[] } | undefined, { askId, letter, choice } = t as { askId?: string; letter?: unknown; choice?: unknown };
  return !!post && ((!!(letter || choice) && post.from !== 'node') || !!post.replies?.some((r) => r.kind === 'ask' && (askId ? r.askId === askId : !r.acted)));
};
/**
 * The Request decision box `b` stands in, by its id: that of the message it was asked under. One no message holds (its task's report
 * asks it), or that was asked before all of that Request (stored under words of his that came later), is in the newest Request begun by
 * then, and with none before it in the first. None only of a box that is no decision, or on a card not drawn as Requests.
 */
export function homeOf(heads: Heads, t: OrgThread, b: Box): string | undefined {
  if (b.kind !== 'decision' || !heads?.size) return undefined;
  const asked = askedUnder(t, b), when = b.at || heldAt(t), its = heads.get(asked === undefined ? (underPost(t) ? FIRST_POST : '') : drawnAt(t, asked));
  if (its && saidAt(t, its.id) <= when) return its.id;
  return (heads.get(drawnAt(t, newestRequestAt(t, when, (id) => heads.get(id)?.n) ?? FIRST_POST)) ?? its)?.id;
}

const ASKS = new WeakMap<Box, Asks>(), SAID = new WeakMap<Box, Box | null>();
/** Decision box `b` with its question alone: his words and what he was answered before it are its Request's. */
export function asksAlone(b: Box): Box {
  let own = ASKS.get(b);
  if (!own) { const { more: _more, asked: _asked, messages, ...rest } = b; ASKS.set(b, own = { ...rest, messages: [], saidOn: messages[0]?.id ?? (b as Asks).saidOn }); }
  return own;
}
/** Those words as a box of the Request, by the key they have once the question is answered; none in `b`: null. Each answer there says its own status and has its own key, as any does (request-each.ts). */
export function saidBefore(b: Box): Box | null {
  let said = SAID.get(b);
  if (said === undefined) {
    const { messages, more } = b, last = more?.[more.length - 1], first = messages[0];
    const his = first && { key: first.id, ackId: b.ackId, messages, asked: b.asked ?? first.at, ack: null, waits: false as const, ...(b.inDecision ? { inDecision: b.inDecision } : {}) };
    SAID.set(b, said = !his ? null : last ? { ...his, kind: 'answer', at: last.at, text: last.text, ...(more!.length > 1 ? { more: more!.slice(0, -1) } : {}) } : { ...his, kind: 'waiting', at: first.at });
  }
  return said;
}

/**
 * A card's `line` with what each decision that stands in a Request there leaves to it: his words with the answers its box holds, and
 * the messages of that Request it was asked under where no box has them. By the message, never by "a box of that Request is drawn": his follow-up
 * and its unread answer stood nowhere beside a decision whose Request had another box (2026-12-28). Each once, before the first of
 * its Request said after it. `asked`: the thread as it asked that decision.
 */
export function withSaid(line: readonly Line[], heads: Heads, asked: (b: Box) => OrgThread, t: OrgThread): Line[] {
  const drawn = new Set(line.flatMap(({ b }) => (b.kind === 'decision' ? [] : [...b.messages, ...saidWith(b)].map((m) => m.id))));
  let out = [...line];
  for (const { b } of line) {
    const home = homeOf(heads, asked(b), b);
    if (home === undefined) continue;
    const put = (said: Box | null): void => {
      if (!said) return;
      const at = out.findIndex((x) => (x.b.kind === 'decision' ? x.b === b : (x.b.card ?? headOfBox(heads, x.b)?.id) === home && (x.b.messages[0]?.at ?? '') > (said.messages[0]?.at ?? said.at)));
      out = [...out.slice(0, at), { b: said, earlier: false }, ...out.slice(at)];
      for (const m of [...said.messages, ...saidWith(said)]) drawn.add(m.id);
    };
    put(without(saidBefore(b), drawn, home));
    // Of its own Request alone: the box names his newest words where nothing says what it was asked under, and those may be of another, which
    // draws them (2026-12-29: an item of By conversation had the next Request in it too, his first words and none of the rest).
    for (const id of [home, askedUnder(asked(b), b)]) { const his = drawn.has(id!) || heads!.get(id!)?.id !== home ? undefined : t.messages.find((m) => m.id === id); put(his ? messageAlone(his) : null); }
  }
  return out;
}
const LESS = new WeakMap<Box, { left: string; box: Box }>();
/** `said` less the messages another box has (`drawn`), the answers in it kept all the same; null: nothing is left of it. */
function without(said: Box | null, drawn: ReadonlySet<string>, card: string): Box | null {
  const messages = said?.messages.filter((m) => !drawn.has(m.id)) ?? [];
  if (!said || messages.length === said.messages.length) return said;
  if (!messages.length && !said.text) return null;
  const left = messages.map((m) => m.id).join(' '), was = LESS.get(said);
  if (was?.left === left) return was.box;
  const box: Box = { ...said, messages, card, key: messages[0]?.id ?? `${said.key}:said` };
  LESS.set(said, { left, box });
  return box;
}
const ALONE = new WeakMap<OrgThreadMessage, Box>();
const messageAlone = (m: OrgThreadMessage): Box => ALONE.get(m) ?? ALONE.set(m, { key: m.id, ackId: m.id, kind: 'waiting', messages: [m], asked: m.at, at: m.at, ack: null, waits: false }).get(m)!;

const isAsk = (x: Line): boolean => x.b.kind === 'decision';
const POST = new WeakMap<Box, Box>();
/** The first post of a Request that is decision box `b` alone: it was said with that question, so it has no words beside it. */
const postOf = (b: Box, home: string): Box => POST.get(b) ?? POST.set(b, { key: home, ackId: home, kind: 'opener', messages: [], at: b.at, ack: null, waits: false }).get(b)!;
/** A run as its Request is drawn from it, its boxes before its decisions, which stand among them by their time (placeInside): with nothing but a decision, it is the first post (`home`: the Request's id). */
export function asRequest(run: Line[], home: string): Line[] {
  if (!run.some(isAsk)) return run;
  const rest = run.filter((x) => !isAsk(x));
  return [...(rest.length ? rest : [{ b: postOf(run[0]!.b, home), earlier: false }]), ...run.filter(isAsk)];
}

/** One decision drawn inside a Request. `waits`: it waits for him. */
export interface Inside { key: string; at: string; waits: boolean; /** He put it off: it waits, and asks nothing of him till then. */ aside?: boolean; node: ReactNode }
interface Part<I> { key: string; last: boolean; items: I[] }

/**
 * The parts of a Request's conversation with its decisions among them, each by its time (`atOf`: an item's) and by nothing else.
 * A part of one box that goes on after a decision is cut there, and the first half keeps its key, so what he looks at is not made anew.
 */
export function placeInside<I, P extends Part<I>>(parts: readonly P[], inside: readonly Inside[] | undefined, atOf: (item: I) => string): Array<P | Inside> {
  let out: Array<P | Inside> = [...parts];
  for (const d of inside ?? []) {
    const next: Array<P | Inside> = [];
    let put = false;
    for (const p of out) {
      if (!put && 'node' in p && p.at > d.at) { next.push(d); put = true; }
      const cut = put || 'node' in p ? -1 : p.items.findIndex((i) => atOf(i) > d.at);
      if (cut < 0) { next.push(p); continue; }
      const part = p as P;
      if (cut > 0) next.push({ ...part, items: part.items.slice(0, cut), last: false });
      next.push(d, cut > 0 ? { ...part, key: `${part.key}/${d.key}`, items: part.items.slice(cut) } : part);
      put = true;
    }
    if (!put) next.push(d);
    out = next;
  }
  return out;
}
