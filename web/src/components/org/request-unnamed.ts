/**
 * Words of the node that name none of the user's messages (experiment threads_request_response). A message belongs to one
 * Request and is drawn once. The store has to keep these words somewhere, so they are under the user's newest message
 * with a mark (ThreadReply.noAnswer, thread-requests-replies.ts): a place, never an answer. Here, and nowhere
 * else on the page, that place is taken off: a card's boxes are made of the thread without them (withoutUnnamed), and then
 * each is a box of its own, "Update", once (withUnnamed). List, Tree and both ways of Time draw from the same boxes. A reply
 * stored before the mark stands where it stood. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { earlierHeadFor, notesIn } from '../../../../src/core/org/thread-reply-view';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { sameEnd } from '../../../../src/core/org/one-reply';
import type { NamesQuestion } from './request-decided';
import { without } from './request-more-answers';
import { ownPart } from './request-runs';
import { flat, saysNote, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Msg = OrgThreadMessage & { replies?: ThreadReply[] };
type Box = CardBox<OrgThreadMessage>;

const unnamedIn = (t: OrgThread): ThreadReply[] => (t.messages as readonly Msg[]).flatMap((m) => m.replies?.filter((r) => r.noAnswer) ?? []);

/** `t` with only the answers its messages have; `t` itself where every reply is one. Made once for a thread: its card, its items and its statuses each ask. */
export function withoutUnnamed(t: OrgThread): OrgThread {
  let own = keptOwn.get(t);
  if (!own) keptOwn.set(t, own = answersOnly(t));
  return own;
}
const keptOwn = new WeakMap<OrgThread, OrgThread>();
function answersOnly(t: OrgThread): OrgThread {
  if (!unnamedIn(t).length) return t;
  return { ...t, messages: (t.messages as readonly Msg[]).map((m) => (m.replies?.some((r) => r.noAnswer) ? { ...m, replies: m.replies.filter((r) => !r.noAnswer) } : m)) };
}

/** `boxes` without such words in the one place a user message had for an answer before replies (`answer`): they are drawn by themselves, and would otherwise stand there a second time, "Needs you" and all. */
function notAnswered<B extends CardBoxes<OrgThreadMessage>>(boxes: B, t: OrgThread): B {
  const kept = new Map((t.messages as readonly Msg[]).map((m) => [m.id, m.replies ?? []]));
  const off = (b: Box): Box => {
    if (b.kind === 'decision' || b.live || !b.text?.trim() || !b.messages.length) return b;
    const words = flat(ownPart(b.text)), said = b.messages.flatMap((m) => kept.get(m.id) ?? []).filter((r) => flat(ownPart(r.text)) === words);
    const its = said.filter((r) => sameEnd(r.at, b.at));
    if (!its.length || !its.every((r) => r.noAnswer)) return b;
    // An answer of the same words, from another moment, is what this box says then.
    const own = said.filter((r) => !r.noAnswer).at(-1);
    return own ? { ...b, at: own.at, ack: b.ack ? { ...b.ack, at: own.at } : b.ack } : without(b);
  };
  const [open, earlier] = [boxes.open.map(off), boxes.earlier.map(off)];
  return [...open, ...earlier].every((b, i) => b === [...boxes.open, ...boxes.earlier][i]) ? boxes : { ...boxes, open, earlier };
}

/** `boxes`, made of `withoutUnnamed(t)`, with each of those words as a box: the card's own update where it says them, else one more. Those of a question that is over say it (`asks`: request-decided.ts questionNamer): it was asked over user messages that wait, so it answers none, and its box is made here, after the others got theirs; without this the card would keep the words and not what was asked. What the user has not read gets its key, and comes into view, as any other (request-unread-in-view.ts). */
export function withUnnamed<B extends CardBoxes<OrgThreadMessage>>(given: B, t: OrgThread, asks: NamesQuestion): B {
  const unnamed = unnamedIn(t).sort((a, b) => a.at.localeCompare(b.at));
  if (!unnamed.length) return given;
  const boxes = notAnswered(given, t);
  const nodes = (b: Box): boolean => b.kind === 'update' && !b.messages.length && !b.live && !!b.text?.trim();
  const now = new Map<Box, Box>(), more: Box[] = [];
  const asked = (b: Box, r: ThreadReply): Box => asks(b, r, (ask) => flat(b.text!).includes(ask));
  const all = [...(boxes.decision ? [boxes.decision] : []), ...boxes.open, ...boxes.earlier];
  for (const r of unnamed) {
    const words = flat(ownPart(r.text)), key = `unnamed:${r.name}:${r.at}`;
    // An answer of the same words, said at another moment, is a message of its own: its box is not this one's, or an unread one would go off the page.
    const answers = (b: Box): boolean => b.at !== r.at && (t.messages as readonly Msg[]).some((m) => m.replies?.some((x) => !x.noAnswer && x.at === b.at && flat(ownPart(x.text)) === words));
    const its = all.filter((b) => nodes(b) && !now.has(b) && flat(ownPart(b.text!)) === words && !answers(b));
    const u = its.find((b) => b.at === r.at) ?? its[its.length - 1];
    // The older words it carries stand in boxes of their own; what stands nowhere stays with it.
    const said = (n: string): boolean => all.some((b) => b !== u && [b.text, ...(b.more ?? []).map((x) => x.text)].some((x) => !!x && saysNote(x, n))) || unnamed.some((x) => x !== r && saysNote(ownPart(x.text), n));
    const head = ownPart(r.text), text = [head, ...notesIn(r.text).filter((n) => !said(n)).map((n) => `${earlierHeadFor(head, n)} ${n}`)].join('\n\n');
    if (u) now.set(u, asked({ ...u, key, text, at: r.at }, r));
    else more.push(asked({ key, ackId: key, kind: 'update', messages: [], text, at: r.at, ack: null, exchange: { n: 0, messages: [], answer: { text, at: r.at, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}) }, known: true } }, r));
  }
  const nowOf = (b: Box): Box => now.get(b) ?? b;
  return { ...boxes, open: boxes.open.map(nowOf), earlier: [...boxes.earlier.map(nowOf), ...more] };
}
