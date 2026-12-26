/**
 * Where what he asked is answered, when that is not under his own words (experiment threads_request_response; 2026-12-26, a
 * count of his cards: 12 of his messages said "Acknowledged" over nothing, for their answer stood in another box, one with no
 * number to name, and nothing said so). One reply to two of his messages stands once (request-stored-words.ts), a question
 * put to him has a box of its own, and the same words are drawn in one place: each such step takes the words from his
 * message. This one, after all of them and the last of both ways of drawing (requestBoxes, and Time's items), finds the
 * box that draws them now, and the card says which one it is (request-answered-words.ts). No box, word, key or status changes. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { sameEnd } from '../../../../src/core/org/one-reply';
import { isTold, type ThreadReply } from '../../../../src/core/org/thread-requests';
import type { Status5 } from '../../../../src/core/org/thread-status5';
import { asksNow } from './decision-ended';
import { within } from './request-more-answers';
import { ownPart } from './request-runs';
import { answeredWith } from './request-stored-words';
import { flat, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Msg = OrgThreadMessage & { replies?: ThreadReply[] };

/** `b` has no words that answer him: none at all, or only what he was told while at work. Pure. */
const bare = (b: Box): boolean => b.messages.length > 0 && b.kind !== 'decision' && !b.live
  && (!b.text?.trim() || b.kind === 'holding' || b.filed === 'work') && !b.more?.some((r) => !r.note && !r.none);

/** The box among `all` that draws the reply `r`: said at its moment before the same words of another, whole before inside longer ones. */
function drawing(all: readonly Box[], r: ThreadReply): Box | undefined {
  const own = ownPart(r.text) || r.ask?.trim() || '', words = flat(own);
  const said = all.flatMap((b) => [{ b, text: b.text ?? '', at: b.at }, ...(b.more ?? [])].map((x) => ({ b, text: x.text, at: x.at }))).filter((x) => x.text.trim());
  const same = said.filter((x) => flat(ownPart(x.text)) === words);
  return (same.find((x) => sameEnd(x.at, r.at)) ?? said.find((x) => sameEnd(x.at, r.at) && within(x.text, own)) ?? same[same.length - 1] ?? said.find((x) => within(x.text, own)))?.b;
}

export function withAnsweredAt<B extends CardBoxes<OrgThreadMessage>>(boxes: B, t: OrgThread): B {
  const all = [...(boxes.decision ? [boxes.decision] : []), ...boxes.open, ...boxes.earlier];
  // What nobody answered yet waits, and says so (thread-status5.ts Status5.unanswered).
  const owed = new Set((t as { status5?: Status5 }).status5?.unanswered), over = (b: Box): boolean => bare(b) && !owed.has(b.messages[b.messages.length - 1]!.id);
  if (!all.some(over)) return boxes;
  const byId = new Map((t.messages as readonly Msg[]).map((m) => [m.id, m]));
  const now = (b: Box): Box => {
    if (!over(b)) return b;
    const others = all.filter((x) => x !== b), id = answeredWith(t, b), repliesOf = (m: OrgThreadMessage): ThreadReply[] => byId.get(m.id)?.replies ?? [];
    // A question that waits on him is a box of its own, in sight by itself: nothing is said of it here, as he answers it nothing moves.
    if (b.messages.some((m) => repliesOf(m).some((r) => asksNow(r, repliesOf(m), t)))) return b;
    const kept = b.messages.flatMap((m) => repliesOf(m).filter((r) => !isTold(r) && !r.noAnswer)).sort((x, y) => y.at.localeCompare(x.at));
    let to = id ? others.find((x) => x.messages.some((m) => m.id === id)) : undefined;
    for (const r of kept) to ??= drawing(others, r);
    if (!to) return b;
    const message = to.messages.some((m) => m.id === id) ? id : to.messages[to.messages.length - 1]?.id;
    return { ...b, answeredAt: { kind: to.kind, at: to.at, ...(message ? { message } : {}) } };
  };
  const open = boxes.open.map(now), earlier = boxes.earlier.map(now);
  return open.some((b, i) => b !== boxes.open[i]) || earlier.some((b, i) => b !== boxes.earlier[i]) ? { ...boxes, open, earlier } : boxes;
}
