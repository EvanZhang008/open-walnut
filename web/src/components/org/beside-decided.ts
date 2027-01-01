/**
 * What came on a message of his since he answered the decision asked under it (thread-decided.ts): the picture of that
 * decision stands where he answered it, and the message has a live box again by the same key. Of two boxes with one key a
 * card draws the first alone, so the result of his answer was on the server, unread, the card's head said "Needs you", and
 * its words were nowhere (2026-12-25). So that box is drawn beside the picture by what the picture does not say: each answer
 * a box of its own under it, unread, with the Acknowledge that reads that one alone. Nothing the picture says is said twice,
 * and nothing in it changes. Its Reply is the picture's, as a Request has one. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { eachOf } from './request-each';
import { besideOwn, ownWords } from './request-more-answers';
import { acksOf } from './request-one-answer';
import { cardHeads, ownPart, runOfBox } from './request-runs';
import { flat, type CardBox } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
/** A picture as this reads it: its box, the thread then, and the words the card gave the decision. */
interface Picture { box: Box; row: Pick<OrgThread, 'ask'>; parts: { description?: string } }

const said = (text: string | undefined): string => flat(ownPart(text ?? ''));

/** The boxes that stand for `b`, a box of thread `t`, beside the pictures `shown` on its card: `b` itself when none is of its message. */
export function besideDecided(b: Box, shown: readonly Picture[], t: OrgThread): Box[] {
  const on = shown.filter((d) => d.box.key === b.key);
  if (!on.length) return [b];
  const words = new Set(on.flatMap((d) => [d.box.text, ...(d.box.more ?? []).map((r) => r.text), d.parts.description, d.row.ask]).map(said).filter(Boolean));
  const isNew = (r: { text?: string }): boolean => !!said(r.text) && !words.has(said(r.text));
  // Asked again under the same message: the decision open now is a box of its own, less what the picture over it says.
  if (b.kind === 'decision') {
    const more = b.more?.filter(isNew);
    return [more?.length === b.more?.length ? b : { ...b, more: more?.length ? more : undefined }];
  }
  const { before, after } = besideOwn(b), own = ownWords(b);
  const came = [...before, own, ...after].filter((p) => !!p.live || isNew(p));
  const messages = b.messages.filter((m) => !on.some((d) => d.box.messages.some((x) => x.id === m.id)));
  const handedTo = b.handedTo?.length && !on.some((d) => d.box.handedTo?.length) ? { handedTo: b.handedTo } : {};
  const part = (p: Box, name: string, his: OrgThreadMessage[]): Box => {
    const { more: _more, also: _also, asked: _asked, handedTo: _handed, unread: _unread, ack: _ack, ...rest } = p;
    // Each stays in the Request it was said in. With none of his words in it nothing else says which: it was drawn as one of its own, under his answer to a question asked later.
    const card = his.length ? b.card : b.card ? undefined : runOfBox(cardHeads(t), b);
    return { ...rest, key: `${b.key}:${name}`, messages: his, card, ...(his.length ? { asked: his[0]!.at } : {}), ack: null, part: true };
  };
  if (!came.length) return messages.length || handedTo.handedTo ? [{ ...part({ ...b, text: undefined }, 'since', messages), ...handedTo }] : [];
  return came.map((p, i) => {
    const each = eachOf(t, b, p);
    // A thread from before each answer had a name: the box's own key reads it.
    const [ack, ...also] = each.acks.length ? each.acks : !each.status && !p.live && i === came.length - 1 ? [...acksOf(b)].reverse() : [];
    return { ...part(p, `since:${p.live ? 'live' : `${p.at}/${p.text!.length}`}`, i ? [] : messages), ...(i === came.length - 1 ? handedTo : {}), ...(ack ? { ack, ackId: ack.id, unread: true as const } : each.own ? { ackId: each.own.id } : {}), ...(also.length ? { also } : {}) };
  });
}
