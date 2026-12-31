/**
 * Where a message is stored is where it is drawn: the last step of both ways a card's boxes are made (request-one-answer.ts requestBoxes, and
 * the Time view's items), and the ONE place that says which Request a box with no head of its own stands in (`card`, request-runs.ts).
 *
 *   words of the agent's     the Request their own id is in, else that of the message they are stored under, or the first post's. One that answers
 *                            nothing (`noAnswer`) too: the mark says his question goes on waiting, never that the words are of no Request
 *   words of his             where no Request has them as its own, the one they are about, else the one going on then (request-words-home.ts)
 *   the words of a box of    those of a reply stored elsewhere stand there, and the box keeps the rest
 *   his
 *
 * By identity alone, a reply's name or its time, never by its words: the same short words are said twice. What nothing says a home of (the card's
 * own words, which no message holds) stands in the Request going on as it was said. Only on a card with no Request at all is one a plain message. A decision's home is light-request.ts homeOf. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { sameEnd } from '../../../../src/core/org/one-reply';
import { replyBox, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { unrecordedOf } from '../../../../src/core/org/thread-unrecorded';
import { standingIn } from './decision-answer';
import { askedAt } from './light-request';
import { without } from './request-more-answers';
import { headOfBox, type RequestHead } from './request-runs';
import { goingOn, holdersOf, wordsHome, type Holds } from './request-words-home';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Heads = ReadonlyMap<string, RequestHead>;
/** A reply of the thread: when it was said, what it is stored under, and the names a box knows it by. */
interface Kept { at: string; under: string; names: readonly string[]; id?: string }

/** The key of a box that is one reply's alone (request-unnamed.ts). */
export const replyKey = (r: Pick<ThreadReply, 'name' | 'at'>): string => `unnamed:${r.name}:${r.at}`;

const KEPT = new WeakMap<OrgThread, readonly Kept[]>();
function keptOn(t: OrgThread): readonly Kept[] {
  let kept = KEPT.get(t);
  if (!kept) {
    kept = [...holdersOf(t).flatMap((m) => (m.replies ?? []).map((r): Kept => ({
      at: r.at, under: m.id, names: [replyKey(r), ...(r.id ? [r.id] : []), ...(m.req === undefined ? [] : [replyBox({ req: m.req, ...(m.reqNode ? { node: m.reqNode } : {}), name: r.name })])], ...(r.id ? { id: r.id } : {}),
    }))), ...unrecordedOf(t as unknown as Parameters<typeof unrecordedOf>[0]).map((u): Kept => ({ at: u.at, under: u.under, names: [] }))];
    KEPT.set(t, kept);
  }
  return kept;
}

/** The reply box `b` says: the one it is named by, else the one of its moment, else the nearest of its turn's end. */
function replyOf(t: OrgThread, b: Box): Kept | undefined {
  const kept = keptOn(t), named = kept.find((x) => x.names.some((n) => n === b.key || n === b.ack?.id));
  if (named || !b.at) return named;
  const away = (x: Kept): number => Math.abs(Date.parse(x.at) - Date.parse(b.at));
  return kept.find((x) => x.at === b.at) ?? kept.filter((x) => sameEnd(x.at, b.at)).sort((x, y) => away(x) - away(y))[0];
}

/** `boxes` with each in the Request that has it. */
export function withHomes<B extends CardBoxes<OrgThreadMessage>>(boxes: B, t: OrgThread, heads: Heads | null): B {
  if (!heads?.size) return boxes;
  const byId = new Map((t.messages as readonly Holds[]).map((m) => [m.id, m]));
  /** The Request of the message `id`: its question's, else the one its words stand in. */
  const homeId = (id: string): string | undefined => { const h = heads.get(id), m = h ? undefined : byId.get(id); return h?.id ?? (m && wordsHome(t, heads, m)?.id); };
  const inside = (b: Box, card: string | undefined): Box => (card === undefined || card === b.card ? b : { ...b, card });
  /** The Request of a reply: the one it opened or says it is in, by its own id, before that of what it is stored under. */
  const homeIn = (x: Kept): string | undefined => (x.id === undefined ? undefined : heads.get(x.id)?.id) ?? homeId(x.under);
  const homed = (b: Box): Box[] => {
    if (b.kind === 'decision') return [b];
    if (!b.messages.length) {
      const own = headOfBox(heads, b);
      if (own?.n || b.live) return [b];
      const its = own ? undefined : replyOf(t, b);
      return [inside(b, (its && homeIn(its)) ?? goingOn(t, heads, b.at)?.id)];
    }
    const own = headOfBox(heads, b) ? b : inside(b, b.messages.map((m) => homeId(m.id)).find((x) => x !== undefined));
    // Its place for an answer may hold words stored elsewhere: said where they are stored. By the very moment, and only where none of its own messages has a reply of it that is in no other Request.
    const said = b.live || b.part || !b.text?.trim() ? [] : keptOn(t).filter((x) => x.at === b.at), at = said.some((x) => b.messages.some((m) => m.id === x.under) && !(x.id && heads.has(x.id))) ? undefined : said[0] && homeIn(said[0]);
    if (at === undefined || at === headOfBox(heads, own)?.id) return [own];
    const { messages: _messages, asked: _asked, exchange, inDecision: _in, more: _more, waits: _waits, ...words } = b;
    // With his words said at the decision they answered, nothing is left of it.
    const left = { ...without(own), ...(own.card ? { card: own.card } : {}), ...(own.inDecision ? { inDecision: own.inDecision } : {}) };
    return [...(left.text || left.handedTo || standingIn(left).length ? [left] : []), { ...words, key: `${b.key}:said`, kind: 'update', messages: [], card: at, ...(exchange ? { exchange: { ...exchange, n: 0, messages: [] } } : {}) }];
  };
  // The question the card asks now is of its own moment: what keeps it by that (drawn-open.ts runBox), and the time said under it, had the one of the question before.
  const d = boxes.decision, when = d ? askedAt(t, d) : '', decision = d && when !== d.at ? { ...d, at: when } : d;
  const [open, earlier] = [boxes.open.flatMap(homed), boxes.earlier.flatMap(homed)], was = [...boxes.open, ...boxes.earlier], now = [...open, ...earlier];
  return decision === d && now.length === was.length && now.every((b, i) => b === was[i]) ? boxes : { ...boxes, decision, open, earlier };
}
